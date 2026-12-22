/**
 * A `{...}` line belongs to the block it marks, so it follows that block through an edit: it goes when the
 * block goes, moves with it, and where an edit takes text out of the block the text keeps what the line
 * said, without the id, on a line of its own or a span. A line that marks nothing stays where it is.
 */
import { Fragment, Slice, type Node as PmNode } from 'prosemirror-model';
import { type EditorState, NodeSelection, type Transaction } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { Mapping } from 'prosemirror-transform';
import { type ElementAttrs, formatAttrBlock, hasElementAttrs, languageOf } from '../attrs.js';
import { lineAttrs, markedBlocks } from '../line-attrs.js';
import { fwmdSchema } from '../schema.js';

/** A line and the block straight below it, which it belongs to. */
interface Owned {
  line: number;
  lineNode: PmNode;
  block: number;
  node: PmNode;
  attrs: ElementAttrs;
}

interface Piece {
  from: number;
  to: number;
  /** The line's attributes without its id. */
  line: ElementAttrs;
  /** What of them this text takes. */
  attrs: ElementAttrs;
}

/** Blocks that hold no line: their children are not blocks, or take none. */
const NO_LINES = /^(bullet_list|ordered_list|list_item|table|table_row|table_cell|table_header)$/;

const isLine = (node: PmNode | null | undefined): boolean => node?.type.name === 'attr_line';

/** The block that the line at `pos` belongs to: the one straight below it, if there is one. */
function ownerAt(doc: PmNode, pos: number): Owned | null {
  const $pos = doc.resolve(pos);
  const line = $pos.nodeAfter;
  if (!line || !isLine(line) || line.attrs.lost) return null;
  const node = $pos.parent.maybeChild($pos.index() + 1);
  const attrs = lineAttrs(String(line.attrs.raw));
  return node && !isLine(node) && attrs ? { line: pos, lineNode: line, block: pos + line.nodeSize, node, attrs } : null;
}

/** The lines on, or above a block on, the given stretches. Only what is there is walked. */
function ownedLines(doc: PmNode, ranges: readonly [number, number][]): Owned[] {
  const found = new Map<number, Owned>();
  for (const [from, to] of ranges) {
    doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos, parent, index) => {
      if (!node.isBlock) return false;
      const above = index > 0 ? parent!.child(index - 1) : null;
      const line = isLine(node) ? pos : isLine(above) ? pos - above!.nodeSize : null;
      const owned = line === null ? null : ownerAt(doc, line);
      if (owned) found.set(owned.line, owned);
      return !node.isTextblock;
    });
  }
  return [...found.values()];
}

/** Where the steps changed something, in the document before them. */
function changed(trs: readonly Transaction[]): [number, number][] {
  const steps = trs.flatMap((t) => t.steps.map((step, i) => ({ step, doc: t.docs[i] })));
  const maps = new Mapping(steps.map((s) => s.step.getMap()));
  const out: [number, number][] = [];
  steps.forEach(({ step, doc }, i) => {
    const back = maps.slice(0, i).invert();
    step.getMap().forEach((from, to) => {
      // A join, or a list taken apart, takes all that is left of the second node with it.
      const $to = doc.resolve(to);
      const shared = $to.sharedDepth(from);
      const end = to > from && $to.depth > shared ? $to.end(shared + 1) : to;
      out.push([back.map(from, -1), back.map(end, 1)]);
    });
  });
  return out;
}

/** The textblocks in `node`, itself included, by position. */
function textblocks(node: PmNode, pos: number): { node: PmNode; pos: number }[] {
  if (node.isTextblock) return [{ node, pos }];
  const out: { node: PmNode; pos: number }[] = [];
  node.descendants((child, offset) => {
    if (child.isTextblock) out.push({ node: child, pos: pos + 1 + offset });
    return !child.isTextblock;
  });
  return out;
}

const graphemes = (text: string): number => [...new Intl.Segmenter().segment(text)].length;

const withoutId = (attrs: ElementAttrs): ElementAttrs => ({ ...attrs, id: null });

/**
 * What `o`'s line says of the textblock at `pos`: not its language where a block in between, or a line
 * of its own, says another.
 */
