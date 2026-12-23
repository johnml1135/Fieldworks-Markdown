import type { Node as PmNode } from 'prosemirror-model';
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { highlightFwmd } from '../highlight.js';
import { createHighlightedTextarea } from '../highlighted-textarea.js';
import type { EditorMode } from '../host.js';
import { APPLY_EDITS_META, SOURCE_HINTS_META } from '../meta.js';
import { type BlockOrigin, parseFwmd } from '../parse.js';
import { replaceDocument } from '../replace-document.js';
import { serializeFwmd, type SerializePrev } from '../serialize.js';
import { serializeBlock } from '../write.js';

export interface ActiveTopLevelBlock {
  index: number;
  pos: number;
  node: PmNode;
}

export interface CurrentSourceState {
  mode: EditorMode;
  activeBlock: ActiveTopLevelBlock | null;
  locked: boolean;
}

export const currentSourcePluginKey = new PluginKey<CurrentSourceState>('fwmd-current-source');
export const setCurrentSourceModeMeta = 'fwmd-set-current-source-mode';
const setCurrentSourceLockMeta = 'fwmd-set-current-source-lock';

interface FocusSnapshot {
  selectionStart: number | null;
  selectionEnd: number | null;
  selectionDirection: 'forward' | 'backward' | 'none' | null;
  scrollTop: number;
}

interface ActiveWidgetController {
  owner: symbol;
  /** With `checkOnly`, says whether the box could be written, and shows why not. */
  commit: (preserveFocus?: boolean, checkOnly?: boolean) => boolean;
  restoreFocus: (snapshot: FocusSnapshot) => void;
  focus: (from: number, to?: number) => void;
  setEditable: (editable: boolean) => void;
  destroy: () => void;
}

const activeWidgets = new WeakMap<EditorView, ActiveWidgetController>();
const widgetDestroyers = new WeakMap<Node, () => void>();

function hashBlockText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2, 33) ^ c;
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

/**
 * Returns the top-level body block (ignoring `front_matter`) containing the selection.
 */
export function getActiveTopLevelBlock(state: EditorState): ActiveTopLevelBlock | null {
  const { doc, selection } = state;
  const { $from } = selection;

  if ($from.depth >= 1) {
    const targetPos = $from.before(1);
    let pos = 0;
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i);
      if (pos === targetPos) {
        if (child.type.name === 'front_matter') return null;
        return { index: i, pos, node: child };
      }
      pos += child.nodeSize;
    }
    return null;
  }

  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    const end = pos + child.nodeSize;
    if (child.type.name !== 'front_matter') {
      if (
        (selection instanceof NodeSelection && selection.from === pos) ||
        (selection.from >= pos && selection.from < end) ||
        (i === doc.childCount - 1 && selection.from === end)
      ) {
        return { index: i, pos, node: child };
      }
    }
    pos = end;
  }
  return null;
}

/**
 * Returns the first non-`front_matter` body block in the document, if any.
 */
export function getFirstBodyBlock(doc: PmNode): ActiveTopLevelBlock | null {
  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    if (child.type.name !== 'front_matter') {
      return { index: i, pos, node: child };
    }
    pos += child.nodeSize;
  }
  return null;
}

export function commitCurrentSourceOnView(
  view: EditorView,
  options: { preserveFocus?: boolean } = {},
): boolean {
  const ctrl = activeWidgets.get(view);
  if (!ctrl) return true;
  return ctrl.commit(options.preserveFocus ?? false);
}

/**
 * Puts the caret in the source box. In Current mode the keyboard must not stay in the document: the block is
 * hidden there, and typing over a gloss or another block shown as one unit replaces all of it.
 */
export function focusCurrentSource(view: EditorView, from = 0, to = from): void {
  activeWidgets.get(view)?.focus(from, to);
}

/** The position of the top-level block whose element holds `target`; front matter is not one. */
export function blockPosOf(view: EditorView, target: Node): number | null {
  let found: number | null = null;
  view.state.doc.forEach((node, pos) => {
    if (node.type.name !== 'front_matter' && view.nodeDOM(pos)?.contains(target)) found = pos;
  });
  return found;
}

