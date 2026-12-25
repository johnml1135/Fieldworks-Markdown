import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { keyOf, labelEnd } from '../notes.js';
import { fwmdParser } from '../parse.js';

const MAX_PREVIEW_LEN = 120;

interface NoteRefInfo {
  pos: number;
  end: number;
  key: string;
}

interface NoteDefInfo {
  pos: number;
  end: number;
  key: string;
  bodyStart: number;
  preview: string;
  isFirstInGroup: boolean;
}

interface ChipInfo {
  pos: number;
  end: number;
  raw: string;
}

export interface QuietSourceState {
  noteNumbers: Map<string, number>;
  refTargets: Map<number, number>;
  defCaretPos: Map<number, number>;
  docDecos: Decoration[];
  chips: ChipInfo[];
  expandedChips: number[];
  decorations: DecorationSet;
}

export const quietSourcePluginKey = new PluginKey<QuietSourceState>('fwmd-quiet-source');

function makePreview(rawBody: string, label: string): string {
  const collapsed = rawBody.replace(/\s+/g, ' ').trim();
  if (!collapsed) return label;
  if (collapsed.length <= MAX_PREVIEW_LEN) return collapsed;
  return `${collapsed.slice(0, MAX_PREVIEW_LEN - 1).trimEnd()}…`;
}

