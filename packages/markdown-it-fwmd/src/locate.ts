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

/** The attribute block opening at text[open] === '{', or undefined when it is not a well-formed one. */
export function blockAt(text: string, open: number): Block | undefined {
  if (text[open] !== '{') return undefined;
  const m = /^\{([^}\n]*)\}/.exec(text.slice(open));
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

/** Spans (`[..]{..}`) and inline links (`[..](..)`, with an optional block) of a text, each in order of its `[`. */
export function scanInline(text: string): { spans: SpanEntry[]; links: LinkEntry[]; images: LinkEntry[] } {
  const spans: SpanEntry[] = [];
  const links: LinkEntry[] = [];
  const images: LinkEntry[] = [];
  const stack: { at: number; image: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === '`') {
      let n = 1;
      while (text[i + n] === '`') n++;
      const close = new RegExp('(?<!`)`{' + n + '}(?!`)').exec(text.slice(i + n));
      i = close ? i + n + close.index + n - 1 : i + n - 1;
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
            images.push({ open: o.at, destStart, destEnd, block: blockAt(text, close + 1) });
          }
        }
        continue;
      }
      if (text[i + 1] === '{') {
        const block = blockAt(text, i + 1);
        if (block) spans.push({ open: o.at, block });
      } else if (text[i + 1] === '(') {
        const close = closeParen(text, i + 1);
        if (close > 0) {
          const [destStart, destEnd] = destOf(text, i + 1, close);
          links.push({ open: o.at, destStart, destEnd, block: blockAt(text, close + 1) });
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
  return { spans, links, images };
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