/**
 * Whether the caret is on the first (`-1`) or last (`1`) line of the box as drawn, wrapped lines counted.
 * Without layout, as in jsdom, only the line breaks count.
 */
function onEdgeLine(box: HTMLTextAreaElement, delta: 1 | -1): boolean {
  const { value, selectionStart: caret } = box;
  if ((delta < 0 ? value.slice(0, caret) : value.slice(caret)).includes('\n')) return false;
  const start = value.lastIndexOf('\n', caret - 1) + 1;
  const end = value.indexOf('\n', caret);
  const line = value.slice(caret === 0 ? 0 : start, end < 0 ? value.length : end);
  const column = caret - (caret === 0 ? 0 : start);
  const doc = box.ownerDocument;
  const style = doc.defaultView?.getComputedStyle(box);
  if (!line || !style || !box.clientWidth) return true;
  // A copy of the line, laid out as the box lays it out.
  const copy = doc.createElement('div');
  for (const name of [
    'font', 'letter-spacing', 'word-spacing', 'line-height', 'padding', 'overflow-wrap', 'word-break',
    'tab-size', 'direction', 'text-indent', 'text-transform', 'box-sizing',
  ]) {
    copy.style.setProperty(name, style.getPropertyValue(name));
  }
  Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap' });
  copy.style.width = `${box.clientWidth}px`;
  box.parentElement!.appendChild(copy);
  const top = (at: number): number => {
    const mark = doc.createElement('span');
    mark.textContent = line[at] ?? '\u200b';
    copy.replaceChildren(line.slice(0, at), mark, line.slice(at + 1));
    return mark.offsetTop;
  };
  const edge = delta < 0 ? top(0) : top(line.length - 1);
  const onIt = (delta > 0 && column >= line.length) || top(column) === edge;
  copy.remove();
  return onIt;
}

function getBlockMarkdown(node: PmNode, serialized: SerializePrev | null): string {
  const origin = serialized?.origins.get(node);
  if (origin && !origin.syntheticEmpty) return origin.raw;
  if (origin?.syntheticEmpty) return '';
  return serializeBlock(node);
}

function extractBodyBlocks(doc: PmNode): PmNode[] {
  const blocks: PmNode[] = [];
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    if (child.type.name !== 'front_matter') {
      blocks.push(child);
    }
  }
  return blocks;
}

/**
 * A fence, div or comment left open in the box, or one closed there, changes how the text below reads.
 * The page then shows the file as it will be opened again, as part of the same step, so one Undo restores it.
 */
function readAsSaved(
  state: EditorState,
  tr: Transaction,
  prev: SerializePrev,
  hints: ReadonlyMap<PmNode, BlockOrigin>,
): void {
  const { markdown } = serializeFwmd(tr.doc, prev, hints);
  const parsed = parseFwmd(markdown, prev.references);
  if (!parsed.ok || parsed.doc.eq(tr.doc)) return;
  for (const step of replaceDocument(state.apply(tr), parsed.doc).steps) tr.step(step);
  tr.setMeta(APPLY_EDITS_META, { parsed, silent: false });
}

/** The start of the top-level block at or around `pos`. */
function blockStart(doc: PmNode, pos: number): number {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size - 1)));
  return $pos.depth ? $pos.before(1) : $pos.pos;
}

export interface CurrentSourcePluginOptions {
  initialMode?: EditorMode;
  isEditable: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  getSerialized: () => SerializePrev | null;
  onExitToRich?: () => void;
  /** Opens the box of the block the caret or the focused cell is in, or of the one at `blockPos`. */
  openSourceBox?: (blockPos?: number | null) => void;
}

