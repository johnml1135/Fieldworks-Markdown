/**
 * A `{...}` line belongs to the block it marks, so it follows that block through an edit: it goes when the
 * block goes, moves with it, and where an edit takes text out of the block the text keeps what the line
 * said, without the id, on a line of its own or a span. A line that marks nothing stays where it is.
 */
import { Fragment, Slice, type Node as PmNode, type ResolvedPos } from 'prosemirror-model';
import { type EditorState, NodeSelection, type Transaction } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { Mapping } from 'prosemirror-transform';
import {
  type ElementAttrs,
  formatAttrBlock,
  hasElementAttrs,
  languageOf,
  mergeElementAttrs,
  pickElementAttrs,
} from '../attrs.js';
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

/** The block that the line, child `index` of `parent` at `pos`, belongs to: the one straight below it, if any. */
function ownerOf(parent: PmNode, index: number, pos: number): Owned | null {
  const line = parent.maybeChild(index);
  if (!line || !isLine(line) || line.attrs.lost) return null;
  const node = parent.maybeChild(index + 1);
  const attrs = lineAttrs(String(line.attrs.raw));
  return node && !isLine(node) && node.type.name !== 'note_def' && attrs ? { line: pos, lineNode: line, block: pos + line.nodeSize, node, attrs } : null;
}

function ownerAt(doc: PmNode, pos: number): Owned | null {
  const $pos = doc.resolve(pos);
  return ownerOf($pos.parent, $pos.index(), pos);
}

