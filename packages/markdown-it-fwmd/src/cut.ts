// The README's "Where you may cut" as a function, for a caller that holds a file as lines.
import { lineBlocks } from './locate.js';

/**
 * `'yes'`: a piece may start at the line. `'no'`: it may not, or this function cannot tell (always safe).
 * `'need-earlier-lines'`: lineAt() gave `undefined` for a line before it that decides the answer.
 */
export type CutAnswer = 'yes' | 'no' | 'need-earlier-lines';

/** A line of the file without its line end, counted from 1; `undefined` when the caller does not have it. */
export type LineAt = (line: number) => string | undefined;

// A longer way back is answered 'no', so that no call reads through a large file.
const LOOK_BACK = 1000;

const BLANK = /^[ \t]*$/;
const INDENTED = /^[ \t]/;
const LIST_ITEM = /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
// what may stand before a `{...}` that still counts: indentation, `>`, list markers and a definition's label
const MARKER = /^(?:[ \t>]+|(?:[-+*]|\d{1,9}[.)])[ \t]+|\[(?:\\.|[^\\\][])*\]:[ \t]*)/;
// renders nothing, and a `{...}` line above reaches past it: a `>` alone, the closing line of a div
const PASSED = /^[ \t>]*(?::{3,}[ \t]*)?$/;

function isAttrLine(line: string): boolean {
  let rest = line;
  for (let m = MARKER.exec(rest); m; m = MARKER.exec(rest)) rest = rest.slice(m[0].length);
  return !!lineBlocks(rest.trimEnd());
}

/**
 * Whether a piece for readBlock(), advanceDivs() and readDefinitions() may start at `line`.
 *
 * The line must be outside any fenced code block, HTML block and front matter: this function does not look for
 * them. advanceDivs() returns the fence that is open; the caller knows the others from its own reading.
 */
export function canCutBefore(line: number, lineAt: LineAt): CutAnswer {
  const read = (n: number) => {
    const text = lineAt(n);
    if (text === undefined) return undefined;
    return (n === 1 ? text.replace(/^\uFEFF/, '') : text).replace(/\r$/, '');
  };
  const here = read(line);
  if (here === undefined) return 'no';
  if (line <= 1) return 'yes';
  if (BLANK.test(here) || INDENTED.test(here)) return 'no';
  const before = read(line - 1);
  if (before === undefined) return 'need-earlier-lines';
  if (!BLANK.test(before)) return 'no';

  // Two things above may still reach this line: a list that it goes on, and a `{...}` line that waits for a block.
  let list = LIST_ITEM.test(here);
  let attrs = true;
  // the run of lines between blank ones that is being read, from its last line up
  let last = true; // no line of it has been read but those a `{...}` line reaches past
  let unsure = false; // it may hold a definition, or go on one or a list item, which a `{...}` line reaches past
  let held = false; // it has a `{...}` line
  for (let n = line - 2; n >= 1; n--) {
    if (line - n > LOOK_BACK) return 'no';
    const text = read(n);
    if (text === undefined) return 'need-earlier-lines';
    if (BLANK.test(text)) continue;
    const previous = n === 1 ? '' : read(n - 1);
    if (previous === undefined) return 'need-earlier-lines';
    const first = BLANK.test(previous); // of its run
    if (list) {
      if (LIST_ITEM.test(text)) return 'no';
      // a line at the margin after a blank one, and not an item, ends every list above
      if (first && !INDENTED.test(text)) list = false;
    }
    if (attrs) {
      const marks = isAttrLine(text);
      if (last && !PASSED.test(text)) {
        if (marks) return 'no';
        last = false;
      }
      held = held || marks;
      unsure = unsure || text.includes(']:');
      if (first) {
        // a run that renders something of its own ends the wait of any `{...}` line above it
        if (!last && !unsure && !INDENTED.test(text)) attrs = false;
        else if (!last && held) return 'no';
        last = true;
        unsure = held = false;
      }
    }
    if (!list && !attrs) return 'yes';
  }
  return 'yes';
}

// ---- fast-skip predicate for findCuts() ----------------------------------------------------