export function currentSourcePlugin(
  options: CurrentSourcePluginOptions,
): Plugin<CurrentSourceState> {
  const pluginOwner = Symbol('fwmd-current-source-owner');
  // The mouse is down in the document. Nothing may move until it is up, or the release lands on another block.
  let pressing = false;
  return new Plugin<CurrentSourceState>({
    key: currentSourcePluginKey,
    state: {
      init(_config, instance) {
        const mode = options.initialMode ?? 'rich';
        return {
          mode,
          activeBlock:
            mode === 'current'
              ? (getActiveTopLevelBlock(instance) ?? getFirstBodyBlock(instance.doc))
              : null,
          locked: false,
        };
      },
      apply(tr, prev, _oldState, newState) {
        const nextMode = tr.getMeta(setCurrentSourceModeMeta) as EditorMode | undefined;
        const nextLock = tr.getMeta(setCurrentSourceLockMeta) as boolean | undefined;
        const mode = nextMode ?? prev.mode;
        if (mode !== 'current') {
          if (prev.mode !== mode || prev.activeBlock !== null || prev.locked) {
            return { mode, activeBlock: null, locked: false };
          }
          return prev;
        }
        if (pressing && !tr.docChanged && nextMode === undefined && nextLock === undefined) return prev;
        if (nextMode !== undefined || tr.docChanged) {
          return {
            mode,
            activeBlock: getActiveTopLevelBlock(newState) ?? getFirstBodyBlock(newState.doc),
            locked: false,
          };
        }
        const locked = nextLock !== undefined ? nextLock : prev.locked;
        if (locked) {
          if (prev.locked !== locked) {
            return { mode, activeBlock: prev.activeBlock, locked };
          }
          return prev;
        }
        if (prev.locked !== locked || tr.selectionSet) {
          return {
            mode,
            activeBlock: getActiveTopLevelBlock(newState) ?? getFirstBodyBlock(newState.doc),
            locked,
          };
        }
        return prev;
      },
    },
    props: {
      decorations(state) {
        const ps = currentSourcePluginKey.getState(state);
        if (!ps || ps.mode !== 'current' || !ps.activeBlock) return null;

        const { index, pos, node } = ps.activeBlock;
        const initialRaw = getBlockMarkdown(node, options.getSerialized());

        const hiddenDeco = Decoration.node(pos, pos + node.nodeSize, {
          class: 'fwmd-current-source-hidden',
        });

        const widgetDeco = Decoration.widget(
          pos,
          (view, getPos) => {
            const doc = view.dom.ownerDocument;
            const card = doc.createElement('div');
            card.className = 'fwmd-current-source-card';

            const header = doc.createElement('div');
            header.className = 'fwmd-current-source-header';
            const label = doc.createElement('span');
            label.textContent = 'Markdown';
            const hint = doc.createElement('span');
            hint.className = 'fwmd-current-source-hint';
            hint.textContent = 'Esc or click outside to apply';
            header.appendChild(label);
            header.appendChild(hint);

            const errorEl = doc.createElement('div');
            errorEl.className = 'fwmd-current-source-error';
            errorEl.hidden = true;

            let committed = false;

            const setLocked = (next: boolean) => {
              const cur = currentSourcePluginKey.getState(view.state);
              if (cur && cur.locked !== next) {
                view.dispatch(view.state.tr.setMeta(setCurrentSourceLockMeta, next));
              }
            };

            const exitToRich = () => {
              if (options.onExitToRich) {
                options.onExitToRich();
              } else {
                view.dispatch(view.state.tr.setMeta(setCurrentSourceModeMeta, 'rich'));
                view.focus();
              }
            };

            const commit = (preserveFocus = false, checkOnly = false): boolean => {
              if (committed) {
                setLocked(false);
                return true;
              }
              const nextRaw = hlHandle.getValue();
              if (nextRaw === initialRaw) {
                committed = true;
                errorEl.hidden = true;
                setLocked(false);
                return true;
              }
              if (!options.isEditable()) {
                setLocked(false);
                return true;
              }

              const parsed = parseFwmd(nextRaw, options.getSerialized()?.references);
              if (!parsed.ok) {
                setLocked(true);
                errorEl.textContent = parsed.message;
                errorEl.hidden = false;
                hlHandle.textarea.focus();
                return false;
              }

              const blocks = extractBodyBlocks(parsed.doc);
              if (
                nextRaw.trim().length === 0 ||
                blocks.length === 0 ||
                blocks.every((b) => parsed.origins.get(b)?.syntheticEmpty)
              ) {
                setLocked(true);
                errorEl.textContent = 'Block must contain valid Markdown content.';
                errorEl.hidden = false;
                hlHandle.textarea.focus();
                return false;
              }

              if (checkOnly) return true;

              const savedFocus: FocusSnapshot | null =
                preserveFocus && doc.activeElement === hlHandle.textarea
                  ? {
                      selectionStart: hlHandle.textarea.selectionStart,
                      selectionEnd: hlHandle.textarea.selectionEnd,
                      selectionDirection: hlHandle.textarea.selectionDirection,
                      scrollTop: hlHandle.textarea.scrollTop,
                    }
                  : null;

              errorEl.hidden = true;
              committed = true;

              const currentPos = getPos();
              if (currentPos === undefined) {
                setLocked(false);
                return true;
              }
              const currentNode = view.state.doc.nodeAt(currentPos);
              if (!currentNode) {
                setLocked(false);
                return true;
              }

              let tr = view.state.tr.replaceWith(
                currentPos,
                currentPos + currentNode.nodeSize,
                blocks,
              );
              const nextSel = blocks[0].isAtom
                ? NodeSelection.create(tr.doc, currentPos)
                : Selection.near(tr.doc.resolve(Math.min(currentPos + 1, tr.doc.content.size)));
              // The blocks keep the text as typed, with any definitions around them.
              const hints = new Map(blocks.map((b) => [b, { ...parsed.origins.get(b)! }]));
              const lead = hints.get(blocks[0])!.sepBefore.trim();
              if (lead) hints.get(blocks[0])!.raw = `${lead}\n\n${hints.get(blocks[0])!.raw}`;
              if (parsed.trailingSep.trim()) hints.get(blocks[blocks.length - 1])!.raw += `\n\n${parsed.trailingSep.trim()}`;
              tr = tr.setSelection(nextSel).setMeta(SOURCE_HINTS_META, hints);
              const serialized = options.getSerialized();
              if (serialized) readAsSaved(view.state, tr, serialized, hints);
              view.dispatch(tr);

              if (savedFocus) {
                activeWidgets.get(view)?.restoreFocus(savedFocus);
              }
              return true;
            };

            const hlHandle = createHighlightedTextarea({
              doc,
              className: 'fwmd-current-source-input',
              readOnly: !options.isEditable(),
              autoResize: true,
              minRows: 2,
              highlight: highlightFwmd,
              onInput() {
                committed = false;
                errorEl.hidden = true;
              },
              onBlur() {
                // A press on another block writes the box at the release.
                if (!pressing) commit(false);
              },
              onKeyDown(e) {
                const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
                const box = hlHandle.textarea;
                if (
                  delta &&
                  !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) &&
                  // Arrows belong to the input method while it composes.
                  !(e.isComposing || e.keyCode === 229) &&
                  box.selectionStart === box.selectionEnd &&
                  onEdgeLine(box, delta)
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  step(delta);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (commit(false)) {
                    exitToRich();
                  }
                } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (commit(false)) {
                    exitToRich();
                  }
                }
              },
            });
            hlHandle.setValue(initialRaw);

            /** Writes this box and opens the next block's at its start, or the previous one's at its end. */
            const step = (delta: 1 | -1) => {
              const block = currentSourcePluginKey.getState(view.state)?.activeBlock;
              if (!block) return;
              const old = view.state.doc;
              const beside = old.resolve(delta > 0 ? block.pos + block.node.nodeSize : block.pos);
              const neighbour = delta > 0 ? beside.nodeAfter : beside.nodeBefore;
              if (!neighbour || neighbour.type.name === 'front_matter') return;
              if (!commit(false)) return;
              // The box may have been written as more or fewer blocks; what follows it moved by the difference.
              const after = view.state.doc;
              const moved = delta > 0 ? beside.pos + after.content.size - old.content.size : beside.pos;
              const at = Math.max(0, Math.min(moved, after.content.size));
              const $at = after.resolve(at);
              const found = $at.depth ? null : delta > 0 ? $at.nodeAfter : $at.nodeBefore;
              const target = delta > 0 && !found?.eq(neighbour) ? null : found;
              // What was written took the neighbouring block into its own.
              if (!target) {
                focusCurrentSource(view, Number.MAX_SAFE_INTEGER);
                return;
              }
              const pos = delta > 0 ? at : at - target.nodeSize;
              const selection = target.isAtom
                ? NodeSelection.create(after, pos)
                : Selection.near(after.resolve(pos + 1));
              view.dispatch(view.state.tr.setSelection(selection).setMeta(setCurrentSourceModeMeta, 'current'));
              focusCurrentSource(view, delta > 0 ? 0 : Number.MAX_SAFE_INTEGER);
            };

            card.appendChild(header);
            card.appendChild(hlHandle.wrapper);
            card.appendChild(errorEl);

            const ctrl: ActiveWidgetController = {
              owner: pluginOwner,
              commit,
              restoreFocus(snapshot) {
                hlHandle.textarea.focus();
                if (snapshot.selectionStart !== null && snapshot.selectionEnd !== null) {
                  hlHandle.textarea.setSelectionRange(
                    snapshot.selectionStart,
                    snapshot.selectionEnd,
                    snapshot.selectionDirection ?? undefined,
                  );
                }
                hlHandle.textarea.scrollTop = snapshot.scrollTop;
                hlHandle.autoSize();
                hlHandle.syncScroll();
              },
              focus(from, to = from) {
                const within = (at: number) => Math.max(0, Math.min(hlHandle.textarea.value.length, at));
                hlHandle.textarea.focus();
                hlHandle.textarea.setSelectionRange(within(from), within(to));
              },
              setEditable(editable) {
                hlHandle.setReadOnly(!editable);
              },
              destroy() {
                hlHandle.destroy();
                if (activeWidgets.get(view) === ctrl) {
                  activeWidgets.delete(view);
                }
              },
            };
            activeWidgets.set(view, ctrl);
            widgetDestroyers.set(card, () => ctrl.destroy());

            setTimeout(() => hlHandle.autoSize(), 0);
            return card;
          },
          {
            side: -1,
            key: `fwmd-cs-${index}-${initialRaw.length}-${hashBlockText(initialRaw)}`,
            stopEvent(event) {
              if (
                event.type === 'keydown' &&
                event instanceof KeyboardEvent &&
                event.altKey &&
                (event.key === '/' || event.code === 'Slash')
              ) {
                return false;
              }
              return true;
            },
            ignoreMutation: () => true,
            destroy(dom) {
              const destroyWidget = widgetDestroyers.get(dom);
              if (destroyWidget) {
                widgetDestroyers.delete(dom);
                destroyWidget();
              }
            },
          },
        );

        return DecorationSet.create(state.doc, [hiddenDeco, widgetDeco]);
      },
    },
    view(editorView) {
      const unsub = options.subscribeEditable?.(() => {
        const ctrl = activeWidgets.get(editorView);
        if (ctrl && ctrl.owner === pluginOwner) {
          ctrl.setEditable(options.isEditable());
        }
      });
      const dom = editorView.dom;
      const doc = dom.ownerDocument;
      const inCurrent = () => currentSourcePluginKey.getState(editorView.state)?.mode === 'current';
      let clicked: number | null = null;
      const ends = ['mouseup', 'dragend', 'pointercancel'] as const;

      const release = () => {
        for (const name of ends) doc.removeEventListener(name, release, true);
        // After ProseMirror and the browser have placed the selection.
        setTimeout(() => {
          if (!pressing) return;
          pressing = false;
          if (editorView.isDestroyed || !inCurrent()) return;
          const before = editorView.state;
          const { selection } = before;
          const several =
            !selection.empty &&
            !(selection instanceof NodeSelection) &&
            selection.$anchor.index(0) !== selection.$head.index(0);
          const block = currentSourcePluginKey.getState(before)?.activeBlock;
          const end = block ? block.pos + block.node.nodeSize : 0;
          activeWidgets.get(editorView)?.commit(false);
          const after = editorView.state.doc;
          if (after !== before.doc) {
            // Writing the box moved what follows it, and selected the block written.
            const shift = after.content.size - before.doc.content.size;
            const move = (pos: number) => {
              if (pos < end || !block) return pos;
              const start = blockStart(before.doc, pos);
              const now = start + shift;
              const there = now >= block.pos && now < after.content.size && blockStart(after, now) === now;
              // A block that what was written took into its own is found in the block written.
              return there && after.nodeAt(now)!.eq(before.doc.nodeAt(start)!) ? pos + shift : block.pos;
            };
            if (clicked !== null) clicked = blockStart(after, move(clicked));
            const moved =
              selection instanceof NodeSelection
                ? after.nodeAt(Math.min(move(selection.from), after.content.size))?.isAtom
                  ? NodeSelection.create(after, move(selection.from))
                  : Selection.near(after.resolve(Math.min(move(selection.from), after.content.size)))
                : TextSelection.between(
                    after.resolve(Math.min(move(selection.anchor), after.content.size)),
                    after.resolve(Math.min(move(selection.head), after.content.size)),
                  );
            editorView.dispatch(editorView.state.tr.setSelection(moved));
          }
          // A selection over several blocks stays in the document, to be copied or replaced.
          if (!several) options.openSourceBox?.(clicked);
        }, 0);
      };

      const onMouseDown = (event: MouseEvent) => {
        const target = event.target as Element;
        // The second press of a double click comes after the first one's box has moved the page under the
        // pointer, so it keeps to that box. In the box itself it selects a word, as usual.
        if (event.detail > 1 && inCurrent() && !target.closest('.fwmd-current-source-card')) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.button !== 0 || !inCurrent() || target.closest('.fwmd-current-source-card')) return;
        const ctrl = activeWidgets.get(editorView);
        const onControl = !!target.closest('button, input, select, .fwmd-frontmatter');
        // A box that cannot be read back keeps the focus, and says why.
        if (ctrl && ctrl.owner === pluginOwner && !ctrl.commit(false, !onControl)) {
          event.preventDefault();
          return;
        }
        if (onControl) return;
        pressing = true;
        clicked = blockPosOf(editorView, target);
        for (const name of ends) doc.addEventListener(name, release, true);
      };

      // Escape from a cell or a caption, or from the document, goes to the block's source box.
      const onKeyDown = (event: KeyboardEvent) => {
        const target = event.target as Element;
        if (event.key !== 'Escape' || event.isComposing || !inCurrent() || !options.openSourceBox) return;
        const blockPos = target === dom ? null : blockPosOf(editorView, target);
        if (target !== dom && (blockPos === null || target.closest('.fwmd-current-source-card'))) return;
        event.preventDefault();
        event.stopPropagation();
        options.openSourceBox(blockPos);
      };

      dom.addEventListener('mousedown', onMouseDown, true);
      dom.addEventListener('keydown', onKeyDown, true);

      return {
        update(current, prevState) {
          // The keyboard does not stay in the document: the caret's block is hidden there.
          const { selection } = current.state;
          if (pressing || selection.eq(prevState.selection)) return;
          if (!selection.empty && !(selection instanceof NodeSelection)) return;
          setTimeout(() => {
            if (!current.isDestroyed && inCurrent() && current.state.selection.eq(selection) && current.hasFocus()) {
              options.openSourceBox?.();
            }
          }, 0);
        },
        destroy() {
          unsub?.();
          dom.removeEventListener('mousedown', onMouseDown, true);
          dom.removeEventListener('keydown', onKeyDown, true);
          for (const name of ends) doc.removeEventListener(name, release, true);
          const ctrl = activeWidgets.get(editorView);
          if (ctrl && ctrl.owner === pluginOwner) {
            ctrl.destroy();
          }
        },
      };
    },
  });
}
