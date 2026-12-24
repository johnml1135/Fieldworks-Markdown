// Records, while markdown-it parses inline and block content, where in that content each token and text character
// came from. Nothing is matched up afterwards. It depends on markdown-it internals (StateInline, StateBlock, the
// delimiter rules and fragments_join), so test/runs.test.js and packages/editor/test/source-positions.test.mjs check
// positions against the source over repository and generated documents.
import type MarkdownIt from 'markdown-it';
// not MarkdownIt.Token: that namespace does not exist in the ESM types a consumer compiles against
type Token = ReturnType<MarkdownIt['parse']>[number];

/** A list item around a cut: its marker (`-`, `+`, `*`, `.` or `)`) and the columns of the marker and of its text. */
export interface OpenItem { marker: string; indent: number; content: number }

/** Source line text and its UTF-16 offset in the file (or block). */
export interface LineEntry { text: string; start: number }

/** Metadata attached to table cell `inline` tokens by `trackPositions()`. */
export interface TableCellMeta {
  /** 0-based line index of the table row in the parsed source. */
  row: number;
  /** Column offset in that line where the row starts, after container markers. */
  from: number;
  /** 0-based cell index within the row. */
  cell: number;
}

/** A `[start, end]` range in inline `token.content` (or `state.src`). */
export type SpanRange = [number, number];

export interface Tracked extends Token {
  at?: number; // the parser position when the token was pushed
  start?: number; // start of the token's full syntax (e.g. `[` of a link, `![` of an image, `` ` `` of code, `\` or spaces of a break)
  end?: number; // exclusive end of the token's full syntax in inline src
  labelEnd?: number; // index of the closing `]` of a link, image, or bracketed span
  dest?: SpanRange; // [destStart, destEnd] for inline links, images, and autolinks
  // Triples (contentStart, contentLength, textLength) covering the text the inline rules produced, in order.
  // contentStart is -1 when the position is not known.
  seg?: number[];
  lost?: boolean; // content was changed in a way that cannot be followed
}

interface State extends MarkdownIt.StateInline {
  held: string;
  segs?: number[];
  step: number; // where the rule now running started
  trimmedStart: number; // start offset of trailing spaces just truncated from pending (for breaks)
}

function append(segs: number[], start: number, length: number): void {
  const n = segs.length;
  // Only literal stretches merge: content length equals text length.
  if (n && start >= 0 && segs[n - 3] >= 0 && segs[n - 2] === segs[n - 1] && segs[n - 3] + segs[n - 2] === start) {
    segs[n - 2] += length;
    segs[n - 1] += length;
  } else segs.push(start, length, length);
}

/** Truncates `count` text units from the end of `segs`; returns the source start of the first removed unit, or -1. */
function truncate(segs: number[], count: number): number {
  let start = -1;
  while (count > 0 && segs.length) {
    const n = segs.length;
    if (segs[n - 1] <= count) {
      start = segs[n - 3];
      count -= segs[n - 1];
      segs.length = n - 3;
    } else {
      segs[n - 1] -= count;
      segs[n - 2] -= count;
      start = segs[n - 3] >= 0 ? segs[n - 3] + segs[n - 2] : -1;
      count = 0;
    }
  }
  return start;
}

/** Extracts `[start, end]` source offsets of a slice `content[from..to)` from a segment triple list. */
export function sliceSegments(seg: number[], from: number, to: number): number[] {
  const out: number[] = [];
  let at = 0;
  for (let i = 0; i < seg.length; i += 3) {
    const [start, size, length] = [seg[i], seg[i + 1], seg[i + 2]];
    const a = Math.max(from, at);
    const b = Math.min(to, at + length);
    if (a < b) {
      if (a === at && b === at + length) out.push(start, size, length);
      else if (size === length) out.push(start < 0 ? -1 : start + a - at, b - a, b - a);
      else out.push(-1, 0, b - a);
    }
    at += length;
  }
  return out;
}

type InlineRule = Parameters<MarkdownIt['inline']['ruler']['at']>[1];
type Ruler<T> = { __rules__: { name: string; fn: T }[] };

function wrapInlineRule(md: MarkdownIt, name: string, wrap: (read: InlineRule) => InlineRule): void {
  const rule = (md.inline.ruler as unknown as Ruler<InlineRule>).__rules__.find((r) => r.name === name);
  if (rule) rule.fn = wrap(rule.fn);
}

