/**
 * Single owner for the cells of an interlinear example: which source range each cell stands for,
 * which cell a source offset is in, and which cells a finding marks (including after edits).
 *
 * Tier parsing and word/morpheme rules come from `markdown-it-fwmd` (ADR 0009). The node view
 * registers its rendered cell elements and active morpheme division here so `view-state.ts` and
 * `plugins/diagnostics.ts` never round-trip cell identity or division state through DOM attributes.
 */
import { morphsOfToken, parseGlossDetailed, wordsOfLine } from 'markdown-it-fwmd/gloss';
import { readBlock, readContext } from 'markdown-it-fwmd/runs';
import { computeLfLineStarts, upperBound } from './lines.js';
import type { SourceMap } from './source-map.js';
import type { TextChange } from './serialize.js';
import { computeMinimalChanges } from './text-change.js';

export type GlossCellKind =
  | 'tx'
  | 'mb'
  | 'lc'
  | 'ge'
  | 'ps'
  | 'wg'
  | 'wc'
  | 'wt'
  | 'ap'
  | 'wa'
  | 'am'
  | 'ms'
  | 'sn'
  | 'wq'
  | 'free';

type GlossTierLevel = 'word' | 'morpheme' | 'free';

const TIER_LEVEL: Record<GlossCellKind, GlossTierLevel> = {
  tx: 'word',
  wg: 'word',
  wc: 'word',
  wt: 'word',
  ap: 'word',
  wa: 'word',
  wq: 'word',
  mb: 'morpheme',
  lc: 'morpheme',
  ge: 'morpheme',
  ps: 'morpheme',
  am: 'morpheme',
  ms: 'morpheme',
  sn: 'morpheme',
  free: 'free',
};

const HIDDEN_ID_TIERS = new Set<string>(['wa', 'am', 'ms', 'sn', 'wq']);

export const isWordCellKind = (kind: GlossCellKind): boolean => TIER_LEVEL[kind] === 'word';
export const isMorphemeCellKind = (kind: GlossCellKind): boolean => TIER_LEVEL[kind] === 'morpheme';

/** Logical identity of a cell in a gloss example. */
export interface GlossCellKey {
  kind: GlossCellKind;
  /** Word index for word/morpheme tiers; -1 for free. */
  word: number;
  /** Morpheme index for morpheme tiers; -1 for word/free. */
  morph: number;
  /** Free tier index for free; -1 for word/morpheme. */
  free: number;
}

/** A stretch of a gloss body (or Markdown source), in UTF-16 offsets. */
export interface GlossStretch {
  from: number;
  to: number;
}

/** The stretch of a gloss body that one source cell stands for. */
export interface GlossSpan extends GlossCellKey {
  line: number;
  from: number;
  to: number;
}

/**
 * Active morpheme division while a writer is typing `-` or `=` inside an `mb` cell before
 * leaving it: the single grid column at `(word, morph)` stands for `added + 1` source morphemes.
 */
export interface GlossDivision {
  word: number;
  morph: number;
  added: number;
}

/**
 * A finding's place in a gloss body. `origin` is where it was reported; `at` is that place
 * carried to `raw`, the body as it is now, or null where it can no longer be told.
 */
export interface GlossMark {
  origin: GlossStretch & { raw: string };
  raw: string;
  at: GlossStretch | null;
}

/** A gloss body parsed once for the many queries/findings of one example. */
export interface GlossBody {
  raw: string;
  spans: GlossSpan[];
  lineStarts: number[];
}

export interface RegisteredGlossCell {
  el: HTMLElement;
  key: GlossCellKey;
}

// ---- Parsing via markdown-it-fwmd ----------------------------------------------------------

function splitLinesWithStarts(raw: string): { lines: string[]; lineStarts: number[] } {
  if (!raw.includes('\r')) {
    return { lines: raw.split('\n'), lineStarts: computeLfLineStarts(raw) };
  }
  const lines: string[] = [];
  const lineStarts: number[] = [0];
  const re = /\r?\n/g;
  let last = 0;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    lines.push(raw.slice(last, m.index));
    last = m.index + m[0].length;
    lineStarts.push(last);
  }
  lines.push(raw.slice(last));
  return { lines, lineStarts };
}

function pushWordSpans(
  spans: GlossSpan[],
  kind: 'tx' | 'wg' | 'wc' | 'wt' | 'ap',
  line: number,
  textStart: number,
  text: string,
): void {
  const tokRe = /\S+/g;
  let word = 0;
  for (let t = tokRe.exec(text); t; t = tokRe.exec(text)) {
    const from = textStart + t.index;
    spans.push({ kind, word: word++, morph: -1, free: -1, line, from, to: from + t[0].length });
  }
}

