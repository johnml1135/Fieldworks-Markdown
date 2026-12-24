/**
 * Two lists that a removal leaves side by side, or with only empty paragraphs between them, are two lists on
 * the screen and would be one when the file is read again. An empty comment keeps them apart, as part of the
 * same step, so that one Undo restores both. Removing that comment joins the lists, which is then what the
 * file says too. When something is typed or put into such an empty paragraph, it keeps the lists apart itself,
 * and the comment goes.
 */
import type { Node as PmNode } from 'prosemirror-model';
import { Plugin, type Transaction } from 'prosemirror-state';
import { canJoin, Mapping } from 'prosemirror-transform';
import { parseFwmd } from '../parse.js';
import { serializeBlock } from '../write.js';
import { skipInvariantTransactions } from './changed-ranges.js';
import { says } from './edge-breaks.js';

const EMPTY_COMMENT = '<!-- -->';

const isEmptyComment = (node: PmNode): boolean => node.type.name === 'raw_html_block' && node.attrs.raw === EMPTY_COMMENT;

const isList = (node: PmNode | null | undefined): node is PmNode => !!node && /_list$/.test(node.type.name);

/** Whether the second list, written after the first with a blank line, is read as part of it. */
function readAsOne(first: PmNode, second: PmNode): boolean {
  if (first.type !== second.type) return false;
  const parsed = parseFwmd(`\n${serializeBlock(first)}\n\n${serializeBlock(second)}`, undefined, { positions: false });
  return parsed.ok && parsed.blockEntries.filter((e) => !parsed.origins.get(e.node)?.syntheticEmpty).length === 1;
}

/**
 * A paragraph that is not written to the file. Unlike `write.ts`'s `isBlank` (which checks
 * `!c.marks.length`), only inline `code` keeps whitespace from being trimmed when written.
 */
function isBlank(node: PmNode): boolean {
  if (node.type.name !== 'paragraph') return false;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (says(child) || child.marks.some((m) => m.type.name === 'code')) return false;
  }
  return true;
}

/** Nothing that the file holds, or only the comment that kept the lists apart. */
function onlyKeptApart(between: PmNode[]): boolean {
  return between.every((node) => isBlank(node) || isEmptyComment(node));
}

/** Two lists with nothing the file holds between them: where the first ends and the second starts. */
interface Meeting {
  end: number;
  start: number;
  first: PmNode;
  second: PmNode;
}

/** What stood between the two lists before the edit; null when they met already. */
function removedBetween(oldDoc: PmNode, back: Mapping, { end, start, first, second }: Meeting): PmNode[] | null {
  const oldStart = back.map(end - first.nodeSize, 1);
  const oldEnd = back.map(start + second.nodeSize, -1);
  const before = oldDoc.nodeAt(oldStart);
  const after = oldEnd > oldStart ? oldDoc.resolve(oldEnd).nodeBefore : null;
  if (!isList(before) || !isList(after)) return null;
  const from = oldStart + before.nodeSize;
  const to = oldEnd - after.nodeSize;
  if (to <= from || !oldDoc.resolve(from).sameParent(oldDoc.resolve(to))) return null;
  const between: PmNode[] = [];
  oldDoc.slice(from, to).content.forEach((node) => between.push(node));
  return between;
}

/** The nearest child from `index` on, going by `step`, that the file holds. */
function held(parent: PmNode, index: number, step: -1 | 1): PmNode | null {
  for (let i = index; i >= 0 && i < parent.childCount; i += step) if (!isBlank(parent.child(i))) return parent.child(i);
  return null;
}

/**
 * Where the comments are that had only empty paragraphs between them and the list above, with a list below,
 * and now have something else above them.
 */
function noLongerNeeded(oldDoc: PmNode, forward: Mapping, doc: PmNode): number[] {
  const found: number[] = [];
  oldDoc.descendants((node, pos, parent, index) => {
    if (!isEmptyComment(node)) return !node.isTextblock;
    if (index === 0 || !isBlank(parent!.child(index - 1))) return false;
    if (!isList(held(parent!, index - 1, -1)) || !isList(held(parent!, index + 1, 1))) return false;
    const at = forward.mapResult(pos, 1);
    const now = at.deleted ? null : doc.nodeAt(at.pos);
    if (!now || !isEmptyComment(now)) return false;
    const $at = doc.resolve(at.pos);
    const above = held($at.parent, $at.index() - 1, -1);
    if (above && !isList(above) && isList(held($at.parent, $at.index() + 1, 1))) found.push(at.pos);
    return false;
  });
  return found;
}

export function separateLists(): Plugin {
  return new Plugin({
    appendTransaction(trs: readonly Transaction[], oldState, state) {
      if (skipInvariantTransactions(trs)) return null;
      const meeting: Meeting[] = [];
      const look = (node: PmNode, contentStart: number): void => {
        let pos = contentStart;
        let previous: { list: PmNode; end: number } | null = null;
        node.forEach((child) => {
          if (isList(child)) {
            if (previous) meeting.push({ end: previous.end, start: pos, first: previous.list, second: child });
            previous = { list: child, end: pos + child.nodeSize };
          } else if (!isBlank(child)) {
            previous = null;
          }
          if (!child.isTextblock && !child.isLeaf) look(child, pos + 1);
          pos += child.nodeSize;
        });
      };
      look(state.doc, 0);
      const forward = new Mapping();
      for (const t of trs) forward.appendMapping(t.mapping);
      const unneeded = noLongerNeeded(oldState.doc, forward, state.doc);
      const back = forward.invert();
      const tr = state.tr;
      // From the end, so that a change does not move the ones still to be made.
      for (const met of meeting.reverse()) {
        const between = removedBetween(oldState.doc, back, met);
        if (!between || !readAsOne(met.first, met.second)) continue;
        if (!onlyKeptApart(between)) {
          tr.insert(met.start, state.schema.nodes.raw_html_block.create({ raw: EMPTY_COMMENT }));
        } else if (met.start === met.end && canJoin(tr.doc, met.start)) {
          tr.join(met.start);
        }
      }
      for (const pos of unneeded.reverse()) {
        const at = tr.mapping.map(pos, 1);
        tr.delete(at, at + tr.doc.nodeAt(at)!.nodeSize);
      }
      return tr.docChanged ? tr : null;
    },
  });
}