function saidOf(doc: PmNode, pos: number, o: Owned): ElementAttrs {
  const attrs = withoutId(o.attrs);
  const $pos = doc.resolve(pos + 1);
  for (let d = $pos.depth; d > 0 && $pos.before(d) >= o.block; d--) {
    const index = $pos.index(d - 1);
    const above = $pos.before(d) > o.block && index > 0 ? $pos.node(d - 1).child(index - 1) : null;
    const line = above && isLine(above) ? lineAttrs(String(above.attrs.raw)) : null;
    if (languageOf($pos.node(d).attrs) || (line && languageOf({ ...line }))) {
      return { ...attrs, lang: null, dir: null, classes: attrs.classes.filter((c) => c !== 'v' && c !== 'a') };
    }
  }
  return attrs;
}

/** Whether `node` holds text that was there before the edit, and not in `[from, to]` then. */
function foreign(node: PmNode, pos: number, back: Mapping, from: number, to: number): boolean {
  return textblocks(node, pos).some((t) => {
    const a = back.map(t.pos + 1, 1);
    const b = back.map(t.pos + t.node.nodeSize - 1, -1);
    return a < b && (a < from || b > to);
  });
}

/** The highest block around `at` that can have a line above it and holds only this block's text. */
function newPlace(doc: PmNode, at: number, back: Mapping, from: number, to: number): number | null {
  const $at = doc.resolve(at);
  for (let d = 1; d <= $at.depth; d++) {
    const parent = $at.node(d - 1);
    if (NO_LINES.test(parent.type.name) || foreign($at.node(d), $at.before(d), back, from, to)) continue;
    return $at.before(d);
  }
  return null;
}

/** The language of a textblock's plain text, whether a block's own attributes say it or a line. */
export function languageAt(
  doc: PmNode,
  pos: number,
  lined: ReadonlyMap<number, ElementAttrs> = new Map(),
): ReturnType<typeof languageOf> {
  const $inside = doc.resolve(pos + 1);
  for (let d = $inside.depth; d > 0; d--) {
    const line = lined.get($inside.before(d));
    const found = languageOf($inside.node(d).attrs) ?? (line ? languageOf({ ...line }) : null);
    if (found) return found;
  }
  return null;
}

/** Adds `attrs`' language to the text, without overriding a span that has one of its own. */
type AddSpan = (tr: Transaction, from: number, to: number, attrs: ElementAttrs) => void;

/**
 * Gives the text that was taken out of a marked block what the line said: a line above each whole block
 * of it, and a span where it is part of a block.
 */
function keepPieces(tr: Transaction, pieces: readonly Piece[], addSpan: AddSpan): void {
  if (!pieces.length) return;
  const doc = tr.doc;
  const lined = new Map(markedBlocks(doc).map((m) => [m.pos, m.attrs]));
  /** Whether the text at `pos` already has what `attrs` says. */
  const has = (pos: number, attrs: ElementAttrs): boolean => {
    if (!hasElementAttrs(attrs)) return true;
    const lang = languageOf({ ...attrs });
    if (lang) return JSON.stringify(languageAt(doc, pos, lined)) === JSON.stringify(lang);
    const $pos = doc.resolve(pos + 1);
    for (let d = $pos.depth; d > 0; d--) {
      const line = lined.get($pos.before(d));
      if (line && attrs.classes.every((c) => line.classes.includes(c))) return true;
    }
    return false;
  };
  const lines: { pos: number; raw: string }[] = [];
  const walk = (node: PmNode, pos: number, parent: PmNode) => {
    const held = textblocks(node, pos).filter((t) => t.node.content.size > 0);
    const covers = (t: (typeof held)[number]) =>
      pieces.find((p) => p.from <= t.pos + 1 && p.to >= t.pos + t.node.nodeSize - 1);
    const first = held[0] && covers(held[0]);
    const raw = first && formatAttrBlock(first.line);
    if (
      raw &&
      !NO_LINES.test(parent.type.name) &&
      // A line above the block overrides no language set inside it.
      held.every((t) => {
        const p = covers(t);
        return !!p && formatAttrBlock(p.line) === raw;
      }) &&
      held.some((t) => !has(t.pos, covers(t)!.attrs))
    ) {
      lines.push({ pos, raw });
      return;
    }
    if (!node.isTextblock) {
      node.forEach((child, offset) => walk(child, pos + 1 + offset, node));
      return;
    }
    for (const p of pieces) {
      const from = Math.max(p.from, pos + 1);
      const to = Math.min(p.to, pos + node.nodeSize - 1);
      if (from < to && languageOf({ ...p.attrs }) && !has(pos, p.attrs)) addSpan(tr, from, to, p.attrs);
    }
  };
  doc.forEach((node, offset) => walk(node, offset, doc));
  for (const { pos, raw } of lines.reverse()) tr.insert(pos, fwmdSchema.nodes.attr_line.create({ raw }));
}

