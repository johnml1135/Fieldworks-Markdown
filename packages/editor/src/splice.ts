/**
 * Typed, replaced or deleted text put straight into the source a block has, so that no other byte of it changes.
 * These are only candidates: the writer takes one that reads back as the edited block, and else writes the block anew.
 */
import { decodeHTMLStrict } from 'entities';
import type { Node as PmNode } from 'prosemirror-model';
import { LineIndex } from './lines.js';
import { SourceMap } from './source-map.js';
import { writesMore } from './write.js';

/** Inline syntax that ends, or starts, at a place: text typed at the edge of a mark may belong on its far side. */
const CLOSERS = /(?:\*|_|~~|`|>|\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])?|\{[^{}\n]*\})*/y;
const OPENERS = /(?:\*|_|~~|`|\[|<)*$/;
/** A backslash escape or a character reference. */
const WRITTEN = /\\([!-/:-@[-`{-~])|&(?:#[xX]?[0-9a-fA-F]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;

/** The one textblock in which `was` and `now` differ, and where its content starts in `was`. */
function textblockOf(was: PmNode, now: PmNode): { was: PmNode; now: PmNode; start: number } | null {
  let start = 1;
  while (!was.isTextblock) {
    if (!was.sameMarkup(now) || was.childCount !== now.childCount) return null;
    const differ = was.content.content.flatMap((child, i) => (child.eq(now.child(i)) ? [] : [i]));
    if (differ.length !== 1) return null;
    for (let i = 0; i < differ[0]; i++) start += was.child(i).nodeSize;
    start++;
    was = was.child(differ[0]);
    now = now.child(differ[0]);
  }
  return was.sameMarkup(now) ? { was, now, start } : null;
}

/** The content as a string with a character for each position. */
const flat = (block: PmNode): string => block.textBetween(0, block.content.size, '', '\uFFFC');

const splits = (text: string, at: number): boolean => at > 0 && /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(at - 1, at + 1));

/** The texts `raw`, the source of the block `old`, may become when the only change to `next` is plain text. */
export function splices(old: PmNode, next: PmNode, raw: string): string[] {
  const found = textblockOf(old, next);
  if (!found) return [];
  const { was, now, start } = found;
  const before = flat(was);
  const after = flat(now);
  let from = was.content.findDiffStart(now.content);
  const ends = was.content.findDiffEnd(now.content);
  if (from === null || !ends || !after.trim() || before.length !== was.content.size) return [];
  let { a: to, b: end } = ends;
  const overlap = from - Math.min(to, end);
  if (overlap > 0) {
    to += overlap;
    end += overlap;
  }
  if (splits(before, from) || splits(after, from)) from--;
  if (splits(before, to) || splits(after, end)) {
    to++;
    end++;
  }
  const removed = before.slice(from, to);
  const insert = after.slice(from, end);
  if (removed === insert || /[\n\r\0\uFFFC]/.test(removed + insert) || raw.includes('\0')) return [];
  // What only Pandoc or GitHub would read as more than text, the writer escapes: the check here cannot see it.
  if (!was.type.spec.code && writesMore(after) && !writesMore(before)) return [];

  const map = new SourceMap(
    [{ node: old, pmFrom: 0, pmTo: old.nodeSize, mdNormFrom: 0, mdNormTo: raw.length, raw }],
    LineIndex.fromNormalized(raw, false, '\n'),
  );
  const replaced = (a: number, b: number): string => raw.slice(0, a) + insert + raw.slice(b);
  /** Whether the source on the side of offset `at` writes the character on that side of position `pos`. */
  const touches = (at: number, pos: number, side: -1 | 0): boolean => before[pos + side] !== undefined && raw[at + side] === before[pos + side];

  if (removed) {
    const a = map.pmToMd(start + from, 1);
    const b = map.pmToMd(start + to, -1);
    const marked = was.content.cut(from, to).content;
    const code = was.type.spec.code || marked.some((c) => c.marks.some((m) => m.type.name === 'code'));
    const source = raw.slice(a, b);
    // Only what writes the removed text goes: the document does not hold all that the source does.
    if (b <= a || (code ? source : source.replace(WRITTEN, (m, c) => c ?? decodeHTMLStrict(m))) !== removed) return [];
    // A link or span with no text left would stay in the file, unseen.
    const held = (at: number, side: -1 | 0, pos: number) => {
      const marks = touches(at, pos, side) ? was.content.cut(pos + side, pos + side + 1).firstChild?.marks : undefined;
      return marks ?? [];
    };
    const kept = [...held(a, -1, from), ...held(b, 0, to)];
    if (!insert.trim() && marked.some((c) => c.marks.some((m) => !m.isInSet(kept)))) return [];
    return [replaced(a, b)];
  }

  // Typed text goes where one of the characters beside it is.
  const beside = [...new Set([-1, 1].map((assoc) => map.pmToMd(start + from, assoc as 1 | -1)))].filter(
    (at) => touches(at, from, -1) || touches(at, from, 0),
  );
  const outside = beside.flatMap((at) => {
    CLOSERS.lastIndex = at;
    return [at + CLOSERS.exec(raw)![0].length, at - OPENERS.exec(raw.slice(0, at))![0].length];
  });
  // Spaces at the end of a block read back the same inside a link as after it: their marks say which.
  const marked = now.content.cut(from, end).firstChild?.marks.length;
  return [...new Set(marked ? [...beside, ...outside] : [...outside, ...beside])].map((at) => replaced(at, at));
}
