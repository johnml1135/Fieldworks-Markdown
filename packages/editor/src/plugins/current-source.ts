import type { Node as PmNode } from 'prosemirror-model';
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
} from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { highlightFwmd } from '../highlight.js';
import { createHighlightedTextarea } from '../highlighted-textarea.js';
import type { EditorMode } from '../host.js';
import { SOURCE_HINTS_META } from '../meta.js';
import { parseFwmd } from '../parse.js';
import { serializeBlock, type SerializePrev } from '../serialize.js';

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
  commit: (preserveFocus?: boolean) => boolean;
  restoreFocus: (snapshot: FocusSnapshot) => void;
  focus: (offset: number) => void;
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
export function focusCurrentSource(view: EditorView, offset = 0): void {
  activeWidgets.get(view)?.focus(offset);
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

export interface CurrentSourcePluginOptions {
  initialMode?: EditorMode;
  isEditable: () => boolean;
  subscribeEditable?: (cb: () => void) => () => void;
  getSerialized: () => SerializePrev | null;
  onExitToRich?: () => void;
}

export function currentSourcePlugin(
  options: CurrentSourcePluginOptions,
): Plugin<CurrentSourceState> {
  const pluginOwner = Symbol('fwmd-current-source-owner');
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

            const commit = (preserveFocus = false): boolean => {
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
                commit(false);
              },
              onKeyDown(e) {
                if (e.key === 'Escape') {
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
              focus(offset) {
                const at = Math.max(0, Math.min(hlHandle.textarea.value.length, offset));
                hlHandle.textarea.focus();
                hlHandle.textarea.setSelectionRange(at, at);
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
      handleDOMEvents: {
        mousedown(view, event) {
          const ps = currentSourcePluginKey.getState(view.state);
          if (!ps || ps.mode !== 'current') return false;
          const ctrl = activeWidgets.get(view);
          if (ctrl && ctrl.owner === pluginOwner && !ctrl.commit(false)) {
            event.preventDefault();
            return true;
          }
          return false;
        },
      },
    },
    view(editorView) {
      const unsub = options.subscribeEditable?.(() => {
        const ctrl = activeWidgets.get(editorView);
        if (ctrl && ctrl.owner === pluginOwner) {
          ctrl.setEditable(options.isEditable());
        }
      });
      return {
        update(current, prevState) {
          // Clicking or arrowing onto a block shown as one unit selects all of it.
          const { selection } = current.state;
          if (!(selection instanceof NodeSelection) || selection.eq(prevState.selection)) return;
          const block = currentSourcePluginKey.getState(current.state)?.activeBlock?.node;
          // A click gives the document the focus only after it has selected.
          setTimeout(() => {
            // The same click can then move the selection within the block, so compare blocks.
            const ps = currentSourcePluginKey.getState(current.state);
            if (ps?.mode === 'current' && ps.activeBlock?.node === block && current.hasFocus()) {
              focusCurrentSource(current);
            }
          }, 0);
        },
        destroy() {
          unsub?.();
          const ctrl = activeWidgets.get(editorView);
          if (ctrl && ctrl.owner === pluginOwner) {
            ctrl.destroy();
          }
        },
      };
    },
  });
}