// Characters whose insertion or deletion anywhere on a line could affect a CommonMark, GFM table, or FWMD block rule
// (ASCII controls including line breaks/NUL/tab, non-space whitespace, escapes, and block-syntax punctuation).
const UNSAFE_EDIT = /[\x00-\x1f\x7f]|[^\S ]|[\\<>{}[\]()"`'~:=+\-*_#|?!/^]/;

// Characters that may not begin a line's content (after leading indent, `>`, and list markers) for a safe skip.
const UNSAFE_START = /[\s>`~#\-+*_=:{}[\]<|\\"'().!?]/;

// Sequences on the edited line (checked on both old and new text) that disqualify a skip: `|` (table cell counts),
// HTML block closers (`</`, `-->`, `?>`, `]]>`), and `]:` (link reference definition closure). Checking both catches
// edits that delete an intervening character to assemble them. (Type-4 closer `>` is already forbidden by UNSAFE_EDIT.)
const UNSAFE_LINE = /\||<\/|-->|\?>|\]\]>|]:/;

// CommonMark caps link reference labels at 999 code points (markdown-it aborts past `rawLabel.length > 1998`).
const MAX_REF_LABEL_SCAN = 2001;

const isSpaceOrTab = (c: number): boolean => c === 32 || c === 9;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isLineBreak = (c: number): boolean => c === 10 || c === 13;

// Offset of the first non-space/non-tab character in `[lineStart, lineEnd)`, matching `state.isEmpty` / `tShift`.
function firstNonSpaceOf(text: string, lineStart: number, lineEnd: number): number {
  let i = lineStart;
  while (i < lineEnd && isSpaceOrTab(text.charCodeAt(i))) i++;
  return i;
}

// Offset of a line's content after leading spaces, tabs, `>` blockquote markers, and list markers (`- `, `+ `, `* `,
// `1. `, `1) `). Returns `lineEnd` for a blank or marker-only line.
function contentStartOf(text: string, lineStart: number, lineEnd: number): number {
  let i = lineStart;
  for (;;) {
    while (i < lineEnd && isSpaceOrTab(text.charCodeAt(i))) i++;
    if (i >= lineEnd) return lineEnd;
    const c = text.charCodeAt(i);
    if (c === 62 /* > */) {
      i++;
      continue;
    }
    if (c === 45 /* - */ || c === 43 /* + */ || c === 42 /* * */) {
      if (i + 1 < lineEnd && isSpaceOrTab(text.charCodeAt(i + 1))) {
        i += 2;
        continue;
      }
      break;
    }
    if (isDigit(c)) {
      let j = i;
      while (j < lineEnd && j - i < 9 && isDigit(text.charCodeAt(j))) j++;
      if (
        j < lineEnd &&
        (text.charCodeAt(j) === 46 /* . */ || text.charCodeAt(j) === 41 /* ) */) &&
        j + 1 < lineEnd &&
        isSpaceOrTab(text.charCodeAt(j + 1))
      ) {
        i = j + 2;
        continue;
      }
      break;
    }
    break;
  }
  return i;
}

function lineBefore(text: string, lineStart: number, bodyFrom: number): [number, number] | undefined {
  if (lineStart <= bodyFrom) return undefined;
  let end = lineStart - 1;
  if (text.charCodeAt(end) === 10 /* \n */ && end > bodyFrom && text.charCodeAt(end - 1) === 13 /* \r */) end--;
  let start = end;
  while (start > bodyFrom && !isLineBreak(text.charCodeAt(start - 1))) start--;
  return [start, end];
}

/**
 * Whether replacing `prevText` with `nextText` (at the same `offset` and `bodyStart`) cannot change any CommonMark,
 * GFM table, FWMD block rule, or `DELIMITER_ROW` decision affecting `findCuts()`. When this returns `true` and
 * `findCuts(prevText, at)` returned `[]`, `findCuts(nextText, at)` is guaranteed to return `[]`.
 *
 * If the offset of the run itself changed from the previous call, do not call this function (pass through to `findCuts`).
 */
export function canSkipFindCuts(
  prevText: string,
  nextText: string,
  at?: { offset?: number; bodyStart?: number },
): boolean {
  const offset = at?.offset ?? 0;
  const bodyStart = at?.bodyStart ?? 0;
  if (offset < bodyStart) return false;
  if (prevText === nextText) return true;

  // Match headLength(): markdown-it strips one leading BOM at offset 0 before parsing line 0.
  const bodyFrom = offset === 0 && prevText.charCodeAt(0) === 0xfeff ? 1 : 0;

  const max = Math.min(prevText.length, nextText.length);
  let p = 0;
  while (p < max && prevText.charCodeAt(p) === nextText.charCodeAt(p)) p++;
  if (offset === 0 && p === 0) return false;
  let q = 0;
  while (q < max - p && prevText.charCodeAt(prevText.length - 1 - q) === nextText.charCodeAt(nextText.length - 1 - q)) {
    q++;
  }

  const oldTo = prevText.length - q;
  const newTo = nextText.length - q;
  if (UNSAFE_EDIT.test(prevText.slice(p, oldTo)) || UNSAFE_EDIT.test(nextText.slice(p, newTo))) return false;

  // With no line breaks in either changed slice, all edits lie on one line and all other lines are identical.
  let lineStart = p;
  while (lineStart > bodyFrom && !isLineBreak(prevText.charCodeAt(lineStart - 1))) lineStart--;
  let oldLineEnd = oldTo;
  while (oldLineEnd < prevText.length && !isLineBreak(prevText.charCodeAt(oldLineEnd))) oldLineEnd++;

  // Do not edit directly after a backslash escape.
  if (p > lineStart && prevText.charCodeAt(p - 1) === 92 /* \ */) return false;

  // Leading indent, container markers, and first content character must stay untouched and rule out block openers.
  const cs = contentStartOf(prevText, lineStart, oldLineEnd);
  if (cs >= oldLineEnd || p <= cs) return false;
  const lead = prevText.charAt(cs);
  if (UNSAFE_START.test(lead)) return false;
  if (isDigit(lead.charCodeAt(0))) {
    // Protect leading digits and the character immediately after them from becoming an ordered list marker.
    let k = cs;
    while (k < oldLineEnd && isDigit(prevText.charCodeAt(k))) k++;
    if (k >= oldLineEnd || p <= k) return false;
    const after = prevText.charCodeAt(k);
    if (after === 46 /* . */ || after === 41 /* ) */) return false;
  }

  // Check both old and new line content so edits cannot alter table `|` cell counts or assemble/break HTML closers
  // (`</`, `-->`, `?>`, `]]>`) or link reference closures (`]:`).
  const newLineEnd = oldLineEnd + (nextText.length - prevText.length);
  if (UNSAFE_LINE.test(prevText.slice(cs, oldLineEnd)) || UNSAFE_LINE.test(nextText.slice(cs, newLineEnd))) {
    return false;
  }

  // A closing quote or `)` before the edit could end a multi-line link reference title, letting trailing whitespace
  // become non-whitespace (or vice versa) and roll back the reference definition.
  for (let i = cs; i < p; i++) {
    const ch = prevText.charCodeAt(i);
    if (ch === 34 /* " */ || ch === 39 /* ' */ || ch === 41 /* ) */) return false;
  }

  // A preceding line with `]:` can make this line the destination of a link reference definition.
  let prev = lineBefore(prevText, lineStart, bodyFrom);
  if (prev !== undefined) {
    const close = prevText.indexOf(']:', prev[0]);
    if (close >= 0 && close < prev[1]) return false;
  }

  // An earlier line starting with `[` and no unescaped `]` within CommonMark's label limit may still be an open
  // multi-line link reference label whose length or non-blankness this line decides. Stop only on whitespace-only
  // lines (`state.isEmpty`), because 4+-space marker-only lines (`    - `, `    >`) are lazy continuations in
  // reference.mjs; count from `firstNonSpaceOf` (`tShift`) to match `rawLabel.length`.
  // Inside blockquotes, leading `> ` prefixes are not stripped and count toward MAX_REF_LABEL_SCAN; that is sound
  // for findCuts() because others >= 1 suppresses cuts, list/table tracking, and held updates inside blockquotes.
  // Strip `> ` prefixes if canSkipFindCuts() is ever reused for readDefinitions() or cuts inside blockquotes.
  let labelChars = 0;
  while (prev !== undefined && labelChars <= MAX_REF_LABEL_SCAN) {
    const [ps, pe] = prev;
    const fns = firstNonSpaceOf(prevText, ps, pe);
    if (fns >= pe) break;
    let pcs = contentStartOf(prevText, ps, pe);
    // Skip leading `[^fn]:` footnote markers so their `]` does not hide an unclosed `[` later on the same line.
    while (
      pcs + 1 < pe &&
      prevText.charCodeAt(pcs) === 91 /* [ */ &&
      prevText.charCodeAt(pcs + 1) === 94 /* ^ */
    ) {
      const noteClose = prevText.indexOf(']:', pcs + 2);
      if (noteClose < 0 || noteClose >= pe || prevText.indexOf(']', pcs + 2) !== noteClose) break;
      pcs = contentStartOf(prevText, noteClose + 2, pe);
    }
    if (pcs < pe && prevText.charCodeAt(pcs) === 91 /* [ */) {
      const rb = prevText.indexOf(']', pcs + 1);
      const esc = prevText.indexOf('\\]', pcs + 1);
      if (rb < 0 || rb >= pe || (esc >= 0 && esc < pe)) return false;
    }
    labelChars += pe - fns + 1;
    prev = lineBefore(prevText, ps, bodyFrom);
  }

  return true;
}