/**
 * Moves or removes each line whose block the edit changed, and gives text that left such a block what
 * the line said. `tr` holds no change of positions yet.
 */
export function followLines(trs: readonly Transaction[], before: PmNode, tr: Transaction, addSpan: AddSpan): void {
  const owned = ownedLines(before, changed(trs));
  if (!owned.length) return;
  const mapping = new Mapping();
  for (const t of trs) mapping.appendMapping(t.mapping);
  const back = mapping.invert();
  const after = tr.doc;

  const drop: number[] = [];
  const move: { from: number; to: number }[] = [];
  const pieces: Piece[] = [];
  for (const o of owned) {
    const line = mapping.mapResult(o.line, 1);
    const node = line.deleted ? null : after.nodeAt(line.pos);
    const here = isLine(node) && node!.attrs.raw === o.lineNode.attrs.raw;
    const owner = here ? ownerAt(after, line.pos) : null;
    const block = mapping.mapResult(o.block, 1);
    // Nothing happened to the block; or only its line was removed, or rewritten, on purpose.
    if (here ? owner?.node === o.node : !block.deleted && after.nodeAt(block.pos) === o.node) continue;
    if (!here && isLine(node)) continue;

    const end = o.block + o.node.nodeSize;
    const found: Piece[] = [];
    for (const t of textblocks(o.node, o.block)) {
      const from = mapping.map(t.pos + 1, 1);
      const to = mapping.map(t.pos + t.node.nodeSize - 1, -1);
      if (from < to) found.push({ from, to, line: withoutId(o.attrs), attrs: saidOf(before, t.pos, o) });
    }
    // A paragraph with nothing left writes nothing. One emptied a character at a time is still being
    // written; text typed over it is its new text.
    const stays =
      found.length > 0 ||
      (!block.deleted &&
        (o.node.type.name !== 'paragraph' ||
          !o.node.content.size ||
          !!after.nodeAt(block.pos)?.content.size ||
          graphemes(o.node.textContent) === 1));
    if (!stays) {
      if (here) drop.push(line.pos);
      continue;
    }
    // What is still under its line needs nothing.
    const under = (p: Piece) => !!owner && p.from > owner.block && p.to < owner.block + owner.node.nodeSize;
    if (!here) {
      pieces.push(...found);
      continue;
    }
    const at = found.length ? found[0].from : block.pos + 1;
    if (
      owner &&
      owner.block < at &&
      at <= owner.block + owner.node.nodeSize &&
      // A block that is still there keeps its line, whatever joined it.
      (owner.node.isTextblock ||
        (!block.deleted && block.pos === owner.block && owner.node.type === o.node.type) ||
        !foreign(owner.node, owner.block, back, o.block, end))
    ) {
      pieces.push(...found.filter((p) => !under(p)));
      continue;
    }
    pieces.push(...found);
    const target = found.length ? newPlace(after, at, back, o.block, end) : block.deleted ? null : block.pos;
    if (target === null) drop.push(line.pos);
    else if (target !== line.pos + 1) move.push({ from: line.pos, to: target });
  }

  const start = tr.mapping.maps.length;
  const at = (pos: number, assoc = 1) => tr.mapping.slice(start).map(pos, assoc);
  for (const pos of drop) tr.delete(at(pos), at(pos) + 1);
  for (const { from, to } of move) {
    const line = tr.doc.nodeAt(at(from))!;
    tr.delete(at(from), at(from) + 1);
    tr.insert(at(to), line);
  }
  keepPieces(
    tr,
    pieces.map((p) => ({ ...p, from: at(p.from), to: at(p.to, -1) })),
    addSpan,
  );
}

