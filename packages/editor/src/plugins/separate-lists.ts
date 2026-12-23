/**
 * Two lists that a removal leaves side by side, or with only empty paragraphs between them, are two lists on
 * the screen and would be one when the file is read again. An empty comment keeps them apart, as part of the
 * same step, so that one Undo restores both. Removing that comment joins the lists, which is then what the
 * file says too.
 */
import { isHistoryTransaction } from 'prosemirror-history';
import type { Node as PmNode } from 'prosemirror-model';
import { Plugin, type Transaction } from 'prosemirror-state';
import { canJoin, Mapping } from 'prosemirror-transform';
import { APPLY_EDITS_META } from '../meta.js';
import { parseFwmd } from '../parse.js';
import { serializeBlock } from '../serialize.js';
import { says } from './edge-breaks.js';

const EMPTY_COMMENT = '<!-- -->';

const isList = (node: PmNode | null | undefined): node is PmNode => !!node && /_list$/.test(node.type.name);

/** Whether the second list, written after the first with a blank line, is read as part of it. */
function readAsOne(first: PmNode, second: PmNode): boolean {
  if (first.type !== second.type) return false;
  const parsed = parseFwmd(`\n${serializeBlock(first)}\n\n${serializeBlock(second)}`);
  return parsed.ok && parsed.blockEntries.filter((e) => !parsed.origins.get(e.node)?.syntheticEmpty).length === 1;
}

/** A paragraph that is not written to the file. */
function isBlank(node: PmNode): boolean {
  if (node.type.name !== 'paragraph') return false;
  for (let i = 0; i < node.childCount; i++) if (says(node.child(i))) return false;
  return true;
}

/** Nothing that the file holds, or only the comment that kept the lists apart. */
function onlyKeptApart(between: PmNode[]): boolean {
  return between.every((node) => isBlank(node) || (node.type.name === 'raw_html_block' && node.attrs.raw === EMPTY_COMMENT));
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

export function separateLists(): Plugin {
  return new Plugin({
    appendTransaction(trs: readonly Transaction[], oldState, state) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t) || t.getMeta(APPLY_EDITS_META))) return null;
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
      if (!meeting.length) return null;
      const forward = new Mapping();
      for (const t of trs) forward.appendMapping(t.mapping);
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
      return tr.docChanged ? tr : null;
    },
  });
}
