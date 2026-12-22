/**
 * The `{...}` that marks only a space, and attributes written straight after their text, are what an author typed
 * once. Editing the text beside them keeps them: typed text does not join them or get behind them, Enter leaves
 * them with their text, and they go when the whole text goes.
 */
import { isHistoryTransaction } from 'prosemirror-history';
import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { ReplaceStep } from 'prosemirror-transform';
import { mergeElementAttrs, pickElementAttrs } from '../attrs.js';
import { SourceStep } from '../history-source.js';
import { lineAttrs } from '../line-attrs.js';
import { APPLY_EDITS_META } from '../meta.js';

interface Change {
  from: number;
  to: number;
  /** Nothing was replaced: typed or pasted text. */
  added: boolean;
  removed: boolean;
}

/** What `trs` changed, as ranges of the document after all of them. */
function changes(trs: readonly Transaction[]): Change[] {
  const out: Change[] = [];
  trs.forEach((tr, t) => {
    tr.steps.forEach((step, s) => {
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        let from = newStart;
        let to = newEnd;
        for (const [later, start] of [[tr, s + 1] as const, ...trs.slice(t + 1).map((x) => [x, 0] as const)]) {
          const mapping = later.mapping.slice(start);
          from = mapping.map(from, -1);
          to = mapping.map(to, 1);
        }
        out.push({ from, to, added: oldStart === oldEnd && newEnd > newStart, removed: oldEnd > oldStart });
      });
    });
  });
  return out;
}

const isMarked = (node: PmNode): boolean => node.type.name === 'attr_space' || node.marks.some((m) => m.type.name === 'ws');

/** Whether nothing is left of a block's text but white space that carried attributes. */
function onlyMarkedSpace(block: PmNode): boolean {
  let marked = false;
  for (let i = 0; i < block.childCount; i++) {
    const child = block.child(i);
    if (child.type.name !== 'attr_space' && !(child.isText && /^\s*$/.test(child.text!))) return false;
    marked ||= isMarked(child);
  }
  return marked;
}

/** Text typed or pasted after a `{...}` at the end of its block goes before it, and joins no stuck attributes. */
function keepApart(tr: Transaction, change: Change): void {
  const from = tr.mapping.map(change.from, -1);
  const to = tr.mapping.map(change.to, 1);
  const $from = tr.doc.resolve(from);
  const before = $from.nodeBefore;
  if (!before || !$from.parent.isTextblock || to > $from.end()) return;
  const after = tr.doc.resolve(to).nodeAfter;
  for (const mark of before.marks) {
    if (mark.type.name === 'ws' && mark.attrs.stuck && !(after && mark.isInSet(after.marks))) tr.removeMark(from, to, mark);
  }
  if (before.type.name !== 'attr_space' || to !== $from.end()) return;
  const typed = tr.doc.slice(from, to).content;
  let breaks = false;
  typed.forEach((node) => (breaks ||= node.type.name === 'hard_break'));
  if (breaks) return;
  const caret = tr.selection.empty && tr.selection.from === to;
  const at = from - before.nodeSize;
  tr.delete(from, to).insert(at, typed);
  if (caret) tr.setSelection(TextSelection.create(tr.doc, at + typed.size));
}

/** A split that left nothing but the `{...}` for the new block: it stays with the text before. */
function keepWithText(tr: Transaction, change: Change): void {
  const $from = tr.doc.resolve(tr.mapping.map(change.from, -1));
  const $to = tr.doc.resolve(tr.mapping.map(change.to, 1));
  const first = $from.parent;
  const next = $to.parent;
  if (first === next || !first.isTextblock || first.type.spec.code || !next.isTextblock) return;
  if ($from.pos !== $from.end() || $to.pos !== $to.start() || !onlyMarkedSpace(next)) return;
  let text = false;
  first.forEach((child) => (text ||= child.type.name !== 'attr_space' && !(child.isText && /^\s*$/.test(child.text!))));
  if (!text) return;
  const moved = next.content;
  const space = first.lastChild!.isText ? /[ \t]*$/.exec(first.lastChild!.text!)![0].length : 0;
  tr.delete($to.pos, $to.end()).replaceWith($from.pos - space, $from.pos, moved);
}

/**
 * A heading takes a `{...}` at its end as its own. Its id and classes go to the heading; its language would
 * change the language of the heading's text, so that goes.
 */
