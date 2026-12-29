import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, NodeSelection, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { atNoteStart, caretFrom, isNote, offLine } from './first-caret.js';
import { computeMinimalChanges } from './text-change.js';

/** A transaction that makes the document `next` while replacing as little of it as it can. */
export function replaceDocument(state: EditorState, next: PmNode): Transaction {
  const tr = replaceRange(state, next);
  const kept = tr.docChanged ? keptSelection(state.selection, state.doc, tr.doc) : null;
  if (kept) tr.setSelection(kept);
  // A caret whose text or selected block went away must not land on an unrequested block atom or note start.
  const caret =
    !tr.docChanged || kept instanceof NodeSelection
      ? null
      : (offLine(tr.doc, tr.selection) ??
        (atNoteStart(tr.selection) && !atNoteStart(state.selection) ? caretFrom(tr.doc, 0) : null));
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
 * replacement spans from the first change to the last, so this matches blocks instead (bucketed like patience diff).
 */
function keptSelection(selection: Selection, old: PmNode, doc: PmNode): Selection | null {
  if (!(selection instanceof TextSelection || selection instanceof NodeSelection)) return null;
  const was = blocksOf(old);
  const now = blocksOf(doc);
  const wasMap = indexBlocks(was);
  const nowMap = indexBlocks(now);

  const cache = new Map<number, number | undefined>();
  /** Where unchanged block `i` of `old` now is in `doc`, however far it moved. */
  const find = (i: number): number | undefined => {
    if (cache.has(i)) return cache.get(i);
    const node = was[i].node;
    const key = blockKey(node);
    const found = (nowMap.get(key) ?? []).filter((j) => now[j].node.eq(node));
    let hit: number | undefined;
    if (found.length) {
      const before = (wasMap.get(key) ?? []).filter((j) => was[j].node.eq(node));
      // With as many of its kind as before, it is the same one of them; else the one with the most same neighbours.
      if (found.length === before.length) {
        hit = found[before.indexOf(i)];
      } else {
        // Cap neighbour lookahead so long periodic runs stay fast.
        const agree = (j: number, step: number) => {
          let n = 1;
          while (n <= 16 && was[i + n * step] && now[j + n * step]?.node.eq(was[i + n * step].node)) n++;
          return n;
        };
        hit = found[0];
        let bestScore = agree(hit, -1) + agree(hit, 1);
        for (let m = 1; m < found.length; m++) {
          const j = found[m];
          const score = agree(j, -1) + agree(j, 1);
          if (score > bestScore || (score === bestScore && Math.abs(j - i) < Math.abs(hit - i))) {
            hit = j;
            bestScore = score;
          }
        }
      }
    }
    cache.set(i, hit);
    return hit;
  };

  if (selection instanceof NodeSelection && !selection.node.isInline) {
    const i = was.findIndex((b) => b.pos === selection.from);
    const j = i < 0 ? undefined : find(i);
    return j === undefined ? null : NodeSelection.create(doc, now[j].pos);
  }

  const follow = (pos: number): number | null => {
    const offset = pos - old.resolve(pos).start();
    const i = was.findIndex((b) => b.pos === pos - offset - 1);
    if (i < 0) return null;
    const same = find(i);
    if (same !== undefined) return now[same].pos + 1 + offset;
    // Its block changed or went away: search between the nearest unchanged blocks around it (bounded window).
    let from = 0;
    for (let k = i - 1; k >= Math.max(0, i - 100) && !from; k--) from = (find(k) ?? -1) + 1;
    let to = now.length;
    for (let k = i + 1; k < Math.min(was.length, i + 100) && to === now.length; k++) {
      const j = find(k);
      if (j !== undefined && j >= from) to = j;
    }
    let best: { pos: number; shared: number; kept: boolean } | null = null;
    for (let j = from; j < to; j++) {
      const { node, pos: at } = now[j];
      if (!node.isTextblock || (isNote(node) && !isNote(was[i].node))) continue;
      const carried = carry(was[i].node, node, offset);
      if (!best || carried.shared > best.shared || (carried.shared === best.shared && carried.kept && !best.kept)) {
        best = { pos: at + 1 + carried.offset, shared: carried.shared, kept: carried.kept };
      }
    }
    if (best) return best.pos;
    const $edge = doc.resolve(from ? now[from - 1].pos + now[from - 1].node.nodeSize : 0);
    const found = Selection.findFrom($edge, from ? -1 : 1, true);
    return !found || atNoteStart(found) ? null : found.$head.pos;
  };

  if (selection instanceof NodeSelection) {
    const pos = follow(selection.from);
    return pos !== null && doc.nodeAt(pos)?.eq(selection.node) ? NodeSelection.create(doc, pos) : null;
  }

  const anchor = follow(selection.anchor);
  const head = selection.empty ? anchor : follow(selection.head);
  if (anchor !== null && head !== null) return TextSelection.create(doc, anchor, head);
  return anchor === null && head === null ? caretFrom(doc, 0) : null;
}

/** `offset` in the changed block `old`, as a place in `next`, how much text matches, and whether the caret stayed outside the edit. */
function carry(old: PmNode, next: PmNode, offset: number): { offset: number; shared: number; kept: boolean } {
  // One character for each inline node without text, so that places in the string are places in the block.
  const text = (node: PmNode) => node.textBetween(0, node.content.size, undefined, '\ufffc');
  const [change] = computeMinimalChanges(text(old), text(next));
  if (!change) return { offset, shared: old.content.size, kept: true };
  const { from, to, insert } = change;
  const shared = from + old.content.size - to;
  if (offset <= from) return { offset, shared, kept: true };
  if (offset >= to) return { offset: offset + insert.length - (to - from), shared, kept: true };
  return { offset: from + insert.length, shared, kept: false };
}

type Block = { node: PmNode; pos: number };
const blockKey = (node: PmNode) => `${node.type.name}\0${node.attrs.raw ?? node.textContent}`;

function indexBlocks(blocks: Block[]): Map<string, number[]> {
  const map = new Map<string, number[]>();
  blocks.forEach(({ node }, i) => {
    const key = blockKey(node);
    const list = map.get(key);
    if (list) list.push(i);
    else map.set(key, [i]);
  });
  return map;
}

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