function inlineDest(state: MarkdownIt.StateInline, labelEnd: number, endPos: number): SpanRange | undefined {
  if (state.src.charCodeAt(labelEnd + 1) !== 0x28 || state.src.charCodeAt(endPos - 1) !== 0x29) return undefined;
  let p = labelEnd + 2;
  while (p < endPos) {
    const code = state.src.charCodeAt(p);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a) break;
    p++;
  }
  const res = state.md.helpers.parseLinkDestination(state.src, p, endPos);
  if (!res.ok) return undefined;
  if (state.src.charCodeAt(p) === 0x3c) return [p + 1, res.pos - 1];
  return [p, res.pos];
}

// Gives every text, break, raw HTML, and footnote-ref token its segments/bounds, before the delimiter rules empty or retype any of them.
function place(state: MarkdownIt.StateInline): void {
  let at = -1;
  let used = 0;
  for (const t of state.tokens as Tracked[]) {
    if (t.seg || t.at === undefined) continue;
    if (t.type === 'text_special') {
      t.seg = [t.at, t.markup.length, t.content.length];
    } else if (t.type === 'text') {
      // a delimiter run pushes several tokens from one position
      if (t.at !== at) { at = t.at; used = 0; }
      t.seg = [t.at + used, t.content.length, t.content.length];
      used += t.content.length;
    } else if (t.type === 'softbreak' || t.type === 'hardbreak') {
      t.seg = [state.src.charCodeAt(t.at) === 0x0a ? t.at : t.at + 1, 1, 1]; // `\` before the newline
    } else if (t.type === 'html_inline') {
      t.start = t.at;
      t.end = t.at + t.content.length;
    } else if (t.type === 'fwmd_note_ref') {
      const len = t.content ? t.content.length : ((t.meta as { raw?: string } | null)?.raw?.length ?? 0);
      t.start = t.at;
      t.end = t.at + len;
    }
  }
}

// fragments_join adds each text token's content to the next one; do the same to the segments first.
function join(state: MarkdownIt.StateInline): void {
  const tokens = state.tokens as Tracked[];
  // the delimiter rules leave the unused marker of a pair as an empty text token
  for (const t of tokens) if (t.type === 'text' && !t.content) t.seg = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i].type !== 'text' || tokens[i + 1].type !== 'text') continue;
    const into = tokens[i].seg || [];
    for (const v of tokens[i + 1].seg || []) into.push(v);
    tokens[i + 1].seg = into;
  }
}

// The columns of the list item that starts at the line being parsed, as rules_block/list.mjs counts them.
function itemColumns(state: InstanceType<MarkdownIt['block']['State']>): Omit<OpenItem, 'marker'> {
  const { line, src } = state;
  const start = state.bMarks[line] + state.tShift[line];
  let pos = start;
  while (src[pos] >= '0' && src[pos] <= '9') pos++;
  pos++; // the marker
  const indent = state.sCount[line];
  const after = indent + pos - start;
  let column = after;
  for (; pos < state.eMarks[line]; pos++) {
    if (src[pos] === '\t') column += 4 - ((column + state.bsCount[line]) % 4);
    else if (src[pos] === ' ') column++;
    else break;
  }
  const space = pos >= state.eMarks[line] || column - after > 4 ? 1 : column - after;
  return { indent, content: after + space };
}

// The block parser, noting for each list item its columns and for each table cell the column its row starts at:
// inside a list item or block quote that is known only while the block is being parsed.
const rowTracked = new WeakSet<MarkdownIt>();
export function trackBlockRows(md: MarkdownIt): void {
  if (rowTracked.has(md)) return;
  rowTracked.add(md);
  const Base = md.block.State;
  type Block = InstanceType<typeof Base>;
  class RowState extends Base {
    push(type: string, tag: string, nesting: MarkdownIt.Token.Nesting): Token {
      const self = this as unknown as Block & { row?: Token; cell: number };
      const t = super.push(type, tag, nesting);
      if (type === 'list_item_open') t.meta = itemColumns(self);
      else if (type === 'tr_open') {
        self.row = t;
        self.cell = 0;
      } else if (type === 'inline' && self.parentType === ('table' as typeof self.parentType) && self.row?.map) {
        const line = self.row.map[0];
        const lineStart = self.src.lastIndexOf('\n', self.eMarks[line] - 1) + 1;
        t.meta = { row: line, from: self.bMarks[line] + self.tShift[line] - lineStart, cell: self.cell++ } satisfies TableCellMeta;
      }
      return t;
    }
  }
  md.block.State = RowState as unknown as typeof Base;
}

const inlineTracked = new WeakSet<MarkdownIt>();

