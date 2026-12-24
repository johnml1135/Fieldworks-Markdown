// Finds attribute blocks and link destinations in the source text, so check() can give columns.
// markdown-it inline tokens carry no offsets: tokens are matched to source text by order. The k-th span
// in a paragraph is the k-th `[...]{...}` in it (bracket nesting and code spans are respected), the k-th
// link is the k-th `[...](...)`. Documented in the spec ("Check mode", Columns).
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
export interface SpanEntry { open: number; block: Block }
export interface LinkEntry { open: number; destStart: number; destEnd: number; block?: Block }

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

/** For each `(` of the text that a `)` closes, the index of that `)`. */
function parenPairs(text: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '(') open.push(i);
    else if (c === ')' && open.length) pairs.set(open.pop()!, i);
  }
  return pairs;
}

/**
 * A function giving the start and end of the destination inside the parentheses (open at `(`, close at `)`), to be
 * asked in the order of `open`: the whitespace that ended one destination ends a later one that starts before it.
 */
function destReader(text: string): (open: number, close: number) => [number, number] {
  const unbroken = /(?:\\[\s\S]|[^\\\s])*\\?/y; // up to whitespace that no backslash escapes
  let stop = -1;
  return (open, close) => {
    let s = open + 1;
    while (s < close && /\s/.test(text[s])) s++;
    if (text[s] === '<') {
      const e = text.indexOf('>', s);
      if (e > 0 && e < close) return [s + 1, e];
    }
    if (s > stop) {
      unbroken.lastIndex = s;
      unbroken.exec(text);
      stop = unbroken.lastIndex;
    }
    return [s, Math.min(stop, close)];
  };
}

// Nothing but container markers before this on the first line: braces here are dropped, and mark nothing.
// One character at a time: repeated groups that can split a run of `#` many ways take exponential time.
const LINE_START = /^(?:[ \t>#*+-]|\d{1,9}[.)])*$/;

/**
 * Spans (`[..]{..}`) and inline links (`[..](..)`, with an optional block) of a text, each in order of its `[`, and
 * the blocks that follow none of these (`loose`), in order.
 */
export function scanInline(text: string, isNote?: (raw: string) => boolean): { spans: SpanEntry[]; links: LinkEntry[]; images: LinkEntry[]; loose: Block[] } {
  const spans: SpanEntry[] = [];
  const links: LinkEntry[] = [];
  const images: LinkEntry[] = [];
  const loose: Block[] = [];
  const taken = new Set<number>(); // where the blocks of spans, links, pictures and code spans open
  const take = (block: Block | undefined) => {
    for (let b = block; b; b = blockAt(text, b.close)) taken.add(b.open);
    return block;
  };
  const parens = parenPairs(text);
  const destOf = destReader(text);
  const stack: { at: number; image: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === '`') {
      let n = 1;
      while (text[i + n] === '`') n++;
      const close = new RegExp('(?<!`)`{' + n + '}(?!`)').exec(text.slice(i + n));
      i = close ? i + n + close.index + n - 1 : i + n - 1;
      if (close) take(blockAt(text, i + 1));
    } else if (c === '{') {
      const block = taken.has(i) ? undefined : blockAt(text, i);
      if (!block) continue;
      if (!LINE_START.test(text.slice(0, i))) loose.push(block);
      take(block);
      i = block.close - 1;
    } else if (c === '[') {
      stack.push({ at: i, image: i > 0 && text[i - 1] === '!' });
    } else if (c === ']') {
      const o = stack.pop();
      if (!o || isNote?.(text.slice(o.at, i + 1))) continue;
      // before a block the `!` of a picture is text and the brackets are a span
      if (o.image && !(text[i + 1] === '{' && blockAt(text, i + 1))) {
        if (text[i + 1] === '(') {
          const close = parens.get(i + 1);
          if (close !== undefined) {
            const [destStart, destEnd] = destOf(i + 1, close);
            images.push({ open: o.at, destStart, destEnd, block: take(blockAt(text, close + 1)) });
          }
        }
        continue;
      }
      if (text[i + 1] === '{') {
        const block = take(blockAt(text, i + 1));
        if (block) spans.push({ open: o.at, block });
      } else if (text[i + 1] === '(') {
        const close = parens.get(i + 1);
        if (close !== undefined) {
          const [destStart, destEnd] = destOf(i + 1, close);
          links.push({ open: o.at, destStart, destEnd, block: take(blockAt(text, close + 1)) });
        }
      }
    } else if (c === '<') {
      const m = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>]+)>/.exec(text.slice(i));
      if (m) links.push({ open: i, destStart: i + 1, destEnd: i + m[0].length - 1 });
    }
  }
  spans.sort((a, b) => a.open - b.open);
  links.sort((a, b) => a.open - b.open);
  images.sort((a, b) => a.open - b.open);
  return { spans, links, images, loose };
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
