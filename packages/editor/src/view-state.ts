/**
 * Where the caret is and what is on screen, in UTF-16 offsets of the Markdown text, for hosts that show a
 * Rich editor to other tools. The caret may sit in ProseMirror or in one of the nested surfaces (gloss cell,
 * picture caption, raw textarea); each is mapped back to the source, and reverse mapping puts a revealed
 * range into the same surface.
 */
import type { Node as PmNode } from 'prosemirror-model';
import { type Selection, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { glossCellText, glossMorphPieces, isSep, morphsOfToken } from './gloss-model.js';
import { parseFwmd } from './parse.js';
import { scrollToReveal } from './reveal.js';
import type { SerializePrev } from './serialize.js';
import type { SourceMap } from './source-map.js';

export interface EditorViewState {
  /** Offsets in the text `getText()` returns; `head` is the caret. */
  anchor: number;
  head: number;
  /** The source of the blocks on screen. */
  visible: { from: number; to: number }[];
}

interface Offsets {
  anchor: number;
  head: number;
}

/** A surface element that knows where its node is. */
type PosElement = Element & { fwmdGetPos?: () => number | undefined };
type CaptionElement = PosElement & { fwmdCaptionView?: EditorView };

/** The stretch of a gloss body that one editable cell shows. */
export interface GlossSpan {
  kind: 'tx' | 'mb' | 'ge' | 'ps' | 'free';
  word: number;
  morph: number;
  free: number;
  line: number;
  from: number;
  to: number;
}

export const cellSelector = (s: GlossSpan): string =>
  `[data-fwmd-cell="${s.kind}"][data-word="${s.word}"][data-morph="${s.morph}"][data-free="${s.free}"]`;

export function glossSpans(raw: string): GlossSpan[] {
  const spans: GlossSpan[] = [];
  let free = 0;
  raw.split('\n').forEach((text, line) => {
    const m = /^\\([A-Za-z]{2})(?:-\S*)?(?:\s+|$)/.exec(text);
    if (!m) return;
    const marker = m[1];
    const start = m[0].length;
    if (marker === 'lt' || marker === 'ft' || marker === 'nt') {
      const to = Math.max(start, text.replace(/\s+$/, '').length);
      spans.push({ kind: 'free', word: -1, morph: -1, free: free++, line, from: start, to });
      return;
    }
    if (marker !== 'tx' && marker !== 'mb' && marker !== 'ge' && marker !== 'ps') return;
    const tokens = /\S+/g;
    tokens.lastIndex = start;
    let word = -1;
    let morph = 0;
    let joins = false;
    for (let t = tokens.exec(text); t; t = tokens.exec(text)) {
      const tok = t[0];
      if (marker === 'tx') {
        spans.push({ kind: 'tx', word: ++word, morph: -1, free: -1, line, from: t.index, to: t.index + tok.length });
        continue;
      }
      // Same grouping as `wordsOfLine`: a separator on either side joins two tokens into one word.
      if (word < 0 || !(joins || isSep(tok[0]))) {
        word++;
        morph = 0;
      }
      let cursor = 0;
      for (const piece of morphsOfToken(tok)) {
        const at = Math.max(0, tok.indexOf(piece, cursor));
        cursor = at + 1;
        const from = t.index + at;
        spans.push({ kind: marker, word, morph: morph++, free: -1, line, from, to: from + piece.length });
      }
      joins = isSep(tok[tok.length - 1]);
    }
  });
  return spans;
}

/**
 * The spans a cell stands for: one, or each morpheme it was divided into while the grid still shows one column
 * (`data-pieces`). The cell's other indexes hold, as no other edit splits or joins words or morphemes.
 */
export function cellSpans(gloss: Element, cell: HTMLElement, spans: GlossSpan[]): GlossSpan[] {
  const kind = cell.getAttribute('data-fwmd-cell');
  const word = cell.getAttribute('data-word');
  const pieces = (el: Element) => Number(el.getAttribute('data-pieces') ?? 1);
  let morph = Number(cell.getAttribute('data-morph'));
  for (const other of gloss.querySelectorAll(`[data-fwmd-cell="${kind}"][data-word="${word}"]`)) {
    if (other === cell) break;
    morph += pieces(other) - 1;
  }
  return spans.filter(
    (s) =>
      s.kind === kind &&
      String(s.word) === word &&
      (kind === 'free' ? cell.matches(cellSelector(s)) : s.morph >= morph && s.morph < morph + pieces(cell)),
  );
}

/** A range revealed inside a surface that was not given the focus, held until the caret next moves. */
interface Revealed extends Offsets {
  doc: PmNode;
  selection: Selection;
  release: () => void;
}

const revealed = new WeakMap<EditorView, Revealed>();

function holdRevealed(view: EditorView, offsets: Offsets): void {
  revealed.get(view)?.release();
  const events = ['focusin', 'mousedown'] as const;
  const release = () => {
    revealed.delete(view);
    for (const name of events) view.dom.removeEventListener(name, release, true);
  };
  for (const name of events) view.dom.addEventListener(name, release, true);
  revealed.set(view, { ...offsets, doc: view.state.doc, selection: view.state.selection, release });
}

function heldSelection(view: EditorView): Offsets | undefined {
  const held = revealed.get(view);
  if (!held) return undefined;
  if (held.doc !== view.state.doc || held.selection !== view.state.selection) {
    held.release();
    return undefined;
  }
  return { anchor: held.anchor, head: held.head };
}

/** The cell, caption or textarea the caret was last read in, until the keyboard or the caret goes elsewhere. */
const surfaces = new WeakMap<EditorView, { element: HTMLElement; release: () => void }>();

export function forgetSurface(view: EditorView): void {
  surfaces.get(view)?.release();
}

function rememberSurface(view: EditorView, element: HTMLElement): void {
  if (surfaces.get(view)?.element === element) return;
  forgetSurface(view);
  const events = ['focusin', 'mousedown'] as const;
  const left = (event: Event) => {
    if (!element.contains(event.target as Node)) release();
  };
  // On the document: the toolbar and the page margin are outside `view.dom`.
  const doc = view.dom.ownerDocument;
  const release = () => {
    surfaces.delete(view);
    for (const name of events) doc.removeEventListener(name, left, true);
  };
  for (const name of events) doc.addEventListener(name, left, true);
  surfaces.set(view, { element, release });
}

/**
 * The surface the caret was in, when nothing has the keyboard now. A host that takes the keyboard from the
 * frame leaves no element focused, and ProseMirror's own selection is then the whole gloss block or picture.
 */
function droppedSurface(view: EditorView): HTMLElement | null {
  const doc = view.dom.ownerDocument;
  const element = surfaces.get(view)?.element;
  return element?.isConnected && !element.closest('[hidden]') && (!doc.activeElement || doc.activeElement === doc.body) ? element : null;
}

/** Gives the keyboard back to a dropped surface, with the caret it had. False when none was dropped. */
export function focusDroppedSurface(view: EditorView): boolean {
  const element = droppedSurface(view);
  if (!element) return false;
  const sel = view.dom.ownerDocument.getSelection();
  const { anchorNode, anchorOffset, focusNode, focusOffset } = sel ?? {};
  element.focus({ preventScroll: true });
  if (view.dom.ownerDocument.activeElement !== element) {
    forgetSurface(view);
    return false;
  }
  if (anchorNode && focusNode && element.contains(anchorNode) && element.contains(focusNode)) {
    sel!.setBaseAndExtent(anchorNode, anchorOffset!, focusNode, focusOffset!);
  }
  return true;
}

/** A finding's place in a gloss body: a stretch of one line of `raw`, the body it was made for. */
export interface GlossMark {
  raw: string;
  line: number;
  from: number;
  to: number;
}

/** The place of a source range in the gloss block at `pos`; null unless it is on cells of one line. */
export function glossMarkAt(sourceMap: SourceMap, pos: number, raw: string, mdFrom: number, mdTo: number): GlossMark | null {
  const { lineIndex } = sourceMap;
  const from = lineIndex.origToNorm(Math.min(mdFrom, mdTo));
  let to = lineIndex.origToNorm(Math.max(mdFrom, mdTo));
  if (to > from && lineIndex.norm[to - 1] === '\n') to--;
  const starts = glossLineStarts(lineIndex.norm, lineIndex.origToNorm(sourceMap.pmToMd(pos, 1)), raw);
  let line = starts.length - 1;
  while (line >= 0 && starts[line] > from) line--;
  if (line < 0 || to - starts[line] > raw.split('\n')[line].length) return null;
  const mark = { raw, line, from: from - starts[line], to: to - starts[line] };
  return glossMarkSpans(mark, raw).length > 0 ? mark : null;
}

/**
 * The spans of `raw` that a mark is on. After an edit of the body they are found again tier by tier, by the
 * unchanged words before and after; none when the marked words are gone.
 */
export function glossMarkSpans(mark: GlossMark, raw: string): GlossSpan[] {
  const { line, from, to } = mark;
  const was = glossSpans(mark.raw);
  let hit = was.filter((s) => s.line === line && (from < to ? s.from < to && s.to > from : s.from <= from && from < s.to));
  // An empty range at the end of a word stands for its last letter.
  if (hit.length === 0 && from === to) hit = was.filter((s) => s.line === line && s.to === from);
  if (raw === mark.raw || hit.length === 0) return hit;
  const tier = (s: GlossSpan) => s.kind === hit[0].kind && (s.kind !== 'free' || s.free === hit[0].free);
  const texts = (body: string, spans: GlossSpan[]) => {
    const lines = body.split('\n');
    return spans.map((s) => lines[s.line].slice(s.from, s.to));
  };
  const old = was.filter(tier);
  const now = glossSpans(raw).filter(tier);
  const a = texts(mark.raw, old);
  const b = texts(raw, now);
  const shared = Math.min(a.length, b.length);
  let head = 0;
  while (head < shared && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shared - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const found = hit.flatMap((s) => {
    const i = old.findIndex((o) => o.from === s.from);
    if (i < head || (a.length === b.length && i < a.length - tail)) return [now[i]];
    if (i >= a.length - tail) return [now[i + b.length - a.length]];
    return now.slice(head, b.length - tail);
  });
  return [...new Set(found)];
}

/** The source range, in the text as it is now, of a mark on the gloss block at `pos`. */
export function glossMarkRange(
  sourceMap: SourceMap,
  pos: number,
  raw: string,
  mark: GlossMark,
): { from: number; to: number } | null {
  const spans = raw === mark.raw ? [mark] : glossMarkSpans(mark, raw);
  if (spans.length === 0) return null;
  const { lineIndex } = sourceMap;
  const starts = glossLineStarts(lineIndex.norm, lineIndex.origToNorm(sourceMap.pmToMd(pos, 1)), raw);
  const last = spans[spans.length - 1];
  return {
    from: lineIndex.normToOrig(starts[spans[0].line] + spans[0].from),
    to: lineIndex.normToOrig(starts[last.line] + last.to),
  };
}

/** LF offsets in `norm` of the start of each body line of the gloss fence that opens at `blockStart`. */
function glossLineStarts(norm: string, blockStart: number, raw: string): number[] {
  const starts: number[] = [];
  let lineStart = norm.indexOf('\n', blockStart) + 1;
  for (const rawLine of raw.split('\n')) {
    const end = norm.indexOf('\n', lineStart);
    const docLine = norm.slice(lineStart, end < 0 ? norm.length : end);
    // Lists and quotes prefix each line; the node's raw text has no prefix.
    starts.push(lineStart + Math.max(0, docLine.lastIndexOf(rawLine)));
    lineStart = end < 0 ? norm.length : end + 1;
  }
  return starts;
}

function textOffset(el: Element, node: Node | null, offset: number): number {
  if (!node || !el.contains(node)) return (el.textContent ?? '').length;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  range.setEnd(node, offset);
  return range.toString().length;
}

function textareaOffsets(el: HTMLTextAreaElement): Offsets {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  return el.selectionDirection === 'backward' ? { anchor: end, head: start } : { anchor: start, head: end };
}

const captionPositions = (alt: string) => {
  const parsed = alt ? parseFwmd(alt) : null;
  return parsed?.ok && parsed.doc.childCount === 1 && parsed.doc.firstChild?.type.name === 'paragraph'
    ? parsed.sourceMap
    : null;
};

export interface ViewStateContext {
  view: EditorView;
  serialized: SerializePrev;
}

function normStart(sm: SerializePrev, pos: number): number {
  return sm.lineIndex.origToNorm(sm.sourceMap.pmToMd(pos, 1));
}

/** The caret in the nested surface `active`, or `undefined` when ProseMirror's own selection holds. */
function surfaceSelection(ctx: ViewStateContext, active: HTMLElement | null): Offsets | undefined {
  const { view, serialized } = ctx;
  // The toolbar's front matter box is outside `view.dom`.
  const inDrawer = !!active?.matches('.fwmd-meta-textarea') && !!view.dom.closest('.fwmd-editor')?.contains(active);
  if (!active || active === view.dom || (!view.dom.contains(active) && !inDrawer)) return undefined;
  const { lineIndex } = serialized;
  const toMd = (offsets: Offsets, base: number): Offsets => ({
    anchor: lineIndex.normToOrig(base + offsets.anchor),
    head: lineIndex.normToOrig(base + offsets.head),
  });

  const gloss = active.closest('[data-fwmd-gloss]') as PosElement | null;
  if (gloss) {
    const pos = gloss.fwmdGetPos?.();
    const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
    if (pos === undefined || !node) return undefined;
    const raw = String(node.attrs.raw || '');
    const starts = glossLineStarts(lineIndex.norm, normStart(serialized, pos), raw);
    if (active.classList.contains('fwmd-gloss-raw')) {
      const at = (offset: number) => {
        const lines = raw.slice(0, offset).split('\n');
        return (starts[lines.length - 1] ?? 0) + lines[lines.length - 1].length;
      };
      const sel = textareaOffsets(active as HTMLTextAreaElement);
      return toMd({ anchor: at(sel.anchor), head: at(sel.head) }, 0);
    }
    const cell = active.closest('[data-fwmd-cell]') as HTMLElement | null;
    if (!cell) return undefined;
    const own = cellSpans(gloss, cell, glossSpans(raw));
    if (own.length === 0) return undefined;
    const domSel = view.dom.ownerDocument.getSelection();
    const at = (n: Node | null, o: number) => {
      const before = (cell.textContent ?? '').slice(0, textOffset(cell, n, o));
      // The source holds the written form of the cell. The `x` keeps the period or mark before what follows.
      let span = own[0];
      let text = `${before}x`;
      if (own.length > 1 && span.kind === 'mb') {
        const pieces = glossMorphPieces(text);
        const k = Math.min(pieces.length, own.length) - 1;
        span = own[k];
        text = pieces[k];
      }
      const length = span.kind === 'free' ? before.trimStart().length : glossCellText(span.kind, text).length - 1;
      return starts[span.line] + span.from + Math.min(length, span.to - span.from);
    };
    return toMd(
      {
        anchor: at(domSel?.anchorNode ?? null, domSel?.anchorOffset ?? 0),
        head: at(domSel?.focusNode ?? null, domSel?.focusOffset ?? 0),
      },
      0,
    );
  }

  const caption = active.closest('.fwmd-caption') as CaptionElement | null;
  if (caption?.fwmdCaptionView) {
    const pos = (caption.parentElement as PosElement | null)?.fwmdGetPos?.();
    const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
    if (pos === undefined || !node) return undefined;
    const alt = String(node.attrs.alt || '');
    const map = captionPositions(alt);
    const at = (p: number) => Math.min(alt.length, map ? map.pmToMd(p, -1) : Math.max(0, p - 1));
    const { anchor, head } = caption.fwmdCaptionView.state.selection;
    // The picture's source starts `![`, then the caption as stored.
    return toMd({ anchor: at(anchor), head: at(head) }, normStart(serialized, pos) + 2);
  }

  if (active.tagName !== 'TEXTAREA') return undefined;
  const textarea = active as HTMLTextAreaElement;
  const first = view.state.doc.firstChild;
  if (first?.type.name === 'front_matter' && textarea.value === String(first.attrs.raw || '')) {
    return toMd(textareaOffsets(textarea), 0);
  }
  return undefined;
}

function richSelection(ctx: ViewStateContext): Offsets {
  const { view, serialized } = ctx;
  const { sourceMap } = serialized;
  const { anchor, head, from, to, empty, $head } = view.state.selection;
  if (empty) {
    // Stay on the side of the text the caret touches, so a word's end is not reported past its `]{.v}`.
    const before = $head.parent.isTextblock ? $head.nodeBefore : null;
    const touchesWord = before?.isText && /\S$/.test(before.text ?? '');
    const at = sourceMap.pmToMd(head, touchesWord ? -1 : 1);
    return { anchor: at, head: at };
  }
  const range = sourceMap.pmRangeToMd(from, to);
  return anchor <= head ? { anchor: range.from, head: range.to } : { anchor: range.to, head: range.from };
}

function visibleBlocks(ctx: ViewStateContext): { from: number; to: number }[] {
  const { view, serialized } = ctx;
  const height = view.dom.ownerDocument.defaultView?.innerHeight ?? 0;
  let from = -1;
  let to = -1;
  const entries = new Map(serialized.blockEntries.map((e) => [e.pmFrom, e]));
  // `nodeDOM` searches from the first block each time, so pair the blocks with their elements instead.
  const elements = [...view.dom.children].filter((el) => !el.classList.contains('ProseMirror-widget'));
  const paired = elements.length === view.state.doc.childCount;
  view.state.doc.forEach((_node, pos, index) => {
    const dom = paired ? elements[index] : (view.nodeDOM(pos) as Element | null);
    const rect = dom?.getBoundingClientRect?.();
    const entry = entries.get(pos);
    if (!rect || !entry || rect.height <= 0 || rect.bottom <= 0 || rect.top >= height) return;
    if (from < 0) from = entry.mdNormFrom;
    to = entry.mdNormTo;
  });
  if (from < 0) return [];
  const { lineIndex } = serialized;
  return [{ from: lineIndex.normToOrig(from), to: lineIndex.normToOrig(to) }];
}

export function readViewState(ctx: ViewStateContext): EditorViewState {
  const active = ctx.view.dom.ownerDocument.activeElement as HTMLElement | null;
  const nested = surfaceSelection(ctx, active);
  if (nested) {
    revealed.get(ctx.view)?.release();
    rememberSurface(ctx.view, active!);
  }
  const caret = () => {
    const held = heldSelection(ctx.view);
    if (held) return held;
    const dropped = droppedSurface(ctx.view);
    return (dropped && surfaceSelection(ctx, dropped)) || richSelection(ctx);
  };
  return { ...(nested ?? caret()), visible: visibleBlocks(ctx) };
}

/** The box that edits the front matter, opened: the toolbar's drawer, or else the card's. */
function openFrontMatter(view: EditorView): HTMLTextAreaElement | null {
  const toolbar = view.dom.closest('.fwmd-has-toolbar');
  const card = view.nodeDOM(0) as HTMLElement | null;
  const root = toolbar?.querySelector<HTMLElement>('.fwmd-toolbar-meta-drawer') ?? card;
  const textarea = root?.querySelector('textarea') ?? null;
  if (textarea?.closest('[hidden]')) {
    (toolbar?.querySelector<HTMLElement>('.fwmd-tb-meta') ?? card?.querySelector<HTMLElement>('.fwmd-fm-strip'))?.click();
  }
  return textarea;
}

/**
 * Puts a revealed range that lies inside the front matter, a gloss cell or a picture caption into that surface, so the caret
 * the editor reports back is the one asked for. With `focus: false` the focus stays where it is and the range
 * is held instead. Returns false when the range is not inside one.
 */
export function selectInSurface(
  ctx: ViewStateContext,
  mdFrom: number,
  mdTo: number,
  { focus = true }: { focus?: boolean } = {},
): boolean {
  const { view, serialized } = ctx;
  const { lineIndex } = serialized;
  const from = lineIndex.origToNorm(mdFrom);
  const to = lineIndex.origToNorm(mdTo);
  let done = false;
  const hold = (el: Element | null | undefined) => {
    holdRevealed(view, { anchor: mdFrom, head: mdTo });
    scrollToReveal(el);
    done = true;
    return false;
  };
  // Left to ProseMirror, the whole front matter would be selected, and typing would replace it.
  const first = view.state.doc.firstChild;
  if (first?.type.name === 'front_matter' && to <= String(first.attrs.raw || '').length) {
    const textarea = focus ? openFrontMatter(view) : null;
    if (!textarea) {
      hold(view.nodeDOM(0) as Element | null);
      return true;
    }
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(from, to);
    // Behind the toolbar, the hidden card takes the page to the top.
    scrollToReveal(view.nodeDOM(0) as Element | null);
    return true;
  }
  view.state.doc.descendants((node: PmNode, pos: number) => {
    if (done) return false;
    if (node.type.name === 'image') {
      const start = normStart(serialized, pos) + 2;
      const alt = String(node.attrs.alt || '');
      const figure = view.nodeDOM(pos) as Element | null;
      const caption = figure?.querySelector('.fwmd-caption') as CaptionElement | null;
      const inner = caption?.fwmdCaptionView;
      if (!inner || !alt || from < start || to > start + alt.length) return true;
      if (!focus) return hold(figure);
      const map = captionPositions(alt);
      const at = (o: number) => (map ? map.mdToPm(o) : o + 1);
      inner.focus();
      inner.dispatch(
        inner.state.tr.setSelection(TextSelection.create(inner.state.doc, at(from - start), at(to - start))),
      );
      scrollToReveal(figure);
      done = true;
      return false;
    }
    if (node.type.name === 'gloss_block') {
      const raw = String(node.attrs.raw || '');
      const starts = glossLineStarts(lineIndex.norm, normStart(serialized, pos), raw);
      const span = glossSpans(raw).find(
        (s) => from >= starts[s.line] + s.from && to <= starts[s.line] + s.to,
      );
      const cell = span
        ? ((view.nodeDOM(pos) as Element | null)?.querySelector(cellSelector(span)) as HTMLElement | null)
        : null;
      if (!span) {
        // Across cells, which no DOM selection can cover: the range is held, at the first cell it touches.
        const spans = glossSpans(raw);
        const lines = raw.split('\n');
        const end = (starts[lines.length - 1] ?? 0) + lines[lines.length - 1].length;
        const first = spans.find((s) => starts[s.line] + s.to > from && starts[s.line] + s.from < to);
        if (!first || from < starts[0] || to > end) return false;
        const block = view.nodeDOM(pos) as Element | null;
        return hold(block?.querySelector(cellSelector(first)) ?? block);
      }
      if (!focus) return hold(cell ?? (view.nodeDOM(pos) as Element | null));
      if (!cell) return false;
      // The browser's own scroll would not clear the toolbar, and may move a cell that is on screen.
      cell.focus({ preventScroll: true });
      const text = cell.firstChild;
      const sel = cell.ownerDocument.getSelection();
      if (text && sel) {
        const base = starts[span.line] + span.from;
        const max = (text.textContent ?? '').length;
        const range = cell.ownerDocument.createRange();
        range.setStart(text, Math.min(max, from - base));
        range.setEnd(text, Math.min(max, to - base));
        sel.removeAllRanges();
        sel.addRange(range);
      }
      scrollToReveal(cell);
      done = true;
      return false;
    }
    return true;
  });
  return done;
}

/** The text node and offset the browser would put the caret at for a point on screen. */
function caretAtPoint(doc: Document, x: number, y: number): { node: Text; offset: number } | null {
  let node: Node | undefined;
  let offset = 0;
  if (typeof doc.caretPositionFromPoint === 'function') {
    const at = doc.caretPositionFromPoint(x, y);
    node = at?.offsetNode;
    offset = at?.offset ?? 0;
  } else {
    const range = doc.caretRangeFromPoint?.(x, y);
    node = range?.startContainer;
    offset = range?.startOffset ?? 0;
  }
  return node?.nodeType === 3 ? { node: node as Text, offset } : null;
}

/**
 * Whether the point is on a letter beside the caret place, and on which side of it: -1 the one before, 1 the one
 * after, 0 neither (a margin, or the space after a line's end, where the browser still gives a caret place).
 */
function letterSide(node: Text, offset: number, x: number, y: number): -1 | 0 | 1 {
  const covers = (from: number, to: number) => {
    const range = node.ownerDocument.createRange();
    range.setStart(node, Math.max(0, from));
    range.setEnd(node, Math.min(node.length, to));
    return Array.from(range.getClientRects()).some(
      (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
    );
  };
  // Two code units where a character has two.
  const low = (i: number) => /[\udc00-\udfff]/.test(node.data.charAt(i));
  if (offset > 0 && covers(offset - (low(offset - 1) ? 2 : 1), offset)) return -1;
  if (offset < node.length && covers(offset, offset + (low(offset + 1) ? 2 : 1))) return 1;
  return 0;
}

/**
 * The source offset of the text at a screen point, leaving the selection, focus and scroll alone. Null off the
 * text, and wherever the offset cannot be told exactly.
 */
export function sourceOffsetAtPoint(ctx: ViewStateContext, x: number, y: number): number | null {
  const { view, serialized } = ctx;
  // The browser's lookup throws on NaN and Infinity.
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const caret = caretAtPoint(view.dom.ownerDocument, x, y);
  if (!caret || !view.dom.contains(caret.node)) return null;
  const { node, offset } = caret;
  const side = letterSide(node, offset, x, y);
  if (side === 0) return null;
  const element = node.parentElement!;
  const { lineIndex, sourceMap } = serialized;

  const gloss = element.closest('[data-fwmd-gloss]') as PosElement | null;
  if (gloss) {
    const cell = element.closest('[data-fwmd-cell]') as HTMLElement | null;
    const pos = gloss.fwmdGetPos?.();
    const block = pos === undefined ? null : view.state.doc.nodeAt(pos);
    if (!cell || pos === undefined || !block) return null;
    const raw = String(block.attrs.raw || '');
    const own = cellSpans(gloss, cell, glossSpans(raw));
    if (own.length !== 1) return null;
    const line = glossLineStarts(lineIndex.norm, normStart(serialized, pos), raw)[own[0].line];
    // Exact only while the cell shows its source as it is; an escape or a joiner it leaves out would shift it.
    if (lineIndex.norm.slice(line + own[0].from, line + own[0].to) !== cell.textContent) return null;
    return lineIndex.normToOrig(line + own[0].from + textOffset(cell, node, offset));
  }

  if (element.closest('[contenteditable="false"], .fwmd-caption')) return null;
  const start = view.posAtDOM(node, 0);
  const end = start + node.length;
  // What is drawn in place of a picture, a note or raw HTML is not the document's own text.
  if (start < 0 || end > view.state.doc.content.size || view.state.doc.textBetween(start, end) !== node.data) return null;
  return sourceMap.pmToMd(start + offset, side);
}
