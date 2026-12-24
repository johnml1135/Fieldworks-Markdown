// Parses `{...}` attribute blocks and maps source offsets to file lines/columns for check().
// Span, link, and image positions come from trackPositions() (positions.ts); no order-based inline scanning.
import MarkdownIt from 'markdown-it';

export interface AttrTok {
  kind: 'id' | 'class' | 'kv';
  start: number; // index in the scanned text of the first character of the token
  end: number; // exclusive
  name: string; // the id, the class, or the key
  value?: string; // kv only, without quotes
  vStart?: number; // kv only: first character of the value (after an opening quote)
  vEnd?: number;
}
export interface Block { open: number; close: number; toks: AttrTok[] } // open at `{`, close just after `}`

// Pandoc reads `{...}` as attributes only when the body is well formed: `#id`, `.class` or `key=value` tokens with
// space between them. These are the names Pandoc 3.14 takes in commonmark_x: letters, marks and digits of any script
// in ids and classes, ASCII only in keys. Anything else stays text.
const NAME = '\\p{L}\\p{M}\\p{N}_';
// a quoted value may run onto the next line of its paragraph, not across a blank one
const VALUE = `"[^"\\n]*(?:\\n(?![ \\t]*\\n)[^"\\n]*)*"|[^\\s"'=<>\`}]+`;
const TOKEN = new RegExp(`(#[${NAME}.:-]+)|(\\.[${NAME}-]+)|([A-Za-z_:][A-Za-z0-9_.:-]*)=(${VALUE})`, 'uy');
const SPACE = /[^\S\n]*/y;

/**
 * The attribute block opening at text[open], or undefined when no `{` stands there or it is not a well-formed one. It
 * stops at the first character that does not fit, so trying every `{` of a long line stays linear.
 */
export function blockAt(text: string, open: number): Block | undefined {
  // attrBlocks() asks after every block, also past the end: a sticky pattern set there starts again at 0
  if (text[open] !== '{') return undefined;
  const toks: AttrTok[] = [];
  let i = open + 1;
  for (;;) {
    SPACE.lastIndex = i;
    SPACE.exec(text);
    const start = SPACE.lastIndex;
    if (text[start] === '}') return toks.length ? { open, close: start + 1, toks } : undefined;
    if (toks.length && start === i) return undefined;
    TOKEN.lastIndex = start;
    const m = TOKEN.exec(text);
    if (!m) return undefined;
    i = TOKEN.lastIndex;
    if (m[1]) toks.push({ kind: 'id', start, end: i, name: m[1].slice(1) });
    else if (m[2]) toks.push({ kind: 'class', start, end: i, name: m[2].slice(1) });
    else {
      const quoted = m[4][0] === '"';
      const vStart = start + m[3].length + 1 + (quoted ? 1 : 0);
      const vEnd = i - (quoted ? 1 : 0);
      toks.push({ kind: 'kv', start, end: i, name: m[3], value: text.slice(vStart, vEnd), vStart, vEnd });
    }
  }
}

export type AttrPair = [string, string];

const { unescapeAll } = new MarkdownIt().utils;
const REFERENCE = /&(?:#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g;

/** Whether text holds a character reference, such as `&amp;`; `&nope;` is none. */
export const hasReference = (text: string): boolean => (text.match(REFERENCE) || []).some((m) => unescapeAll(m) !== m);

/** A value as Pandoc reads it: references decoded, a tab or line break as a space. */
export const readValue = (value: string): string =>
  value.replace(/[\t\n]/g, ' ').replace(REFERENCE, (m) => unescapeAll(m));

export const attrPairs = (block: Block): AttrPair[] =>
  block.toks.map((t) => (t.kind === 'kv' ? [t.name, readValue(t.value!)] : [t.kind, t.name]));

/** The blocks at text[at] with nothing between them, `{#a}{lang=fr}`: their attributes and where they end. */
export function attrBlocks(text: string, at: number): { pairs: AttrPair[]; end: number } | undefined {
  const pairs: AttrPair[] = [];
  let end = at;
  for (let block = blockAt(text, end); block; block = blockAt(text, end)) {
    // not spread: a block may have more attributes than a call takes arguments
    for (const pair of attrPairs(block)) pairs.push(pair);
    end = block.close;
  }
  return end > at ? { pairs, end } : undefined;
}

/** The attributes of a line that holds only blocks; `text` starts at the first of them. */
export function lineBlocks(text: string): AttrPair[] | undefined {
  if (text.charCodeAt(0) !== 0x7b) return undefined;
  const found = attrBlocks(text, 0);
  return found && !text.slice(found.end).trim() ? found.pairs : undefined;
}

/** A run of source lines as one text, with a map from an index in it back to a file line and column. */
export class Region {
  readonly text: string;
  private readonly starts: number[] = [];
  constructor(private readonly lines: string[], readonly first: number, readonly end: number) {
    const parts: string[] = [];
    let n = 0;
    for (let i = first; i < end && i < lines.length; i++) {
      this.starts.push(n);
      parts.push(lines[i]);
      n += lines[i].length + 1;
    }
    this.text = parts.join('\n');
  }
  /** 1-based file line and 0-based UTF-16 column of an index of the text. */
  at(idx: number): { line: number; col: number } {
    let k = 0;
    for (let hi = this.starts.length - 1; k < hi; ) {
      const mid = (k + hi + 1) >> 1;
      if (this.starts[mid] > idx) hi = mid - 1;
      else k = mid;
    }
    return { line: this.first + k + 1, col: idx - this.starts[k] };
  }
}