/** Makes `md`'s inline and block parsers record source positions on their tokens. Use it on a parser of its own. */
export function trackPositions(md: MarkdownIt): void {
  trackBlockRows(md);
  if (inlineTracked.has(md)) return;
  inlineTracked.add(md);

  const Base = md.inline.State as unknown as new (...args: unknown[]) => State;
  class PositionState extends Base {
    push(type: string, tag: string, nesting: MarkdownIt.Token.Nesting): Token {
      const trimmed = this.trimmedStart;
      const t = super.push(type, tag, nesting) as Tracked;
      t.at = this.pos;
      if (type === 'link_open' || type === 'span_open') t.labelEnd = this.posMax;
      if (type === 'hardbreak' || type === 'softbreak') {
        t.start = trimmed >= 0 ? trimmed : this.step;
      }
      return t;
    }
    pushPending(): Token {
      const segs = this.segs;
      this.segs = [];
      this.trimmedStart = -1;
      const t = super.pushPending() as Tracked;
      t.seg = segs;
      return t;
    }
  }
  Object.defineProperty(PositionState.prototype, 'pending', {
    get(this: State) { return this.held; },
    set(this: State, value: string) {
      const before = this.held === undefined ? 0 : this.held.length;
      this.held = value;
      const segs = this.segs || (this.segs = []);
      const added = value.length - before; // only lengths: comparing the strings here would be quadratic
      if (added > 0) {
        this.trimmedStart = -1;
        const s = this.step;
        append(segs, this.pos === s || this.pos === s + added ? s : -1, added);
      } else if (added < 0) {
        this.trimmedStart = truncate(segs, -added);
      }
    },
  });
  md.inline.State = PositionState as unknown as typeof md.inline.State;

  wrapInlineRule(md, 'backticks', (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    const t = state.tokens[state.tokens.length - 1] as Tracked | undefined;
    if (state.tokens.length > before && t && t.type === 'code_inline' && t.at !== undefined) {
      const innerStart = t.at + t.markup.length;
      const innerEnd = state.pos - t.markup.length;
      const inner = state.src.slice(innerStart, innerEnd);
      const padded = /^ (.+) $/.test(inner.replace(/\n/g, ' '));
      const cStart = innerStart + (padded ? 1 : 0);
      const cLen = innerEnd - (padded ? 1 : 0) - cStart;
      t.start = start;
      t.end = state.pos;
      t.seg = [cStart, cLen, t.content.length];
    }
    return true;
  });

  wrapInlineRule(md, 'autolink', (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    let idx = before;
    while (idx < state.tokens.length && state.tokens[idx].type !== 'link_open') idx++;
    const linkOpen = state.tokens[idx] as Tracked | undefined;
    if (linkOpen?.type === 'link_open' && linkOpen.info === 'auto' && linkOpen.at !== undefined) {
      linkOpen.start = linkOpen.at;
      linkOpen.end = state.pos;
      linkOpen.dest = [linkOpen.at + 1, state.pos - 1];
      const textTok = state.tokens[idx + 1] as Tracked | undefined;
      if (textTok?.type === 'text') {
        textTok.seg = [linkOpen.at + 1, state.pos - 1 - (linkOpen.at + 1), textTok.content.length];
      }
      const closeTok = state.tokens[idx + 2] as Tracked | undefined;
      if (closeTok?.type === 'link_close') closeTok.end = state.pos;
    }
    return true;
  });

  wrapInlineRule(md, 'link', (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    let idx = before;
    while (idx < state.tokens.length && state.tokens[idx].type !== 'link_open') idx++;
    const open = state.tokens[idx] as Tracked | undefined;
    if (open?.type === 'link_open') {
      open.start = start;
      open.end = state.pos;
      if (open.labelEnd !== undefined) open.dest = inlineDest(state, open.labelEnd, state.pos);
    }
    return true;
  });

  wrapInlineRule(md, 'image', (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    const img = state.tokens[state.tokens.length - 1] as Tracked | undefined;
    if (state.tokens.length > before && img?.type === 'image') {
      const labelEnd = start + 2 + img.content.length;
      img.start = start;
      img.end = state.pos;
      img.labelEnd = labelEnd;
      img.dest = inlineDest(state, labelEnd, state.pos);
    }
    return true;
  });

  wrapInlineRule(md, 'bracketed-spans', (read) => (state, silent) => {
    if (silent) return read(state, silent);
    const start = state.pos;
    const before = state.tokens.length;
    if (!read(state, silent)) return false;
    let idx = before;
    while (idx < state.tokens.length && state.tokens[idx].type !== 'span_open') idx++;
    const open = state.tokens[idx] as Tracked | undefined;
    if (open?.type === 'span_open') {
      open.start = start;
      open.end = state.pos;
    }
    return true;
  });

  for (const ruleName of ['newline', 'escape'] as const) {
    wrapInlineRule(md, ruleName, (read) => (state, silent) => {
      if (silent) return read(state, silent);
      const before = state.tokens.length;
      if (!read(state, silent)) return false;
      const t = state.tokens[state.tokens.length - 1] as Tracked | undefined;
      if (state.tokens.length > before && t && (t.type === 'softbreak' || t.type === 'hardbreak')) {
        t.end = state.pos;
      }
      return true;
    });
  }

  md.inline.ruler.before('text', 'runs_step', (state, silent) => {
    if (!silent) (state as State).step = state.pos;
    return false;
  });
  md.inline.ruler2.before('balance_pairs', 'runs_place', (state) => { place(state); return false; });
  md.inline.ruler2.before('fragments_join', 'runs_join', (state) => { join(state); return false; });
}

