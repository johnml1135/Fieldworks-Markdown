// Finds attribute blocks and link destinations in the source text, so check() can give columns.
// markdown-it inline tokens carry no offsets: tokens are matched to source text by order. The k-th span
// in a paragraph is the k-th `[...]{...}` in it (bracket nesting and code spans are respected), the k-th
// link is the k-th `[...](...)`. Documented in the spec ("Check mode", Columns). No markdown-it import here.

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

// Pandoc reads `]{...}` and `){...}` as attributes only when the body is well formed: tokens of
// `#id`, `.class` or `key=value` (value non-empty, bare or quoted).
const ATTR_TOKEN = /^(?:#[^\s}]+|\.[^\s}]+|[^\s=}"']+=(?:"[^"]*"|[^\s"'=}]+))$/;
export function validAttrBody(body: string): boolean {
  const parts = body.match(/(?:[^\s"]|"[^"]*")+/g);
  return !!parts && parts.every((p) => ATTR_TOKEN.test(p));
}

// `{`, then anything but `}` or a line break, quoted values apart.
const BRACES = /\{((?:"[^"\n]*"|[^}"\n])*)\}/y;

/** The attribute block opening at text[open] === '{', or undefined when it is not a well-formed one. */
export function blockAt(text: string, open: number): Block | undefined {
  BRACES.lastIndex = open;
  const m = BRACES.exec(text);
  if (!m || !validAttrBody(m[1])) return undefined;
  const toks: AttrTok[] = [];
  const re = /(?:[^\s"]|"[^"]*")+/g;
  let p: RegExpExecArray | null;
  while ((p = re.exec(m[1]))) {
    const start = open + 1 + p.index;
    const t = p[0];
    if (t[0] === '#') toks.push({ kind: 'id', start, end: start + t.length, name: t.slice(1) });
    else if (t[0] === '.') toks.push({ kind: 'class', start, end: start + t.length, name: t.slice(1) });
    else {
      const eq = t.indexOf('=');
      const quoted = t[eq + 1] === '"';
      const vStart = start + eq + 1 + (quoted ? 1 : 0);
      const vEnd = start + t.length - (quoted ? 1 : 0);
      toks.push({ kind: 'kv', start, end: start + t.length, name: t.slice(0, eq), value: text.slice(vStart, vEnd), vStart, vEnd });
    }
  }
  return { open, close: open + m[0].length, toks };
}

export type AttrPair = [string, string];

export const attrPairs = (block: Block): AttrPair[] =>
  block.toks.map((t) => (t.kind === 'kv' ? [t.name, t.value!] : [t.kind, t.name]));

/** The blocks at text[at] with nothing between them, `{#a}{lang=fr}`: their attributes and where they end. */
export function attrBlocks(text: string, at: number): { pairs: AttrPair[]; end: number } | undefined {
  const pairs: AttrPair[] = [];
  let end = at;
  for (let block = blockAt(text, end); block; block = blockAt(text, end)) {
    pairs.push(...attrPairs(block));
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

/** Index of the `)` that closes the `(` at text[open], or -1. */
function closeParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Start and end of the destination inside the parentheses (open at `(`, close at `)`). */
function destOf(text: string, open: number, close: number): [number, number] {
  let s = open + 1;
  while (s < close && /\s/.test(text[s])) s++;
  if (text[s] === '<') {
    const e = text.indexOf('>', s);
    if (e > 0 && e < close) return [s + 1, e];
  }
  let e = s;
  let depth = 0;
  while (e < close) {
    const c = text[e];
    if (c === '\\') e += 2;
    else if (/\s/.test(c)) break;
    else {
      if (c === '(') depth++;
      else if (c === ')') depth--;
      e++;
    }
  }
  return [s, Math.min(e, close)];
}

// Nothing but container markers before this on the first line: braces here are dropped, and mark nothing.
const LINE_START = /^[ \t]*(?:(?:>|#{1,6}|[-+*]|\d{1,9}[.)])[ \t]*)*$/;

/**
 * Spans (`[..]{..}`) and inline links (`[..](..)`, with an optional block) of a text, each in order of its `[`, and
 * the blocks that follow none of these (`loose`), in order.
 */
export function scanInline(text: string): { spans: SpanEntry[]; links: LinkEntry[]; images: LinkEntry[]; loose: Block[] } {
  const spans: SpanEntry[] = [];
  const links: LinkEntry[] = [];
  const images: LinkEntry[] = [];
  const loose: Block[] = [];
  const taken = new Set<number>(); // where the blocks of spans, links, pictures and code spans open
  const take = (block: Block | undefined) => {
    for (let b = block; b; b = blockAt(text, b.close)) taken.add(b.open);
    return block;
  };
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
      if (!o) continue;
      if (o.image) {
        if (text[i + 1] === '(') {
          const close = closeParen(text, i + 1);
          if (close > 0) {
            const [destStart, destEnd] = destOf(text, i + 1, close);
            images.push({ open: o.at, destStart, destEnd, block: take(blockAt(text, close + 1)) });
          }
        }
        continue;
      }
      if (text[i + 1] === '{') {
        const block = take(blockAt(text, i + 1));
        if (block) spans.push({ open: o.at, block });
      } else if (text[i + 1] === '(') {
        const close = closeParen(text, i + 1);
        if (close > 0) {
          const [destStart, destEnd] = destOf(text, i + 1, close);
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
