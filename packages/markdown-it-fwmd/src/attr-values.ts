// fwmd.attr.bad-value (spec R-L0-1 and "Refused values"), as filters/fwmd.lua finds it: in the attributes that were
// read from quoted values, and in the text where a block was left as text.
import type MarkdownIt from 'markdown-it';
import type { LineMarks } from './attrs.js';
import { AttrTok, Region, blockAt, hasReference, readValue } from './locate.js';

type Token = ReturnType<MarkdownIt['parse']>[number];

export interface BadValue { line: number; why: string; column?: number; endColumn?: number }

// what may also be written bare: a value that reads as this is not compared with what is written
const BARE = /^[A-Za-z0-9\-_.:#/]+$/;

// Why a quoted value is refused as written.
function refused(value: string): string | undefined {
  if (BARE.test(readValue(value))) return undefined;
  if (value === '') return 'a quoted value is not empty';
  if (/[\x00-\x1f\x7f-\x9f]/.test(value)) return 'a quoted value is on one line, with no tab or control character';
  if (value.includes('\\')) return 'a quoted value has no escapes and no backslash';
  if (value.includes('"')) return 'a quoted value holds no "';
  return hasReference(value) ? 'a quoted value holds no character reference, escape or line break' : undefined;
}

// A `{...}` left as text at w[0]: the refused value in it (from, to), when the block is otherwise well formed, and
// where the block ends.
function literalBlock(w: string): { from: number; to: number; why: string; close: number } | undefined {
  let i = 1;
  let found: { from: number; to: number; why: string } | undefined;
  const at = (pattern: RegExp, from: number): number => {
    pattern.lastIndex = from;
    return pattern.test(w) ? pattern.lastIndex : -1;
  };
  for (;;) {
    i = at(/\s*/y, i);
    if (w[i] === '}') return found && { ...found, close: i + 1 };
    let e = at(/[#.][^\s{}"'=]+/y, i);
    if (e < 0) {
      const v = at(/[^\s={}"'#.]+=/y, i);
      if (v < 0) return undefined;
      if (w[v] === "'") {
        e = at(/'[^'}\n]*'/y, v);
        found = { from: v, to: e, why: 'single quotes do not quote a value' };
      } else if (w[v] === '"') {
        e = at(/"[^"\n]*"/y, v);
        if (e < 0 || at(/[\s}]/y, e) < 0) {
          const q = /"[^}\n]*"(?=\s*\})/y; // `"a"b"` holds a quote; `"a"k="b"` is only malformed
          e = at(q, v);
          const inner = w.slice(v + 1, e - 1);
          if (e < 0 || !inner.includes('"') || /"[^\s"=]*=/.test(inner)) return undefined;
          found = { from: v, to: e, why: 'a quoted value holds no "' };
        }
      } else e = at(/[^\s{}"'=<>`]+/y, v);
    }
    if (e < 0 || at(/[\s}]/y, e) < 0) return undefined;
    i = e;
  }
}

// A text with its escapes and references read, and where each of its characters is written.
function decoded(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  const each = /\\[!-/:-@[-`{-~]|&#?\w+;|[^]/g;
  for (let m = each.exec(text); m; m = each.exec(text)) {
    const read = m[0][0] === '\\' && m[0].length > 1 ? m[0][1] : readValue(m[0]);
    for (let i = 0; i < read.length; i++) at.push(m.index + (read === m[0] ? i : 0));
    out += read;
  }
  at.push(text.length);
  return { text: out, at };
}

// The code spans of a text, as [start, end): what they hold is no block.
function codeSpans(text: string): [number, number][] {
  const out: [number, number][] = [];
  const runs = /\\.|`+/gs;
  for (let m = runs.exec(text); m; m = runs.exec(text)) {
    if (m[0][0] !== '`') continue;
    const close = new RegExp('(?<!`)`{' + m[0].length + '}(?!`)', 'g');
    close.lastIndex = runs.lastIndex;
    const end = close.exec(text);
    if (!end) continue;
    out.push([m.index, end.index + m[0].length]);
    runs.lastIndex = end.index + m[0].length;
  }
  return out;
}

const isGloss = (t: Token): boolean => (t.attrGet('class') || '').split(/\s+/).includes('gloss');

export function badValues(tokens: Token[], offset: number, srcLines: string[]): BadValue[] {
  const found = new Map<string, BadValue>();
  const report = (line: number, why: string, col?: number, end?: number) => {
    const d: BadValue = col === undefined ? { line, why } : { line, why, column: col + 1, endColumn: end! + 1 };
    found.set(`${line}:${col}:${why}`, d);
  };

  // The values of the blocks of `text` from `open`. `place` turns an index of it into a line and column.
  type Place = (at: number) => { line: number; col: number } | undefined;
  let table = false; // there a `|` in a value is written `\|`
  const values = (text: string, open: number, line: number, gloss: boolean, place: Place) => {
    for (let b = blockAt(text, open); b; b = blockAt(text, b.close)) {
      for (const t of b.toks as AttrTok[]) {
        if (t.kind !== 'kv') continue;
        const quoted = t.vStart !== undefined && text[t.vStart - 1] === '"';
        let why = quoted ? refused(table ? t.value!.replace(/\\\|/g, '|') : t.value!) : undefined;
        if (gloss && t.value!.includes('`')) why = 'a value on a gloss fence holds no backtick';
        if (!why) continue;
        const from = quoted && !t.value!.includes('\n') ? place(t.vStart! - 1) : undefined;
        if (from) report(from.line, why, from.col, from.col + t.vEnd! - t.vStart! + 2);
        else report(line, why);
      }
    }
  };
  const lineValues = (n: number, from: number, gloss = false) => {
    const text = srcLines[n - 1];
    if (text !== undefined && from >= 0) values(text, from, n, gloss, (at) => ({ line: n, col: at }));
  };

  // the blocks in text are found in the lines of their block, each once
  interface Lines {
    region: Region; code: [number, number][]; used: Set<number>; read?: { text: string; at: number[] };
    // where the search for a text goes on, as written and as read
    from: Map<string, number>; readFrom: Map<string, number>;
  }
  const regions = new Map<string, Lines>();
  const linesOf = (first: number, end: number, copy: unknown): Lines => {
    const key = `${first}:${end}:${copy}`;
    let l = regions.get(key);
    if (!l) {
      const region = new Region(srcLines, first, end);
      regions.set(key, (l = { region, code: codeSpans(region.text), used: new Set(), from: new Map(), readFrom: new Map() }));
    }
    return l;
  };
  // whether `at` is in a code span; they are in order and apart
  const inCode = (code: [number, number][], at: number): boolean => {
    let low = 0;
    for (let high = code.length; low < high; ) {
      const mid = (low + high) >> 1;
      if (code[mid][1] <= at) low = mid + 1;
      else high = mid;
    }
    return low < code.length && code[low][0] <= at;
  };
  // where `raw` is next written outside code, as [at, end); a table cell's `|` is written `\|`. A place that is used
  // or in code stays so: the next search for the same text goes on after the last one.
  const next = (l: Lines, raw: string): { at: number; end: number } | undefined => {
    const find = (text: string, part: string, from: Map<string, number>, placeOf: (i: number) => number): number => {
      let i = text.indexOf(part, from.get(part));
      while (i >= 0 && (l.used.has(placeOf(i)) || inCode(l.code, placeOf(i)))) i = text.indexOf(part, i + 1);
      from.set(part, i < 0 ? text.length : i + 1);
      if (i >= 0) l.used.add(placeOf(i));
      return i;
    };
    for (const written of raw.includes('|') ? [raw, raw.replace(/\|/g, '\\|')] : [raw]) {
      const at = find(l.region.text, written, l.from, (i) => i);
      if (at >= 0) return { at, end: at + written.length };
    }
    // text that was read has its escapes and references decoded
    const d = (l.read ||= decoded(l.region.text));
    const i = find(d.text, raw, l.readFrom, (j) => d.at[j]);
    return i < 0 ? undefined : { at: d.at[i], end: d.at[i + raw.length] };
  };
  const inText = (l: Lines, raw: string, line: number, gloss: boolean) => {
    const where = next(l, raw);
    const written = where ? l.region.text.slice(where.at, where.end) : raw;
    values(written, 0, where ? l.region.at(where.at).line : line, gloss,
      (at) => (where ? l.region.at(where.at + at) : undefined));
  };

  const literal = (children: Token[], l: Lines, line: number) => {
    // "\x01" stands for the end of an element (a span, link, picture, code span or emphasis), "\x02" for anything
    // else that is not text
    let s = '';
    let link = 0;
    for (const c of children) {
      if (c.type === 'link_close') link--;
      else if (link) continue;
      else if (c.type === 'link_open') { link++; s += '\x01'; }
      else if (c.type === 'text' || c.type === 'text_special') s += c.content;
      else if (c.type === 'softbreak' || c.type === 'hardbreak') s += '\n';
      else if (c.type === 'code_inline' || c.type === 'image') s += '\x01';
      else s += c.nesting === -1 ? '\x01' : '\x02';
    }
    if (!/['"]/.test(s)) return;
    const last = s.trimEnd().length;
    for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
      const before = s.slice(Math.max(0, i - 1), i);
      const starts = i === 0 || before === ']' || before === '\x01';
      if (!starts && !/[\s.,:;!?%)]/.test(before)) continue;
      const w = s.slice(i, i + 501); // a window keeps the walk linear; a longer block is not looked at
      if (!/^\{[^{}]*?['"]/.test(w)) continue;
      const bad = literalBlock(w);
      if (!bad || !(starts || i + bad.close === last)) continue;
      const where = next(l, w.slice(0, bad.close));
      if (!where) report(line, bad.why);
      else if (l.region.text[where.at - 1] !== '\\') {
        // the value's quotes, as written
        const written = decoded(l.region.text.slice(where.at, where.end));
        const a = l.region.at(where.at + written.at[bad.from]);
        const b = l.region.at(where.at + written.at[bad.to - 1]);
        if (a.line === b.line) report(a.line, bad.why, a.col, b.col + 1);
        else report(a.line, bad.why);
      }
    }
  };

  let block: [number, number] = [offset, offset + 1]; // table cells have no map of their own: use the row's
  for (const t of tokens) {
    if (t.type === 'table_open') table = true;
    else if (t.type === 'table_close') table = false;
    if (t.map && t.type !== 'inline') block = [offset + t.map[0], offset + t.map[1]];
    const line = (t.map ? offset + t.map[0] : block[0]) + 1;
    const meta = t.meta as (Partial<LineMarks> & { fwmdRaw?: string[]; lost?: boolean }) | null;
    // a line that stays a token, as above the paragraph of a tight list item, is read too
    const own: [number, number][] = t.type === 'fwmd_attr_line' && t.map && !meta?.lost ? [t.map] : [];
    for (const [from, to] of [...own, ...(meta?.fwmdLines || [])]) {
      for (let n = offset + from + 1; n <= offset + to; n++) lineValues(n, (srcLines[n - 1] || '').indexOf('{'));
    }
    const gloss = isGloss(t);
    if (t.type === 'div_open') lineValues(line, /:{3,}\s*(?=\{)/.exec(srcLines[line - 1] || '') ? srcLines[line - 1].indexOf('{') : -1);
    else if (t.type === 'fence' && t.attrs) lineValues(line, (srcLines[line - 1] || '').indexOf('{'), gloss);
    for (const raw of t.type === 'heading_open' ? meta?.fwmdRaw || [] : []) {
      const at = (srcLines[line - 1] || '').lastIndexOf(raw);
      values(raw, 0, line, false, (i) => (at < 0 ? undefined : { line, col: at + i }));
    }
    if (t.type !== 'inline' || !t.children) continue;
    const l = linesOf(line - 1, t.map ? offset + t.map[1] : block[1], (t.meta as { copy?: number } | null)?.copy);
    for (const c of t.children) {
      for (const raw of (c.meta as { fwmdRaw?: string[] } | null)?.fwmdRaw || []) {
        // only a quoted value, or a backtick on a gloss fence, is reported: other blocks need not be found
        if (/["`]/.test(raw)) inText(l, raw, line, isGloss(c));
      }
    }
    literal(t.children, l, line);
  }
  return [...found.values()].sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
}