function getExpandedChipPositions(chips: readonly ChipInfo[], from: number, to: number): number[] {
  const out: number[] = [];
  for (const chip of chips) {
    if (from <= chip.end && to >= chip.pos) out.push(chip.pos);
  }
  return out;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function buildChipDecos(chips: readonly ChipInfo[], expanded: readonly number[]): Decoration[] {
  const expandedSet = new Set(expanded);
  return chips.map((chip) => {
    const attrs: Record<string, string> = { title: chip.raw };
    if (expandedSet.has(chip.pos)) attrs.class = 'fwmd-chip-expanded';
    return Decoration.node(chip.pos, chip.end, attrs);
  });
}

function computeQuietSource(state: EditorState): QuietSourceState {
  const { doc, selection } = state;
  const md = fwmdParser();
  const defs: NoteDefInfo[] = [];
  const defByKey = new Map<string, NoteDefInfo>();
  const refs: NoteRefInfo[] = [];
  const chips: ChipInfo[] = [];

  const walkContainer = (container: PmNode, contentStart: number) => {
    let pos = contentStart;
    let prevType = '';
    for (let i = 0; i < container.childCount; i++) {
      const child = container.child(i);
      const typeName = child.type.name;
      if (typeName === 'note_def') {
        const text = child.textContent;
        let start = 0;
        while (start < 3 && text.charCodeAt(start) === 0x20) start++;
        const close = labelEnd(text, start, text.length);
        if (close >= 0 && text[close + 1] === ':') {
          const label = text.slice(start + 2, close);
          const key = keyOf(md, label);
          const afterColon = close + 2;
          const bodyStart = afterColon + (text[afterColon] === ' ' || text[afterColon] === '\t' ? 1 : 0);
          const def: NoteDefInfo = {
            pos,
            end: pos + child.nodeSize,
            key,
            bodyStart,
            preview: makePreview(text.slice(afterColon), label),
            isFirstInGroup: prevType !== 'note_def',
          };
          defs.push(def);
          if (!defByKey.has(key)) defByKey.set(key, def);
        }
      } else if (typeName === 'attr_line' || typeName === 'attr_space') {
        chips.push({ pos, end: pos + child.nodeSize, raw: String(child.attrs.raw || '') });
      } else if (typeName === 'note_ref') {
        const raw = String(child.attrs.raw || '');
        const close = labelEnd(raw, 0, raw.length);
        if (close >= 0) {
          refs.push({ pos, end: pos + child.nodeSize, key: keyOf(md, raw.slice(2, close)) });
        }
      } else if (!child.isLeaf) {
        walkContainer(child, pos + 1);
      }
      prevType = typeName;
      pos += child.nodeSize;
    }
  };

  walkContainer(doc, 0);

  // Assign 1-based sequential numbers matching Pandoc order:
  // defined refs in order of first reference, then unreferenced defs in document order.
  const noteNumbers = new Map<string, number>();
  let nextNum = 1;
  for (const ref of refs) {
    if (defByKey.has(ref.key) && !noteNumbers.has(ref.key)) {
      noteNumbers.set(ref.key, nextNum++);
    }
  }
  for (const def of defs) {
    if (!noteNumbers.has(def.key)) {
      noteNumbers.set(def.key, nextNum++);
    }
  }

  const refTargets = new Map<number, number>();
  const defCaretPos = new Map<number, number>();
  const docDecos: Decoration[] = [];

  for (const ref of refs) {
    const def = defByKey.get(ref.key);
    const num = noteNumbers.get(ref.key);
    if (!def || num === undefined) continue;
    refTargets.set(ref.pos, def.pos);
    docDecos.push(
      Decoration.node(ref.pos, ref.end, {
        class: 'fwmd-note-ref-numbered',
        'data-note-num': String(num),
        title: def.preview,
      }),
    );
  }

  for (const def of defs) {
    const num = noteNumbers.get(def.key);
    defCaretPos.set(def.pos, def.pos + 1 + def.bodyStart);
    const attrs: Record<string, string> = {};
    if (num !== undefined) attrs['data-note-num'] = String(num);
    if (def.isFirstInGroup) attrs.class = 'fwmd-note-def-first';
    docDecos.push(Decoration.node(def.pos, def.end, attrs));
  }

  const expandedChips = getExpandedChipPositions(chips, selection.from, selection.to);
  const decorations = DecorationSet.create(doc, [...docDecos, ...buildChipDecos(chips, expandedChips)]);

  return {
    noteNumbers,
    refTargets,
    defCaretPos,
    docDecos,
    chips,
    expandedChips,
    decorations,
  };
}

export function quietSourcePlugin(): Plugin<QuietSourceState> {
  return new Plugin<QuietSourceState>({
    key: quietSourcePluginKey,
    state: {
      init(_config, instance) {
        return computeQuietSource(instance);
      },
      apply(tr, prev, _oldState, newState) {
        if (tr.docChanged) return computeQuietSource(newState);
        if (!tr.selectionSet) return prev;
        const expandedChips = getExpandedChipPositions(prev.chips, newState.selection.from, newState.selection.to);
        if (sameNumbers(prev.expandedChips, expandedChips)) return prev;
        return {
          ...prev,
          expandedChips,
          decorations: DecorationSet.create(newState.doc, [
            ...prev.docDecos,
            ...buildChipDecos(prev.chips, expandedChips),
          ]),
        };
      },
    },
    props: {
      decorations(state) {
        return quietSourcePluginKey.getState(state)?.decorations ?? null;
      },
      handleDOMEvents: {
        click(view, event) {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
            return false;
          }
          const target = event.target as Element | null;
          const refEl = target?.closest?.('span.fwmd-note-ref.fwmd-note-ref-numbered');
          if (!refEl || !view.dom.contains(refEl)) return false;
          const pluginState = quietSourcePluginKey.getState(view.state);
          if (!pluginState) return false;
          let pos: number;
          try {
            pos = view.posAtDOM(refEl, 0);
          } catch {
            return false;
          }
          // posAtDOM on an atom leaf node can point either to the node or right inside it.
          let targetPos = pluginState.refTargets.get(pos);
          if (targetPos === undefined && pos > 0) targetPos = pluginState.refTargets.get(pos - 1);
          if (targetPos === undefined) return false;
          const caretPos = pluginState.defCaretPos.get(targetPos) ?? targetPos + 1;
          if (caretPos > view.state.doc.content.size) return false;
          event.preventDefault();
          if (view.editable) view.focus();
          view.dispatch(
            view.state.tr
              .setSelection(TextSelection.create(view.state.doc, caretPos))
              .scrollIntoView(),
          );
          if (!view.editable) {
            const dom = view.nodeDOM(targetPos) as Element | null;
            dom?.scrollIntoView?.({ block: 'nearest' });
          }
          return true;
        },
      },
    },
  });
}