/** The lines on, or above a block on, the given stretches. Only what is there is walked. */
function ownedLines(doc: PmNode, ranges: readonly [number, number][]): Owned[] {
  const found = new Map<number, Owned>();
  for (const [from, to] of ranges) {
    doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos, parent, index) => {
      if (!node.isBlock) return false;
      const above = index > 0 ? parent!.child(index - 1) : null;
      // not by position, which is looked for from the start of the document each time
      const owned = isLine(node)
        ? ownerOf(parent!, index, pos)
        : isLine(above)
          ? ownerOf(parent!, index - 1, pos - above!.nodeSize)
          : null;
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

/**
 * The highest block around `at` that can have a line above it and holds only this block's text. It stays in
 * the div or quote that holds the line, at `line`: above that, the div's own language would override it.
 */
function newPlace(doc: PmNode, at: number, line: number, back: Mapping, from: number, to: number): number | null {
  const $at = doc.resolve(at);
  for (let d = 1; d <= $at.depth; d++) {
    const parent = $at.node(d - 1);
    if ($at.before(d) < line && line < $at.after(d)) continue;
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

/**
 * Whether something stands where the block of `[a, b]` was: a node put in its place keeps the line. The
 * empty paragraph that a document, cell or item is left with is not something.
 */
function replaced(doc: PmNode, a: number, b: number): boolean {
  if (a >= b || !doc.resolve(a).sameParent(doc.resolve(b))) return false;
  const only = doc.nodeAt(a)!;
  return !(b - a === 2 && only.type.name === 'paragraph');
}

/** A table cell holds no line, so one that was pasted or dropped there goes into a span on the text below. */
export function linesOutOfCells(tr: Transaction, ranges: readonly [number, number][], addSpan: AddSpan): void {
  const lines = ownedLines(tr.doc, ranges).filter((o) => /^table_(cell|header)$/.test(tr.doc.resolve(o.line).parent.type.name));
  // From the end, so the positions before stay good.
  for (const o of lines.sort((a, b) => b.line - a.line)) {
    for (const t of textblocks(o.node, o.block)) {
      if (t.node.content.size) addSpan(tr, t.pos + 1, t.pos + t.node.nodeSize - 1, o.attrs);
    }
    tr.delete(o.line, o.block);
  }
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
  const emptied: { line: number; block: number; attrs: ElementAttrs }[] = [];
  let marked: Set<number> | undefined;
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
    // New content where the block stood, with none of its own text left, takes its place under the line.
    if (here && !found.length && block.deleted && mapping.map(o.block, -1) === line.pos + 1) {
      // Unless what was put there brings a line with a language of its own, which this one would sit above.
      const next = after.nodeAt(line.pos + 1);
      const own = isLine(next) ? lineAttrs(String(next!.attrs.raw)) : null;
      const overridden = !o.attrs.id && !!own && !!languageOf({ ...own });
      if (!overridden && replaced(after, line.pos + 1, mapping.map(end, 1))) continue;
    }
    // A paragraph with nothing left writes nothing, so a line above it would mark the block below.
    const paragraph = !block.deleted && o.node.type.name === 'paragraph' && o.node.content.size > 0;
    const left = paragraph ? after.nodeAt(block.pos) : null;
    // One emptied where it stands, in one step or a letter at a time, is still being written: it takes what
    // the line said, for the text typed next.
    if (here && !found.length && left && !left.content.size) {
      marked ??= new Set(markedBlocks(before).map((m) => m.pos));
      // The paragraph of a tight list item takes nothing from its line, but the text typed next is given what
      // the line says all the same, on a span.
      if (marked.has(o.block) || after.resolve(line.pos).parent.type.name === 'list_item') {
        emptied.push({ line: line.pos, block: block.pos, attrs: o.attrs });
        continue;
      }
    }
    // Text typed over it is its new text.
    const stays = found.length > 0 || (!block.deleted && (!paragraph || !!left?.content.size));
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
    const target = found.length ? newPlace(after, at, line.pos, back, o.block, end) : block.deleted ? null : block.pos;
    if (target === null) drop.push(line.pos);
    else if (target !== line.pos + 1) move.push({ from: line.pos, to: target });
  }

  const start = tr.mapping.maps.length;
  const at = (pos: number, assoc = 1) => tr.mapping.slice(start).map(pos, assoc);
  for (const { line, block, attrs } of emptied) {
    const node = tr.doc.nodeAt(at(block))!;
    tr.setNodeMarkup(at(block), undefined, { ...node.attrs, ...mergeElementAttrs(attrs, pickElementAttrs(node.attrs)) });
    tr.delete(at(line), at(line) + 1);
  }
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

type Language = ReturnType<typeof languageOf>;

/** What the block at depth `d` around `$pos` says of its language: its own attributes, or the line above it. */
function saidAt($pos: ResolvedPos, d: number): Language {
  const index = $pos.index(d - 1);
  const above = index > 0 ? $pos.node(d - 1).child(index - 1) : null;
  const line = above && isLine(above) && !above.attrs.lost ? lineAttrs(String(above.attrs.raw)) : null;
  return languageOf($pos.node(d).attrs) ?? (line ? languageOf({ ...line }) : null);
}

/** The language of the innermost block around `$pos` that says one. */
export function languageAround($pos: ResolvedPos): Language {
  for (let d = $pos.depth; d > 0; d--) {
    const found = saidAt($pos, d);
    if (found) return found;
  }
  return null;
}

const attrsOf = (language: NonNullable<Language>): ElementAttrs => ({
  id: null,
  classes: language.via ? [language.via] : [],
  lang: language.lang,
  dir: language.dir,
  extraAttrs: [],
});

const sameLanguage = (a: Language, b: Language): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The inline content of `node` in the language of `attrs`, except where a span or a block says its own. */
function inLanguage(node: PmNode, attrs: ElementAttrs): PmNode {
  if (languageOf(node.attrs)) return node;
  if (node.isTextblock) {
    if (!node.type.allowsMarkType(fwmdSchema.marks.ws)) return node;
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
  node.forEach((child, _offset, i) => {
    const above = i > 0 ? node.child(i - 1) : null;
    const line = above && isLine(above) ? lineAttrs(String(above.attrs.raw)) : null;
    content.push(line && languageOf({ ...line }) ? child : inLanguage(child, attrs));
  });
  return node.copy(Fragment.from(content));
}

/** Where a drag lands. */
export interface Drop {
  language: Language;
  /** Inside text, which the open ends of the slice join, whole blocks or not. */
  joins: boolean;
}

/**
 * A div that the copy cuts does not come along, where it would nest in the text it lands in or be left
 * behind: its text says the language itself. So does the text a drag cuts out of a block with attributes of
 * its own, which the text it is dropped into would drop. A drag into the same language needs neither.
 */
function sayLanguage(slice: Slice, state: EditorState, drop?: Drop): Slice {
  const { doc, selection } = state;
  const { from, to, $from, $to } = selection;
  const { openStart, openEnd } = slice;
  let startCut = 0;
  let endCut = 0;
  const said = (node: PmNode, language: NonNullable<Language>): PmNode =>
    drop && sameLanguage(drop.language, language) ? node : inLanguage(node, attrsOf(language));
  const walk = (fragment: Fragment, depth: number, first: boolean, last: boolean): PmNode[] => {
    const out: PmNode[] = [];
    fragment.forEach((child, _offset, i) => {
      const atStart = first && i === 0 && depth < openStart;
      const atEnd = last && i === fragment.childCount - 1 && depth < openEnd;
      if (!atStart && !atEnd) return void out.push(child);
      const $pos = atStart ? $from : $to;
      const pos = $pos.before(depth + 1);
      const original = $pos.node(depth + 1);
      const partial =
        doc.textBetween(pos, Math.max(pos, from), '', '\ufffc') !== '' ||
        doc.textBetween(Math.min(to, pos + original.nodeSize), pos + original.nodeSize, '', '\ufffc') !== '';
      // Whole and dropped between blocks, it moves as it is. A paste, or a drop into text, strips the attributes
      // of a block it cuts open, whole or not.
      const opened = drop ? drop.joins : !child.isTextblock;
      const language = partial || opened ? languageOf(original.attrs) : null;
      if (child.isTextblock) {
        if (!drop || !language) return void out.push(child);
        const bare = {
          ...child.attrs,
          lang: null,
          dir: null,
          classes: (child.attrs.classes as string[]).filter((c) => c !== 'v' && c !== 'a'),
        };
        return void out.push(said(child.type.create(bare, child.content, child.marks), language));
      }
      const inner = walk(child.content, depth + 1, atStart, atEnd);
      if (language && child.type.name === 'fenced_div') {
        out.push(...inner.map((node) => said(node, language)));
        if (atStart) startCut++;
        if (atEnd) endCut++;
      } else {
        out.push(child.copy(Fragment.from(inner)));
      }
    });
    return out;
  };
  const content = walk(slice.content, 0, true, true);
  return new Slice(Fragment.from(content), openStart - startCut, openEnd - endCut);
}

/**
 * What is put on the clipboard: a marked block copied whole comes with its line, and part of its text
 * with the line's language on a span.
 */
export function copyWithLines(slice: Slice, state: EditorState, drop?: Drop): Slice {
  const { selection, doc } = state;
  // Only the selection says where the slice came from.
  if (!slice.content.eq(selection.content().content)) return slice;
  const owned = new Map(ownedLines(doc, [[selection.from, selection.to]]).map((o) => [o.block, o]));
  const { from, to, $from } = selection;
  if (selection instanceof NodeSelection) {
    const own = owned.get(from);
    if (own) return new Slice(Fragment.from([own.lineNode, selection.node]), 0, 0);
    // a block copied out of a div or list comes in its language
    const around = selection.node.isBlock ? languageAround($from) : null;
    if (!around || (drop && sameLanguage(drop.language, around))) return slice;
    return new Slice(Fragment.from(inLanguage(selection.node, attrsOf(around))), 0, 0);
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
  /**
   * `source` holds the fragment's nodes in the document, from its child `index` on, the first at `first`;
   * `open` says that one may be cut.
   */
  const walk = (fragment: Fragment, source: PmNode, index: number, first: number, depth: number, open: boolean): Fragment => {
    const out: PmNode[] = [];
    let pos = first;
    fragment.forEach((child, _offset, i) => {
      const original = source.child(index + i);
      const size = original.nodeSize;
      const cut = open && i === 0 && depth < slice.openStart;
      let node = child;
      if (!child.isTextblock && !child.isLeaf && child.childCount) {
        const inner = cut ? $from.before(depth + 2) : pos + 1;
        node = child.copy(walk(child.content, original, cut ? $from.index(depth + 1) : 0, inner, depth + 1, cut));
      }
      const own = owned.get(pos);
      if (own && !child.isInline) {
        if (text(pos, from) === '' && text(to, pos + size) === '') {
          if (!isLine(out[out.length - 1])) {
            out.push(own.lineNode);
            if (cut) openStart = Math.min(openStart, depth);
          }
        } else if (hasElementAttrs(own.attrs) && !(drop && sameLanguage(drop.language, languageOf({ ...own.attrs })))) {
          node = inLanguage(node, own.attrs);
        }
      }
      out.push(node);
      pos += size;
    });
    return Fragment.from(out);
  };
  const first = slice.openStart > 0 ? $from.before(1) : from;
  const content = walk(slice.content, doc, $from.index(0), first, 0, true);
  return sayLanguage(new Slice(content, openStart, slice.openEnd), state, drop);
}

/**
 * A line cannot go into the text that the open ends of a pasted or dropped slice join, where it would mark what
 * is left of that text too: a marked block at an open end says it on a span. Into an empty paragraph, one block
 * and its line come as they are.
 */
export function placePastedLine(slice: Slice, state: EditorState): Slice {
  const { $from, $to } = state.selection;
  if (!$from.parent.isTextblock || !slice.openEnd) return slice;
  if ($from.sameParent($to) && $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size) {
    const one = slice.content.childCount === 2 && isLine(slice.content.firstChild) && slice.content.lastChild!.isTextblock;
    return one ? new Slice(slice.content, 0, 0) : slice;
  }
  let openStart = slice.openStart;
  /** `start` and `end` say that this fragment is on the slice's first or last open side. */
  const walk = (fragment: Fragment, depth: number, start: boolean, end: boolean): Fragment => {
    const out: PmNode[] = [];
    fragment.forEach((child, _offset, i) => out.push(child));
    if (start && out.length > 1 && isLine(out[0]) && slice.openStart === depth) {
      const attrs = lineAttrs(String(out[0].attrs.raw));
      if (attrs) {
        out.splice(0, 2, inLanguage(out[1], attrs));
        // the slice now opens into the block that the line was above
        for (let node: PmNode = out[0]; ; node = node.firstChild!) {
          openStart++;
          if (node.isTextblock || !node.firstChild) break;
        }
      }
    }
    // at the end of a paragraph the line has no text left to mark
    if (end && out.length > 1 && $to.parentOffset < $to.parent.content.size) {
      const attrs = isLine(out[out.length - 2]) ? lineAttrs(String(out[out.length - 2].attrs.raw)) : null;
      if (attrs) out.splice(out.length - 2, 2, inLanguage(out[out.length - 1], attrs));
    }
    for (const i of new Set([0, out.length - 1])) {
      const first = start && i === 0 && depth < slice.openStart;
      const last = end && i === out.length - 1 && depth < slice.openEnd;
      if (first || last) out[i] = out[i].copy(walk(out[i].content, depth + 1, first, last));
    }
    return Fragment.from(out);
  };
  const content = walk(slice.content, 0, true, true);
  return new Slice(content, openStart, slice.openEnd);
}
