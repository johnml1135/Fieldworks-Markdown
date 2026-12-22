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