/** Marks the text tokens whose segments do not add up. Call it on the children of an inline token once parsed. */
export function checkSegments(children: Tracked[]): void {
  for (const t of children) {
    if (t.type !== 'text' && t.type !== 'text_special') continue;
    let total = 0;
    for (let k = 2; t.seg && k < t.seg.length; k += 3) total += t.seg[k];
    if (total !== t.content.length) t.lost = true; // segments that do not add up are not to be trusted
  }
}

// markdown-it replaces NUL, one unit for one unit.
export const same = (content: string, source: string): boolean =>
  content === source || (content === '\uFFFD' && source === '\0');

/**
 * Fills `where[from..]` with the file offsets of one content line. The line is the end of its source line (markdown-it
 * removes only indentation and container markers before it, and trims spaces after it).
 */
export function alignLine(where: Int32Array, from: number, content: string, line: LineEntry | undefined): void {
  if (!line) return;
  const shift = line.text.trimEnd().length - content.trimEnd().length;
  for (let i = 0; i < content.length; i++) {
    const at = shift + i;
    if (at >= 0 && at < line.text.length && same(content[i], line.text[at])) where[from + i] = line.start + at;
  }
}

/** The file offset of each character of a paragraph or heading: `first` is the line its content starts on. */
export function placeLines(content: string, lines: readonly LineEntry[], first: number, atx: boolean): Int32Array {
  const where = new Int32Array(content.length).fill(-1);
  if (atx) {
    const line = lines[first];
    // no container marker holds a `#`, but a footnote's label may
    const m = line && /^(?:[^#[]*\[\^(?:\\.|[^\]\\])*\]:)?[^#]*#+\s*/.exec(line.text);
    if (m) {
      for (let i = 0; i < content.length; i++) {
        if (same(content[i], line.text[m[0].length + i])) where[i] = line.start + m[0].length + i;
      }
    }
    return where;
  }
  let from = 0;
  content.split('\n').forEach((part, i) => {
    alignLine(where, from, part, lines[first + i]);
    from += part.length;
    const next = lines[first + i + 1];
    if (from < content.length && next) where[from] = lines[first + i].start + lines[first + i].text.length;
    from++;
  });
  return where;
}

/**
 * The cells of a table row, as markdown-it's table rule splits and trims them (rules_block/table.mjs), with the
 * column of each character. `from` is where the row starts, after the container markers.
 */
export function cellsOf(text: string, from: number): { text: string; at: number[] }[] {
  const row = text.slice(from);
  const lead = from + row.length - row.trimStart().length;
  const line = row.trim();
  const cells: { text: string; at: number[] }[] = [];
  let cell = { text: '', at: [] as number[] };
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|') {
      if (line[i - 1] !== '\\') {
        cells.push(cell);
        cell = { text: '', at: [] };
        continue;
      }
      cell.text = cell.text.slice(0, -1); // `\|`: the backslash is markup
      cell.at.pop();
    }
    cell.text += line[i];
    cell.at.push(lead + i);
  }
  cells.push(cell);
  if (cells.length && cells[0].text === '') cells.shift();
  if (cells.length && cells[cells.length - 1].text === '') cells.pop();
  return cells.map((c) => {
    const start = c.text.length - c.text.trimStart().length;
    const t = c.text.trim();
    return { text: t, at: c.at.slice(start, start + t.length) };
  });
}
