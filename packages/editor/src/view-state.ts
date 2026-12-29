/**
 * Where the caret is and what is on screen, in UTF-16 offsets of the Markdown text, for hosts that show a
 * Rich editor to other tools. The caret may sit in ProseMirror or in one of the nested surfaces (gloss cell,
 * picture caption, raw textarea); each is mapped back to the source, and reverse mapping puts a revealed
 * range into the same surface.
 */
import type { Node as PmNode } from 'prosemirror-model';
import { type Selection, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { glossCellText, glossMorphPieces } from './gloss-model.js';
import {
  findGlossCellElement,
  findGlossCellElementForSpan,
  glossBody,
  glossCellFromElement,
  glossLineStarts,
  glossSpansInNormRange,
  spansForCell,
} from './gloss-cells.js';
import { parseFwmd } from './parse.js';
import { computeLfLineStarts, upperBound } from './lines.js';
import { scrollToReveal } from './reveal.js';
import type { SerializePrev } from './serialize.js';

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

/** A range revealed inside a surface that was not given the focus, held until the caret next moves. */
interface Revealed extends Offsets {
  doc: PmNode;
  selection: Selection;
  release: () => void;
}

const revealed = new WeakMap<EditorView, Revealed>();

export function holdRevealed(view: EditorView, offsets: Offsets): void {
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

/** What has the keyboard, or what had it when the host took it from the frame. */
export function keyboardElement(view: EditorView): Element | null {
  return droppedSurface(view) ?? view.dom.ownerDocument.activeElement;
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
    const hit = glossCellFromElement(active, gloss);
    if (!hit) return undefined;
    const { el: cell, key } = hit;
    const own = spansForCell(gloss, key, glossBody(raw));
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
      const length =
        span.kind === 'free'
          ? before.trimStart().length
          : span.kind === 'tx' ||
              span.kind === 'mb' ||
              span.kind === 'ge' ||
              span.kind === 'ps' ||
              span.kind === 'wg' ||
              span.kind === 'wc' ||
              span.kind === 'wt'
            ? glossCellText(span.kind, text).length - 1
            : before.trimStart().length;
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
      // Shown as source: unmatched lines, or the Source button.
      const box = (view.nodeDOM(pos) as Element | null)?.querySelector<HTMLTextAreaElement>('textarea.fwmd-gloss-raw');
      if (box) {
        const lines = raw.split('\n');
        const lineStarts = computeLfLineStarts(raw);
        const last = lines.length - 1;
        if (from < starts[0] || to > starts[last] + lines[last].length) return true;
        if (!focus) return hold(box);
        const at = (md: number) => {
          const line = upperBound(starts, md);
          return lineStarts[line] + Math.max(0, Math.min(lines[line].length, md - starts[line]));
        };
        box.focus({ preventScroll: true });
        box.setSelectionRange(at(from), at(to));
        scrollToReveal(box);
        done = true;
        return false;
      }
      const { containing: span, overlapping } = glossSpansInNormRange(glossBody(raw), starts, from, to);
      const glossEl = view.nodeDOM(pos) as Element | null;
      const cell = span && glossEl ? findGlossCellElement(glossEl, span) : null;
      if (!span) {
        // Across cells, which no DOM selection can cover: the range is held, at the first cell it touches.
        const lines = raw.split('\n');
        const end = (starts[lines.length - 1] ?? 0) + lines[lines.length - 1].length;
        if (overlapping.length === 0 || from < starts[0] || to > end) return false;
        return hold((glossEl && findGlossCellElementForSpan(glossEl, overlapping[0])) ?? glossEl);
      }
      if (!focus) return hold(cell ?? glossEl);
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
    const hit = glossCellFromElement(element, gloss);
    const pos = gloss.fwmdGetPos?.();
    const block = pos === undefined ? null : view.state.doc.nodeAt(pos);
    if (!hit || pos === undefined || !block) return null;
    const raw = String(block.attrs.raw || '');
    const own = spansForCell(gloss, hit.key, glossBody(raw));
    if (own.length !== 1) return null;
    const line = glossLineStarts(lineIndex.norm, normStart(serialized, pos), raw)[own[0].line];
    // Exact only while the cell shows its source as it is; an escape or a joiner it leaves out would shift it.
    if (lineIndex.norm.slice(line + own[0].from, line + own[0].to) !== hit.el.textContent) return null;
    return lineIndex.normToOrig(line + own[0].from + textOffset(hit.el, node, offset));
  }

  if (element.closest('[contenteditable="false"], .fwmd-caption')) return null;
  const start = view.posAtDOM(node, 0);
  const end = start + node.length;
  // What is drawn in place of a picture, a note or raw HTML is not the document's own text.
  if (start < 0 || end > view.state.doc.content.size || view.state.doc.textBetween(start, end) !== node.data) return null;
  return sourceMap.pmToMd(start + offset, side);
}