function pushFlatMorphemeSpans(
  spans: GlossSpan[],
  kind: 'lc',
  line: number,
  textStart: number,
  text: string,
  words: readonly (readonly string[])[],
): void {
  const tokRe = /\S+/g;
  let word = 0;
  let morph = 0;
  for (let t = tokRe.exec(text); t && word < words.length; t = tokRe.exec(text)) {
    while (word < words.length && morph >= words[word].length) {
      word++;
      morph = 0;
    }
    if (word >= words.length) return;
    const from = textStart + t.index;
    spans.push({ kind, word, morph, free: -1, line, from, to: from + t[0].length });
    morph++;
  }
}

function pushMorphemeSpans(
  spans: GlossSpan[],
  kind: 'mb' | 'ge' | 'ps',
  line: number,
  textStart: number,
  text: string,
  words: readonly (readonly string[])[],
): void {
  const tokRe = /\S+/g;
  let word = 0;
  let morph = 0;
  for (let t = tokRe.exec(text); t && word < words.length; t = tokRe.exec(text)) {
    const tok = t[0];
    let cursor = 0;
    for (const piece of morphsOfToken(tok)) {
      while (word < words.length && morph >= words[word].length) {
        word++;
        morph = 0;
      }
      if (word >= words.length) return;
      const at = tok.indexOf(piece, cursor);
      if (at < 0) continue;
      const from = textStart + t.index + at;
      spans.push({ kind, word, morph, free: -1, line, from, to: from + piece.length });
      cursor = at + piece.length;
      morph++;
    }
  }
}

const defaultRunContext = readContext('');

