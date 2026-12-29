import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, NodeSelection, type Transaction } from 'prosemirror-state';
import { offLine } from './first-caret.js';

/** A transaction that makes the document `next` while replacing as little of it as it can. */
export function replaceDocument(state: EditorState, next: PmNode): Transaction {
  const tr = replaceRange(state, next);
  // A caret whose text went away must not come down on a block without text, which the next key would act on.
  const caret = state.selection instanceof NodeSelection ? null : offLine(tr.doc, tr.selection);
  return caret ? tr.setSelection(caret) : tr;
}

function replaceRange(state: EditorState, next: PmNode): Transaction {
  const old = state.doc;
  const start = old.content.findDiffStart(next.content);
  if (start === null) return state.tr;

  // Just the differing range, so a caret inside the edited block stays where it is.
  const ends = old.content.findDiffEnd(next.content)!;
  let { a: endOld, b: endNew } = ends;
  const overlap = start - Math.min(endOld, endNew);
  if (overlap > 0) {
    endOld += overlap;
    endNew += overlap;
  }
  try {
    const tr = state.tr.replace(start, endOld, next.slice(start, endNew));
    if (tr.doc.eq(next)) return tr;
  } catch {
    // The range does not fit there; replace whole blocks instead.
  }

  let head = 0;
  let from = 0;
  while (head < old.childCount && head < next.childCount && old.child(head).eq(next.child(head))) {
    from += old.child(head++).nodeSize;
  }
  let tail = 0;
  let to = old.content.size;
  while (
    tail < old.childCount - head &&
    tail < next.childCount - head &&
    old.child(old.childCount - 1 - tail).eq(next.child(next.childCount - 1 - tail))
  ) {
    to -= old.child(old.childCount - 1 - tail++).nodeSize;
  }
  const blocks: PmNode[] = [];
  for (let i = head; i < next.childCount - tail; i++) blocks.push(next.child(i));
  const tr = state.tr.replaceWith(from, to, blocks);
  if (tr.doc.eq(next)) return tr;
  return state.tr.replaceWith(0, old.content.size, next.content);
}