function toHeading(tr: Transaction, pos: number, heading: PmNode): void {
  const last = heading.lastChild!;
  const own = lineAttrs(String(last.attrs.raw).trim());
  const end = pos + heading.nodeSize - 1;
  tr.delete(end - last.nodeSize, end);
  if (!own) return;
  // `.v` and `.a` name a language too
  const kept = { ...own, lang: null, dir: null, classes: own.classes.filter((c) => c !== 'v' && c !== 'a') };
  tr.setNodeMarkup(pos, undefined, { ...heading.attrs, ...mergeElementAttrs(pickElementAttrs(heading.attrs), kept) });
}

function tidy(trs: readonly Transaction[], state: EditorState): Transaction | null {
  const changed = changes(trs);
  const tr = state.tr;
  for (const change of changed) {
    if (!change.added) continue;
    keepApart(tr, change);
    keepWithText(tr, change);
  }
  const blocks = new Set<number>();
  const emptied = new Set<number>();
  for (const change of changed) {
    const from = tr.mapping.map(change.from, -1);
    const to = Math.min(tr.doc.content.size, tr.mapping.map(change.to, 1));
    const add = (pos: number) => {
      blocks.add(pos);
      if (change.removed) emptied.add(pos);
    };
    const $from = tr.doc.resolve(from);
    if ($from.parent.isTextblock) add($from.before());
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) add(pos);
    });
  }
  // from the end, so that the positions still to come stay true
  for (const pos of [...blocks].sort((a, b) => b - a)) {
    const block = tr.doc.nodeAt(pos);
    if (!block?.isTextblock || !block.childCount) continue;
    if (emptied.has(pos) && onlyMarkedSpace(block)) tr.delete(pos + 1, pos + block.nodeSize - 1);
    else if (block.type.name === 'heading' && block.lastChild!.type.name === 'attr_space') toHeading(tr, pos, block);
  }
  return tr.docChanged ? tr : null;
}

/** Enter before nothing but the `{...}` acts after it, so that it never makes a paragraph of its own. */
function pastSpace(state: EditorState): TextSelection | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.$cursor) return null;
  const { parent, parentOffset } = selection.$cursor;
  // nothing to leave behind, or the slash menu is taking the key
  if (!parentOffset || /(^|\s)\/\S*$/.test(parent.textBetween(0, parentOffset))) return null;
  const rest = parent.content.cut(parentOffset);
  let marks = false;
  for (let i = 0; i < rest.childCount; i++) {
    const child = rest.child(i);
    if (child.type.name === 'attr_space') marks = true;
    else if (!(child.isText && /^\s*$/.test(child.text!))) return null;
  }
  return marks ? TextSelection.create(state.doc, selection.$cursor.end()) : null;
}

/**
 * An input method is aborted when the text it composes moves. Before it starts, a caret after a `{...}` at
 * the end of its block goes ahead of it, where that text belongs.
 */
function beforeComposing(state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.$cursor) return null;
  const { parent, parentOffset, nodeBefore, pos } = selection.$cursor;
  if (parentOffset !== parent.content.size || nodeBefore?.type.name !== 'attr_space') return null;
  return state.tr.setSelection(TextSelection.create(state.doc, pos - nodeBefore.nodeSize));
}

export function attrSpacePlugin(): Plugin {
  return new Plugin({
    appendTransaction(trs, _before, after) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t))) return null;
      if (trs.some((t) => t.getMeta(APPLY_EDITS_META) || t.steps.every((s) => s instanceof SourceStep))) return null;
      const reload = trs.some((t) =>
        t.steps.some((s, i) => s instanceof ReplaceStep && s.from === 0 && s.to === t.docs[i].content.size),
      );
      return reload ? null : tidy(trs, after);
    },
    props: {
      // ahead of the keymaps, which then act on the moved caret
      handleDOMEvents: {
        keydown(view, event) {
          if (event.key !== 'Enter' || !view.editable) return false;
          const past = pastSpace(view.state);
          if (past) view.dispatch(view.state.tr.setSelection(past));
          return false;
        },
        compositionstart(view) {
          const tr = view.editable ? beforeComposing(view.state) : null;
          if (tr) view.dispatch(tr);
          return false;
        },
      },
    },
  });
}