function glossFenceFor(raw: string): string {
  let maxTicks = 2;
  for (const m of raw.matchAll(/`+/g)) {
    if (m[0].length > maxTicks) maxTicks = m[0].length;
  }
  return '`'.repeat(maxTicks + 1);
}

/**
 * The source spans of every cell in a gloss body, parsed via `markdown-it-fwmd`.
 *
 * Uses `parseGlossDetailed` (which runs `readGlossTiers` and `alignGloss`) for valid glosses so
 * empty free tiers and word/morpheme grouping come straight from the parser without spinning up
 * a full `markdown-it` parse. Falls back to `readBlock` from `markdown-it-fwmd/runs` when a gloss
 * is structurally invalid so tier markers are never re-parsed in `@fwmd/editor`.
 *
 * Note: `markdown-it-fwmd/gloss` does not yet export `Tier.textStart` or per-morpheme offsets,
 * and `markdown-it-fwmd/runs` skips empty free tiers (`!tier.text`). For non-empty tiers,
 * `textStart` is derived exactly from `rawLine.replace(/\s+$/, '').length - tier.text.length`
 * (matching `gloss-tiers.ts`), and morpheme columns walk `morphsOfToken` in lockstep with
 * `gloss.mbwords` / `gewords` / `pswords`.
 */
export function glossSpans(raw: string): GlossSpan[] {
  const spans: GlossSpan[] = [];
  const { lines, lineStarts } = splitLinesWithStarts(raw);
  const parsed = parseGlossDetailed(raw);

  if (parsed.ok) {
    const { gloss } = parsed;
    let free = 0;
    for (const tier of gloss.tiers) {
      if (HIDDEN_ID_TIERS.has(tier.marker)) continue;
      const line = tier.line - 1;
      const rawLine = lines[line] ?? '';
      const textStart = tier.text
        ? rawLine.replace(/\s+$/, '').length - tier.text.length
        : rawLine.length;

      if (tier.marker === 'lt' || tier.marker === 'ft' || tier.marker === 'nt') {
        spans.push({
          kind: 'free',
          word: -1,
          morph: -1,
          free: free++,
          line,
          from: textStart,
          to: textStart + tier.text.length,
        });
      } else if (tier.marker === 'tx' || tier.marker === 'wg' || tier.marker === 'wc' || tier.marker === 'wt' || tier.marker === 'ap') {
        pushWordSpans(spans, tier.marker, line, textStart, tier.text);
      } else if (tier.marker === 'lc') {
        if (gloss.mbwords) pushFlatMorphemeSpans(spans, 'lc', line, textStart, tier.text, gloss.mbwords);
      } else if (tier.marker === 'mb' || tier.marker === 'ge' || tier.marker === 'ps') {
        const words =
          tier.marker === 'mb'
            ? gloss.mbwords
            : tier.marker === 'ge'
              ? gloss.gewords
              : gloss.pswords;
        if (words) pushMorphemeSpans(spans, tier.marker, line, textStart, tier.text, words);
      }
    }
    return spans;
  }

  // Invalid gloss: reuse `readBlock` from `markdown-it-fwmd/runs` (still runs `readGlossTiers`).
  const fence = glossFenceFor(raw);
  const prefix = `${fence}{.gloss}\n`;
  const wrapped = `${prefix}${raw}\n${fence}\n`;
  const { runs } = readBlock(wrapped, { context: defaultRunContext, offset: 0 });
  const mbRun = runs.find((r) => r.from >= 0 && r.kind === 'mb');
  const mbWords = mbRun ? wordsOfLine(mbRun.text) : undefined;
  let free = 0;
  for (const run of runs) {
    if (run.from < 0 || run.kind === 'prose') continue;
    const absFrom = run.from - prefix.length;
    const line = upperBound(lineStarts, absFrom);
    const textStart = absFrom - lineStarts[line];
    if (run.kind === 'lt' || run.kind === 'ft' || run.kind === 'nt') {
      spans.push({
        kind: 'free',
        word: -1,
        morph: -1,
        free: free++,
        line,
        from: textStart,
        to: textStart + run.text.length,
      });
    } else if (run.kind === 'tx' || run.kind === 'wg' || run.kind === 'wc' || run.kind === 'wt') {
      pushWordSpans(spans, run.kind, line, textStart, run.text);
    } else if (run.kind === 'lc') {
      if (mbWords) pushFlatMorphemeSpans(spans, 'lc', line, textStart, run.text, mbWords);
    } else if (run.kind === 'mb' || run.kind === 'ge' || run.kind === 'ps') {
      pushMorphemeSpans(spans, run.kind, line, textStart, run.text, wordsOfLine(run.text));
    }
  }
  return spans;
}

export function glossBody(raw: string): GlossBody {
  return { raw, spans: glossSpans(raw), lineStarts: splitLinesWithStarts(raw).lineStarts };
}

// ---- Cell identity & division mapping ------------------------------------------------------

export const sameCellKey = (a: GlossCellKey, b: GlossCellKey): boolean =>
  a.kind === b.kind && a.word === b.word && a.morph === b.morph && a.free === b.free;

/** Where a grid column's morpheme sits in the source model, accounting for an active division. */
export function cellToModelMorph(key: GlossCellKey, division: GlossDivision | null | undefined): number {
  if (division && isMorphemeCellKind(key.kind) && key.word === division.word && key.morph > division.morph) {
    return key.morph + division.added;
  }
  return key.morph;
}

/** How many source morphemes a grid cell stands for (1 unless actively divided). */
export function cellPieces(key: GlossCellKey, division: GlossDivision | null | undefined): number {
  if (division && isMorphemeCellKind(key.kind) && key.word === division.word && key.morph === division.morph) {
    return division.added + 1;
  }
  return 1;
}

/** Whether the cell with `key` (in grid coordinates under `division`) covers source `span`. */
export function standsFor(
  span: GlossSpan,
  key: GlossCellKey,
  division: GlossDivision | null | undefined = null,
): boolean {
  if (span.kind !== key.kind || span.word !== key.word) return false;
  const level = TIER_LEVEL[key.kind];
  if (level === 'free') return span.free === key.free;
  if (level === 'word') return span.morph === key.morph;
  const morph = cellToModelMorph(key, division);
  const pieces = cellPieces(key, division);
  return span.morph >= morph && span.morph < morph + pieces;
}

/** The source spans a cell stands for under `division`. */
export function spansOfCell(
  spans: readonly GlossSpan[],
  key: GlossCellKey,
  division: GlossDivision | null | undefined = null,
): GlossSpan[] {
  return spans.filter((s) => standsFor(s, key, division));
}

/** Whether any of `marked` spans belongs to the cell `key` under `division`. */
export function isCellMarked(
  marked: readonly GlossSpan[],
  key: GlossCellKey,
  division: GlossDivision | null | undefined = null,
): boolean {
  return marked.some((s) => standsFor(s, key, division));
}

// ---- Rendered gloss cell registry ----------------------------------------------------------

interface RegisteredGloss {
  cells: readonly RegisteredGlossCell[];
  byEl: WeakSet<Element>;
  division: GlossDivision | null;
}

const glossRegistry = new WeakMap<Element, RegisteredGloss>();
const cellOwner = new WeakMap<Element, { gloss: Element; el: HTMLElement; key: GlossCellKey }>();

/** Registers the rendered cells of a gloss block element, replacing any prior registration. */
export function registerGlossCells(
  glossEl: Element,
  cells: readonly RegisteredGlossCell[],
  division: GlossDivision | null = null,
): void {
  const byEl = new WeakSet<Element>();
  for (const cell of cells) {
    byEl.add(cell.el);
    cellOwner.set(cell.el, { gloss: glossEl, el: cell.el, key: cell.key });
  }
  glossRegistry.set(glossEl, { cells, byEl, division });
}

/** Updates the active morpheme division for a registered gloss block element. */
export function setGlossDivision(glossEl: Element, division: GlossDivision | null): void {
  const entry = glossRegistry.get(glossEl);
  if (entry) entry.division = division;
}

/** Reads the active morpheme division for a registered gloss block element. */
export function getGlossDivision(glossEl: Element): GlossDivision | null {
  return glossRegistry.get(glossEl)?.division ?? null;
}

/** Clears the cell registry entry when a gloss node view is destroyed. */
export function clearGlossCells(glossEl: Element): void {
  glossRegistry.delete(glossEl);
}

/** All registered cells of a gloss block element. */
export function glossCellsOf(glossEl: Element): readonly RegisteredGlossCell[] {
  return glossRegistry.get(glossEl)?.cells ?? [];
}

/** Finds the registered cell containing `target` (stopping at `root` if given). */
export function glossCellFromElement(
  target: Element | null | undefined,
  root?: Element | null,
): { gloss: Element; el: HTMLElement; key: GlossCellKey } | null {
  let el: Element | null | undefined = target;
  while (el) {
    const hit = cellOwner.get(el);
    if (hit && glossRegistry.get(hit.gloss)?.byEl.has(hit.el) && (!root || root.contains(hit.gloss))) {
      return hit;
    }
    if (el === root) break;
    el = el.parentElement;
  }
  return null;
}

/** Finds the DOM element for an exact grid cell key in a registered gloss block. */
export function findGlossCellElement(glossEl: Element, key: GlossCellKey): HTMLElement | null {
  const entry = glossRegistry.get(glossEl);
  if (!entry) return null;
  return entry.cells.find((c) => sameCellKey(c.key, key))?.el ?? null;
}

/** Finds the DOM element standing for a source span in a registered gloss block (accounting for division). */
export function findGlossCellElementForSpan(glossEl: Element, span: GlossSpan): HTMLElement | null {
  const entry = glossRegistry.get(glossEl);
  if (!entry) return null;
  return entry.cells.find((c) => standsFor(span, c.key, entry.division))?.el ?? null;
}

/** The source spans a registered cell element stands for. */
export function spansForCell(glossEl: Element, key: GlossCellKey, body: GlossBody): GlossSpan[] {
  return spansOfCell(body.spans, key, getGlossDivision(glossEl));
}

// ---- Source offsets & line starts ----------------------------------------------------------

/** LF offsets in `norm` of the start of each body line of the gloss fence that opens at `blockStart`. */
export function glossLineStarts(norm: string, blockStart: number, raw: string): number[] {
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

/** Where each line of the body of the gloss block at `pos` starts in the normalized text. */
export function glossStarts(sourceMap: SourceMap, pos: number, raw: string): number[] {
  const { lineIndex } = sourceMap;
  return glossLineStarts(lineIndex.norm, lineIndex.origToNorm(sourceMap.pmToMd(pos, 1)), raw);
}

/** The spans a body stretch lies on: none unless it lies on one line (one tier). */
export function markedSpans({ raw, spans, lineStarts }: GlossBody, { from, to }: GlossStretch): GlossSpan[] {
  const line = upperBound(lineStarts, from);
  const start = lineStarts[line];
  if (to - start > (lineStarts[line + 1] ?? raw.length + 1) - 1 - start) return [];
  const a = from - start;
  const b = to - start;
  const on = spans.filter((s) => s.line === line && (a < b ? s.from < b && s.to > a : s.from <= a && a < s.to));
  // An empty range at the end of a word stands for its last letter.
  return on.length > 0 || a < b ? on : spans.filter((s) => s.line === line && s.to === a);
}

/**
 * Given normalized document offsets `normFrom..normTo` and the gloss body's line starts,
 * returns the single span containing the whole range (if any) and all overlapping spans.
 */
export function glossSpansInNormRange(
  body: GlossBody,
  starts: readonly number[],
  normFrom: number,
  normTo: number,
): { containing: GlossSpan | null; overlapping: GlossSpan[] } {
  const containing =
    body.spans.find((s) => normFrom >= starts[s.line] + s.from && normTo <= starts[s.line] + s.to) ?? null;
  const overlapping = body.spans.filter(
    (s) => starts[s.line] + s.to > normFrom && starts[s.line] + s.from < normTo,
  );
  return { containing, overlapping };
}

/** Which source cell a Markdown offset (or range) falls in; null if outside any cell or spanning tiers. */
export function glossCellAtOffset(
  sourceMap: SourceMap,
  pos: number,
  body: GlossBody,
  mdFrom: number,
  mdTo = mdFrom,
  starts = glossStarts(sourceMap, pos, body.raw),
): GlossSpan | null {
  const { lineIndex } = sourceMap;
  const from = lineIndex.origToNorm(Math.min(mdFrom, mdTo));
  let to = lineIndex.origToNorm(Math.max(mdFrom, mdTo));
  if (to > from && lineIndex.norm[to - 1] === '\n') to--;
  const line = upperBound(starts, from);
  if (from < starts[line]) return null;
  const col = from - starts[line];
  const on = markedSpans(body, {
    from: body.lineStarts[line] + col,
    to: body.lineStarts[line] + col + to - from,
  });
  return on[0] ?? null;
}

/** The source range, in the text as it is now, of a mark on the gloss block at `pos`. */
export function glossMarkRange(sourceMap: SourceMap, pos: number, { raw, at }: GlossMark): GlossStretch | null {
  if (!at) return null;
  const { lineIndex } = sourceMap;
  const starts = glossStarts(sourceMap, pos, raw);
  const lineStarts = splitLinesWithStarts(raw).lineStarts;
  const line = upperBound(lineStarts, at.from);
  const from = starts[line] + at.from - lineStarts[line];
  return { from: lineIndex.normToOrig(from), to: lineIndex.normToOrig(from + at.to - at.from) };
}

/** The Markdown source range that a cell stands for (first to last span when divided). */
export function cellSourceRange(
  sourceMap: SourceMap,
  pos: number,
  body: GlossBody,
  key: GlossCellKey,
  division: GlossDivision | null | undefined = null,
  starts = glossStarts(sourceMap, pos, body.raw),
): GlossStretch | null {
  const own = spansOfCell(body.spans, key, division);
  if (own.length === 0) return null;
  const first = own[0];
  const last = own[own.length - 1];
  if (first.line !== last.line) return null;
  const { lineIndex } = sourceMap;
  const lineBase = starts[first.line];
  return {
    from: lineIndex.normToOrig(lineBase + first.from),
    to: lineIndex.normToOrig(lineBase + last.to),
  };
}

// ---- Diagnostic marks & carrying across edits ----------------------------------------------

/** The place of a source range in the gloss block at `pos`; null unless it is on cells of one tier. */
export function glossMarkAt(
  sourceMap: SourceMap,
  pos: number,
  body: GlossBody,
  starts: readonly number[],
  mdFrom: number,
  mdTo: number,
): GlossMark | null {
  const { lineIndex } = sourceMap;
  const from = lineIndex.origToNorm(Math.min(mdFrom, mdTo));
  let to = lineIndex.origToNorm(Math.max(mdFrom, mdTo));
  if (to > from && lineIndex.norm[to - 1] === '\n') to--;
  const line = upperBound(starts, from);
  if (from < starts[line]) return null;
  const col = from - starts[line];
  const at = { from: body.lineStarts[line] + col, to: body.lineStarts[line] + col + to - from };
  if (markedSpans(body, at).length === 0) return null;
  const { raw } = body;
  return { origin: { raw, ...at }, raw, at };
}

interface Unpadded {
  text: string;
  at: number[];
}

/**
 * The body without the spacing that writing a cell may redo in any of its tiers: the padding that lines the
 * columns up, and the space between morphemes of one word. `at[i]` is where the `i`th letter kept was.
 */
function unpadded(raw: string): Unpadded {
  let text = '';
  const at: number[] = [];
  const space = (i: number) => raw[i] === ' ' || raw[i] === '\t';
  let morphemes = false;
  for (let i = 0; i < raw.length; i++) {
    // Only mb/ge/ps join morphemes with `-`/`=` (lc is a flat list whose headwords keep their own hyphens).
    if (i === 0 || raw[i - 1] === '\n') morphemes = /^\\(mb|ge|ps)\b/.test(raw.slice(i, i + 4));
    if (!space(i)) {
      text += raw[i];
      at.push(i);
      continue;
    }
    let end = i + 1;
    while (space(end)) end++;
    const next = raw[end] ?? '\n';
    const joins = /[-=]/.test((raw[i - 1] ?? '') + next);
    if (next !== '\n' && !(morphemes && joins)) {
      text += ' ';
      at.push(i);
    }
    i = end - 1;
  }
  return { text, at };
}

/** `change` moved as far left as the same result allows: repeated text leaves open where it was made. */
function leftmost(text: string, { from, to, insert }: TextChange): TextChange {
  if (from === to) {
    while (from > 0 && text[from - 1] === insert[insert.length - 1]) {
      insert = text[from - 1] + insert.slice(0, -1);
      from--;
      to--;
    }
  } else if (!insert) {
    while (from > 0 && text[from - 1] === text[to - 1]) {
      from--;
      to--;
    }
  }
  return { from, to, insert };
}

/** Where a stretch is after one change: moved whole, grown or shrunk by a change inside it, or else unknown. */
function afterChange({ from, to }: GlossStretch, change: TextChange): GlossStretch | null {
  const { insert } = change;
  const delta = insert.length - (change.to - change.from);
  const shifted = { from: from + delta, to: to + delta };
  // Typed against an end of the stretch with a space in it: another word, not part of this one.
  if (change.from === change.to && /\s/.test(insert)) {
    if (change.from === from) return shifted;
    if (change.from === to) return { from, to };
  }
  if (from < to && change.from >= from && change.to <= to) return delta > from - to ? { from, to: to + delta } : null;
  if (change.to <= from) return shifted;
  return change.from >= to ? { from, to } : null;
}

/** Whether a word or morpheme starts or ends at `i`. */
const boundary = (text: string, i: number): boolean =>
  i <= 0 || i >= text.length || /[\s=-]/.test(text[i - 1] + text[i]);

const wordCount = (text: string): number => text.match(/\S+/g)?.length ?? 0;

/** A stretch of `was` carried over the one change that makes `now` of it; null where that would be a guess. */
function carry(was: string, now: string, a: Unpadded, b: Unpadded, at: GlossStretch): GlossStretch | null {
  const before = (i: number) => upperBound(a.at, i - 1) + (a.at[0] < i ? 1 : 0);
  const old = { from: before(at.from), to: before(at.to) };
  const [change] = computeMinimalChanges(a.text, b.text);
  let next: GlossStretch | null = old;
  if (change) {
    next = afterChange(old, change);
    const other = afterChange(old, leftmost(a.text, change));
    if (!next || !other || next.from !== other.from || next.to !== other.to) return null;
  }
  // What was a whole word must still be one, not the start or end of what was written against it.
  if (boundary(a.text, old.from) && !boundary(b.text, next.from)) return null;
  if (boundary(a.text, old.to) && !boundary(b.text, next.to)) return null;
  const from = b.at[next.from] ?? now.length;
  const to = next.to > next.from ? b.at[next.to - 1] + 1 : from;
  // Only the joiner of the marked letters is left, which is a neighbour's too.
  const letters = /[^-=\s]/;
  if (letters.test(was.slice(at.from, at.to)) && !letters.test(now.slice(from, to))) return null;
  // More words than before: a word was replaced by several, up to the whole tier.
  return wordCount(now.slice(from, to)) > wordCount(was.slice(at.from, at.to)) ? null : { from, to };
}

/** The marks of one example as they stand once its body has become `raw`. */
export function carryGlossMarks(marks: GlossMark[], raw: string): GlossMark[] {
  // The findings of an example mostly share both bodies, which are then read once.
  const read = new Map<string, Unpadded>();
  const reading = (text: string) => read.get(text) ?? read.set(text, unpadded(text)).get(text)!;
  let body: GlossBody | undefined;
  return marks.map((mark) => {
    if (raw === mark.raw) return mark;
    const { origin } = mark;
    // An undo back to the body the finding was made for puts it back.
    if (raw === origin.raw) return { origin, raw, at: { from: origin.from, to: origin.to } };
    const at = mark.at && carry(mark.raw, raw, reading(mark.raw), reading(raw), mark.at);
    return { origin, raw, at: at && markedSpans((body ??= glossBody(raw)), at).length > 0 ? at : null };
  });
}
