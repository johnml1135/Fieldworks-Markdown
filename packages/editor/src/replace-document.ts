import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, NodeSelection, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { offLine } from './first-caret.js';
import { computeMinimalChanges } from './text-change.js';

/** A transaction that makes the document `next` while replacing as little of it as it can. */
export function replaceDocument(state: EditorState, next: PmNode): Transaction {
  const tr = replaceRange(state, next);
  const kept = tr.docChanged ? keptSelection(state.selection, state.doc, tr.doc) : null;
  if (kept) tr.setSelection(kept);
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

/**
 * The selection in `doc` at the same text as in `old`, or null to leave it as the replacement mapped it. One
 * replacement covers everything from the first change to the last, so this goes by the block instead.
 */
function keptSelection(selection: Selection, old: PmNode, doc: PmNode): Selection | null {
  if (!(selection instanceof TextSelection || selection instanceof NodeSelection)) return null;
  const was = blocksOf(old);
  const now = blocksOf(doc);

  /** Where unchanged block `i` of the old document now is, however far it moved. */
  const find = (i: number): number | undefined => {
    const like = (blocks: Block[]) => [...blocks.keys()].filter((k) => blocks[k].node.eq(was[i].node));
    const found = like(now);
    if (!found.length) return undefined;
    const before = like(was);
    // With as many of its kind as before, it is the same one of them; else the one with the most same neighbours.
    if (found.length === before.length) return found[before.indexOf(i)];
    const agree = (j: number, step: number): number => {
      let n = step;
      while (was[i + n] && now[j + n]?.node.eq(was[i + n].node)) n += step;
      return Math.abs(n);
    };
    const score = (j: number) => agree(j, -1) + agree(j, 1);
    return found.sort((a, b) => score(b) - score(a) || Math.abs(a - i) - Math.abs(b - i))[0];
  };

  const follow = (pos: number): number | null => {
    const offset = pos - old.resolve(pos).start();
    const i = was.findIndex((block) => block.pos === pos - offset - 1);
    if (i < 0) return null;
    const same = find(i);
    if (same !== undefined) return now[same].pos + 1 + offset;

    // Its block changed or went away: look between the unchanged blocks around it, not looking so far for
    // them that rewriting a long file is slow.
    let from = 0;
    for (let k = i - 1; k >= Math.max(0, i - 100) && !from; k--) from = (find(k) ?? -1) + 1;
    let to = now.length;
    for (let k = i + 1; k < Math.min(was.length, i + 100) && to === now.length; k++) {
      const j = find(k);
      if (j !== undefined && j >= from) to = j;
    }
    let best: { pos: number; shared: number } | null = null;
    for (let j = from; j < to; j++) {
      const { node, pos: at } = now[j];
      if (!node.isTextblock || (node.type.name === 'note_def' && was[i].node.type !== node.type)) continue;
      const carried = carry(was[i].node, node, offset);
      if (!best || carried.shared > best.shared) best = { pos: at + 1 + carried.offset, shared: carried.shared };
    }
    if (best) return best.pos;
    const $edge = doc.resolve(from ? now[from - 1].pos + now[from - 1].node.nodeSize : 0);
    const $head = Selection.findFrom($edge, from ? -1 : 1, true)?.$head;
    return !$head || ($head.parent.type.name === 'note_def' && !$head.parentOffset) ? null : $head.pos;
  };

  if (selection instanceof NodeSelection) {
    const i = was.findIndex((block) => block.pos === selection.from);
    const j = i < 0 ? undefined : find(i);
    return j === undefined ? null : NodeSelection.create(doc, now[j].pos);
  }
  const anchor = follow(selection.anchor);
  const head = selection.empty ? anchor : follow(selection.head);
  return anchor === null || head === null ? null : TextSelection.create(doc, anchor, head);
}

/** `offset` in the changed block `old`, as a place in `next`, and how much text shows that it is the same place. */
function carry(old: PmNode, next: PmNode, offset: number): { offset: number; shared: number } {
  // One character for each inline node without text, so that places in the string are places in the block.
  const text = (node: PmNode) => node.textBetween(0, node.content.size, undefined, '\ufffc');
  const [change] = computeMinimalChanges(text(old), text(next));
  if (!change) return { offset, shared: old.content.size };
  const { from, to, insert } = change;
  const shared = from + old.content.size - to;
  if (offset <= from) return { offset, shared };
  if (offset >= to) return { offset: offset + insert.length - (to - from), shared };
  return { offset: from + insert.length, shared: 0 };
}

type Block = { node: PmNode; pos: number };

/** The blocks of text and the blocks without text, in order, however deep they are. */
function blocksOf(doc: PmNode): Block[] {
  const blocks: Block[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock && !node.isAtom) return true;
    blocks.push({ node, pos });
    return false;
  });
  return blocks;
}