/** The inline content of `node` in the language of `attrs`, except where a span says its own. */
function inLanguage(node: PmNode, attrs: ElementAttrs): PmNode {
  if (node.isTextblock) {
    if (!node.type.allowsMarkType(fwmdSchema.marks.ws) || languageOf(node.attrs)) return node;
    const lang = languageOf({ ...attrs });
    if (!lang) return node;
    const mark = fwmdSchema.marks.ws.create({ lang: lang.lang, via: lang.via, dir: lang.dir });
    const content: PmNode[] = [];
    node.forEach((child) =>
      content.push(child.marks.some((m) => m.type === mark.type) ? child : child.mark(mark.addToSet(child.marks))),
    );
    return node.copy(Fragment.from(content));
  }
  const content: PmNode[] = [];
  node.forEach((child) => content.push(inLanguage(child, attrs)));
  return node.copy(Fragment.from(content));
}

/**
 * What is put on the clipboard: a marked block copied whole comes with its line, and part of its text
 * with the line's language on a span.
 */
export function copyWithLines(slice: Slice, state: EditorState): Slice {
  const { selection, doc } = state;
  // Only the selection says where the slice came from.
  if (!slice.content.eq(selection.content().content)) return slice;
  const owned = new Map(ownedLines(doc, [[selection.from, selection.to]]).map((o) => [o.block, o]));
  const { from, to, $from } = selection;
  if (selection instanceof NodeSelection) {
    const own = owned.get(from);
    return own ? new Slice(Fragment.from([own.lineNode, selection.node]), 0, 0) : slice;
  }
  // Cells are copied, and the table stays, so the whole of it is a copy: its line goes along without the id.
  if (selection instanceof CellSelection) {
    const table = selection.$anchorCell.before(-1);
    const own = owned.get(table);
    if (!own || !selection.isColSelection() || !selection.isRowSelection()) return slice;
    const raw = formatAttrBlock(withoutId(own.attrs));
    if (!raw) return slice;
    return new Slice(Fragment.from(fwmdSchema.nodes.attr_line.create({ raw })).append(slice.content), 0, 0);
  }
  let openStart = slice.openStart;
  const text = (a: number, b: number) => (a < b ? doc.textBetween(a, b, '', '\ufffc') : '');
  /** `first` is where the fragment's first node is in the document; `open` says it may be cut there. */
  const walk = (fragment: Fragment, first: number, depth: number, open: boolean): Fragment => {
    const out: PmNode[] = [];
    let pos = first;
    fragment.forEach((child, _offset, i) => {
      const size = doc.nodeAt(pos)?.nodeSize ?? child.nodeSize;
      const cut = open && i === 0 && depth < slice.openStart;
      let node = child;
      if (!child.isTextblock && !child.isLeaf && child.childCount) {
        const inner = cut ? $from.before(depth + 2) : pos + 1;
        node = child.copy(walk(child.content, inner, depth + 1, cut));
      }
      const own = owned.get(pos);
      if (own && !child.isInline) {
        if (text(pos, from) === '' && text(to, pos + size) === '') {
          if (!isLine(out[out.length - 1])) {
            out.push(own.lineNode);
            if (cut) openStart = Math.min(openStart, depth);
          }
        } else if (hasElementAttrs(own.attrs)) {
          node = inLanguage(node, own.attrs);
        }
      }
      out.push(node);
      pos += size;
    });
    return Fragment.from(out);
  };
  const first = slice.openStart > 0 ? $from.before(1) : from;
  const content = walk(slice.content, first, 0, true);
  return new Slice(content, openStart, slice.openEnd);
}

/**
 * The whole text of a marked block, pasted into text: it joins that text, in its language. Into an empty
 * paragraph it comes as the block and its line.
 */
export function placePastedLine(slice: Slice, state: EditorState): Slice {
  const [line, block] = [slice.content.firstChild, slice.content.maybeChild(1)];
  if (slice.content.childCount !== 2 || !isLine(line) || !block?.isTextblock || !slice.openEnd) return slice;
  const { $from, $to } = state.selection;
  if (!$from.parent.isTextblock) return slice;
  const empty = $from.sameParent($to) && $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;
  if (empty) return new Slice(slice.content, 0, 0);
  const attrs = lineAttrs(String(line!.attrs.raw));
  return new Slice(Fragment.from(attrs ? inLanguage(block, attrs) : block), 1, 1);
}
