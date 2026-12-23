// markdown-it-fwmd/runs: the text of an FWMD or plain Markdown document as runs, each with its language, its kind
// and exact source positions. The parsing is the plugin's own: markdown-it, fwmdSyntax and parseGloss. This file
// has no DOM, Node or editor dependency.
import MarkdownIt from 'markdown-it';
import { Ctx, DivMeta, fwmdSyntax, readMeta, resolvable, resolveToken, tierTag } from './plugin.js';
import { applyAttrLines, markLostLines } from './attrs.js';
import { NoteEnv, noteKey, noteSyntax } from './notes.js';
export { canCutBefore, type CutAnswer, type LineAt } from './cut.js';
import type { Diagnostic } from './check.js';
import { checkFrontMatter, checkTokens, sortByLine } from './check-rules.js';
import { readGlossTiers } from './gloss-tiers.js';
import { WsProps, wsEntries } from './ws.js';
import { splitFrontMatter } from './yaml.js';
import { Tracked, checkSegments, trackPositions } from './positions.js';

// not MarkdownIt.Token: that namespace does not exist in the ESM types a consumer compiles against
type Token = ReturnType<MarkdownIt['parse']>[number];

export type { Diagnostic } from './check.js';

export type RunKind = 'prose' | 'tx' | 'mb' | 'ge' | 'ps' | 'ft' | 'lt' | 'nt';

export interface Run {
  /** The text, with entities and escapes decoded. A line break is `\n`. */
  text: string;
  /** UTF-16 offsets in the file of the first placed character and just past the last; -1 when none is placed. */
  from: number;
  to: number;
  /**
   * `[textIndex, sourceFrom, textLength, sourceLength]`, in text order, covering all of `text`. Where the two
   * lengths are equal, each character of the stretch maps to the source character at the same distance. Where they
   * differ (an entity, a CRLF line break), the whole stretch of text stands for the whole stretch of source.
   * `sourceFrom` -1 (and `sourceLength` 0): the position of these characters is not known.
   */
  map: readonly (readonly [number, number, number, number])[];
  /** The `lang` the renderer would give this text; absent: no declared language. */
  lang?: string;
  /** `prose`, or the gloss tier. */
  kind: RunKind;
  /**
   * Runs next to each other with the same group may join into words; a change of group breaks them (another block,
   * cell or tier line, or code, HTML, a picture or a bare URL between). The value is the source offset of the
   * group's first character, so it is the same however the document is cut.
   */
  group: number;
}

export interface DocContext {
  /** Whether FWMD syntax is read. */
  fwmd: boolean;
  /** `fwmd:` in the front matter, as written. */
  version?: string;
  vernacular?: string;
  analysis?: string;
  /** `writing-systems:` in the front matter, keys as written. The context can be given to resolveWritingSystem(). */
  'writing-systems'?: { [tag: string]: WsProps };
  /** Offset where the body starts: after the front matter and any byte order mark. */
  bodyStart: number;
}

/** A `:::` div that is open: the length of its fence and the language of its text. */
export interface OpenDiv { fence: number; lang?: string }
/** The open divs, outermost first. Plain data: it can be stored, hashed and posted to a worker. */
export type DivStack = readonly OpenDiv[];
/** A fenced code block that is open. */
export interface FenceState { char: '`' | '~'; length: number }

/** A list item around a cut: its marker (`-`, `+`, `*`, `.` or `)`) and the columns of the marker and of its text. */
export interface OpenItem { marker: string; indent: number; content: number }
/**
 * What a piece that starts at a cut of findCuts() is inside of, besides divs: a list, with the items around its
 * first line, or a table, with its number of columns; and the language of that list or table. Plain data: compare
 * two with JSON.stringify.
 */
export type Inside =
  | { list: readonly OpenItem[]; table?: undefined; lang?: string }
  | { table: number; list?: undefined; lang?: string };
/** A place where a piece may start: what readBlock() takes as `offset`, `line`, `divs` and `inside`. */
export interface Cut { offset: number; line: number; divs: DivStack; inside?: Inside }

export interface BlockAt {
  context: DocContext;
  /** UTF-16 offset of the block in the file, a byte order mark counted. */
  offset: number;
  /** The divs open where the block starts, from advanceDivs(). */
  divs?: DivStack;
  /** The `inside` of the cut from findCuts() where the block starts. */
  inside?: Inside;
  /** The labels of the link reference and footnote definitions of the whole document, from readDefinitions(). */
  definitions?: readonly string[];
  /** 1-based line of the file where the block starts, for the lines of the diagnostics. Default 1. */
  line?: number;
}

/** Where a piece starts, for advanceDivs() and readDefinitions(). */
export interface PieceStart {
  context: DocContext;
  /** UTF-16 offset of the piece in the file, a byte order mark counted: 0 is the start of the file. */
  offset: number;
  /** The divs open where the piece starts. */
  divs?: DivStack;
  /** The `inside` of the cut from findCuts() where the piece starts. */
  inside?: Inside;
}

export interface ReadResult {
  runs: Run[];
  /**
   * The findings of check() for this piece. `line` counts from `at.line`. Left out: the rules that need the whole
   * document (duplicate ids, unknown references, empty example groups); front matter rules are given with the
   * piece that holds the front matter.
   */
  diagnostics: Diagnostic[];
}

/**
 * Reads the front matter. `head` is the start of the file, with all of its front matter. `fwmd` turns FWMD syntax
 * on or off; `'marker'` turns it on only for `fwmd: 1`. The default is `true`, as the plugin reads.
 */
export function readContext(head: string, options: { fwmd?: boolean | 'marker' } = {}): DocContext {
  const on = options.fwmd ?? true;
  const { meta, body } = splitFrontMatter(head);
  const read = readMeta(meta);
  const context: DocContext = {
    fwmd: on === 'marker' ? read.version === '1' : on,
    bodyStart: head.length - body.length,
  };
  if (read.version !== undefined) context.version = read.version;
  if (read.vernacular !== undefined) context.vernacular = read.vernacular;
  if (read.analysis !== undefined) context.analysis = read.analysis;
  const ws = meta?.['writing-systems'];
  if (ws && typeof ws === 'object') context['writing-systems'] = ws as { [tag: string]: WsProps };
  return context;
}

// ---- the parsers ---------------------------------------------------------------------------

const inlineStep = (): void => {}; // the place of the core inline rule, which is run one token at a time

interface Parser { md: MarkdownIt; before: MarkdownIt.Core.RuleCore[]; after: MarkdownIt.Core.RuleCore[] }

function makeParser(fwmd: boolean): Parser {
  const md = new MarkdownIt({ html: true });
  if (fwmd) {
    fwmdSyntax(md);
    md.core.ruler.disable('fwmd_front_matter'); // a piece is body text: its `---` lines are not front matter
  }
  noteSyntax(md); // footnotes are plain Markdown (spec L0): read also with FWMD off
  noteRows(md);
  trackPositions(md);
  md.core.ruler.at('inline', inlineStep);
  md.core.ruler.disable('text_join'); // text and escapes are read before they are joined
  const rules = md.core.ruler.getRules('');
  const i = rules.indexOf(inlineStep);
  return { md, before: rules.slice(0, i), after: rules.slice(i + 1) };
}

const parsers: Parser[] = [];
const parserFor = (fwmd: boolean): Parser => parsers[+fwmd] || (parsers[+fwmd] = makeParser(fwmd));

/**
 * A label as it is matched: the same key for a definition and a reference. A footnote's label starts with `^`, and
 * its composed and decomposed letters are the same.
 */
export function normalizeLabel(label: string): string {
  const { md } = parserFor(false);
  const key = md.utils.normalizeReference(label);
  return key.length > 1 && key.startsWith('^') ? noteKey(md, label) : key;
}

const hasClass = (t: Token, c: string) => (t.attrGet('class') || '').split(/\s+/).includes(c);
const isGloss = (t: Token) => t.type === 'fence' && hasClass(t, 'gloss');

/** Whether a line opens a gloss fence. A fence of any other kind gives no runs. */
export function isGlossFenceLine(line: string): boolean {
  return parserFor(true).md.parse(line.trimStart(), {}).some(isGloss);
}

// ---- a piece of a document -----------------------------------------------------------------

interface Line { text: string; start: number } // start: offset in the file

function splitLines(text: string, offset: number): Line[] {
  const out: Line[] = [];
  const re = /\r\n?|\n/g;
  let start = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ text: text.slice(start, m.index), start: offset + start });
    start = re.lastIndex;
  }
  if (start < text.length) out.push({ text: text.slice(start), start: offset + start });
  return out;
}

const toCtx = (context: DocContext): Ctx => ({
  vernacular: context.vernacular,
  analysis: context.analysis,
  version: context.version,
  ws: wsEntries(context),
  offset: 0,
});

// An item of the same kind with its marker and text in the same columns.
function itemLine({ marker, indent, content }: OpenItem): string {
  const ordered = marker === '.' || marker === ')';
  const written = ordered ? '1'.padStart(content - indent - 5, '0') + marker : marker;
  return ' '.repeat(indent) + written + ' '.repeat(content - indent - written.length) + 'x';
}

// The opening lines that put a piece back inside the divs, the list items or table, and the code fence it was cut
// out of.
// The plugin's own rules then decide what closes them.
function reopen(divs: DivStack, inside?: Inside, fence?: FenceState): string {
  let out = divs.map((d) => ':'.repeat(d.fence) + ' x\n').join('');
  if (inside?.list) out += inside.list.map((item) => itemLine(item) + '\n\n').join('');
  else if (inside) out += `|${'x|'.repeat(inside.table)}\n|${'-|'.repeat(inside.table)}\n`;
  return fence ? out + fence.char.repeat(fence.length) + '\n' : out;
}

const ownLang = (t: Token, inherited: string | undefined): string | undefined => {
  const lang = t.hidden ? null : t.attrGet('lang');
  return lang === null ? inherited : lang || undefined;
};

// How much of a piece is front matter or byte order mark. Only its offset tells: text in the body may look the same.
function headLength(block: string, context: DocContext, offset: number): number {
  let skip = Math.max(0, context.bodyStart - offset);
  if (!skip && offset === 0 && block.charCodeAt(0) === 0xfeff) skip = 1;
  return Math.min(skip, block.length);
}

// The block structure of a piece: its tokens, the lines parsed, and the link reference definitions found.
function parseBlocks(block: string, at: PieceStart, fence?: FenceState) {
  const { md } = parserFor(at.context.fwmd);
  let body = block.slice(headLength(block, at.context, at.offset));
  if (body && !/[\r\n]$/.test(body)) body += '\n'; // the last line counts, ended or not
  const open = at.context.fwmd ? at.divs || [] : [];
  const prefix = reopen(open, at.inside, fence);
  const src = (prefix + body).replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD');
  const env: { references?: { [label: string]: unknown } } & NoteEnv = {};
  const tokens: Token[] = [];
  md.block.parse(src, md, env, tokens);
  return { tokens, src, open, env, prefix };
}

/**
 * The labels of the link reference and footnote definitions in a piece, normalized (a footnote's starts with `^`):
 * collected from all pieces, they are `definitions` for readBlock().
 */
export function readDefinitions(block: string, at: PieceStart & { fence?: FenceState }): string[] {
  const { env } = parseBlocks(block, at, at.fence);
  return Object.keys(env.references || {}).concat(Object.keys(env.fwmdNotes || {}));
}

/**
 * The divs and code fence open after `block`, given where it starts and what was open there. `block` ends where a
 * caller may cut (see the README), or inside a fenced code block, which is then returned as `fence`: do not start a
 * piece for readBlock() at the next line, but pass `fence` back with it.
 */
export function advanceDivs(
  block: string, at: PieceStart & { fence?: FenceState },
): { divs: DivStack; fence?: FenceState } {
  const { context } = at;
  const { tokens, src, open } = parseBlocks(block, at, at.fence);
  const lines = src.split('\n').length - (src.endsWith('\n') ? 1 : 0);
  markLostLines(tokens); // a core rule of the whole read, which this block-only parse does not run
  applyAttrLines(tokens);
  const ctx = toCtx(context);
  const stack: OpenDiv[] = [];
  let code: FenceState | undefined;
  let nested = 0; // inside a block quote or list item: whatever opens there ends there
  let seen = 0;
  for (const t of tokens) {
    if (t.type === 'blockquote_open' || t.type === 'list_item_open' || t.type === 'fwmd_note_open') nested++;
    else if (t.type === 'blockquote_close' || t.type === 'list_item_close' || t.type === 'fwmd_note_close') nested--;
    else if (t.type === 'div_open') {
      const meta = t.meta as DivMeta;
      let lang: string | undefined;
      if (seen < open.length) lang = open[seen].lang;
      else {
        resolveToken(ctx, t);
        // a div with no lang of its own takes that of the div around it, which the last entry carries
        lang = ownLang(t, stack[stack.length - 1]?.lang);
      }
      seen++;
      // open: no closing line of its own, and not ended by the closing line of a div around it
      if (!nested && !meta.closed && t.map![1] === lines) stack.push(lang === undefined ? { fence: meta.fence } : { fence: meta.fence, lang });
    } else if (t.type === 'fence' && !nested && t.map && t.map[1] === lines) {
      // closed, its content is two lines short of its map; open, one
      if (t.content.split('\n').length - 1 >= t.map[1] - t.map[0] - 1) {
        code = { char: t.markup[0] as FenceState['char'], length: t.markup.length };
      }
    }
  }
  return code ? { divs: stack, fence: code } : { divs: stack };
}

// ---- where a piece may start ---------------------------------------------------------------

const MARKER = /^[ \t>]*(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;

// The plugin finds where a div ends with its own reading of list items (scanDivs in plugin.ts), from its opening
// line down. After a marker that markdown-it reads otherwise (an empty item, a tab, a line that starts no item),
// the indented lines below may count as that item's. A piece must then not start at one of them, as it would not
// see the marker; and once a `:::` opener is among them, no piece may start before the outermost div ends. A line
// at the margin ends every item. Lines are asked about in order.
function markerDoubt(text: string[], tokens: Token[]) {
  const items = new Set(tokens.filter((t) => t.type === 'list_item_open').map((t) => t.map![0]));
  let next = 0;
  let doubt = false;
  let lost = false;
  return {
    /** An outermost div opens at line `n`: nothing above reaches its scan. */
    from(n: number): void {
      next = n + 1;
      doubt = lost = false;
    },
    /** Whether no piece may start at line `n`, which is inside a div. */
    at(n: number): boolean {
      for (; next < n; next++) {
        const line = text[next];
        if (/^[^ \t]/.test(line)) doubt = false;
        else if (doubt && /^[ \t]+:{3,}[ \t]*[^: \t]/.test(line)) lost = true;
        const m = MARKER.exec(line);
        if (!m) continue;
        const rest = line.slice(m[0].length);
        if (!items.has(next) && rest.includes(':::')) lost = true;
        if (!rest.trim() || rest[0] === '\t' || !items.has(next)) doubt = true;
      }
      return lost || (doubt && /^[ \t]/.test(text[n]));
    },
  };
}

// A line that would turn the line above it into a table header where that line starts a piece.
const DELIMITER_ROW = /^[ \t]*(?!- )[|:-][|:\- \t]+$/;

/**
 * The places inside `block` where a piece may start, in order, also inside long lists and tables, where
 * canCutBefore() says no. `block` runs from a cut (`at`, or the start of the file) to the end of the file, or to any line end. The
 * first line and the last are never offered. `null`: what `at` says the block is inside of no longer holds, so
 * start further back.
 */
export function findCuts(block: string, at: PieceStart & { line?: number }): Cut[] | null {
  const { context, inside } = at;
  const { tokens, src, open, prefix } = parseBlocks(block, at);
  if (context.fwmd) {
    markLostLines(tokens);
    applyAttrLines(tokens);
  }
  const ctx = toCtx(context);
  const skip = headLength(block, context, at.offset);
  const headLines = splitLines(block.slice(0, skip).replace(/^\uFEFF/, ''), 0).length;
  const lines = splitLines(block.slice(skip), at.offset + skip);
  const text = src.split('\n');
  const first = prefix.split('\n').length - 1; // the line of `text` where the block starts

  const markers = markerDoubt(text, tokens);

  const found: Cut[] = [];
  const divs: OpenDiv[] = [];
  const items: OpenItem[] = []; // the list items around, outside quotes and footnotes
  let others = 0; // block quotes, footnotes and list items open
  let seen = 0;
  let itemLineSeen = -1;
  let pending = false; // a `{...}` line waits for its block
  let previous = ''; // the type of the token before, inline ones aside
  let started = -1; // the line of the last block: a table's head and row start where it does
  // The outermost list open. Its cuts count only when it ends with no `{...}` line in it: only there does the
  // list being tight or loose, which later lines decide, change the reading.
  let list: {
    level: number; line: number; divs: number; lang?: string; carried: boolean; marked: boolean; cuts: Cut[];
  } | undefined;
  let held = !inside; // the first line of the block is still what `inside` says
  let table: { columns: number; lang?: string } | undefined; // under divs only

  const cut = (into: Cut[], n: number, within?: Inside): void => {
    if (n <= first || n - first >= lines.length - 1 || (divs.length && markers.at(n))) return;
    const line = (at.line ?? 1) + headLines + n - first;
    into.push({ offset: lines[n - first].start, line, divs: divs.slice(), ...(within && { inside: within }) });
  };

  for (const t of tokens) {
    if (t.type === 'inline') continue;
    const before = previous;
    previous = t.type;
    if (t.nesting === -1) {
      if (t.type === 'div_close') divs.pop();
      else if (t.type === 'table_close') table = undefined;
      else if (t.type === 'list_item_close') {
        others--;
        if (others < items.length) items.pop();
      } else if (t.type === 'blockquote_close' || t.type === 'fwmd_note_close') others--;
      else if (list && t.level === list.level && /_list_close$/.test(t.type)) {
        if (!list.marked) for (const c of list.cuts) found.push(c);
        else if (list.carried) return null;
        list = undefined;
      }
      continue;
    }
    const n = t.map ? t.map[0] : -1;
    // A block after a blank line, under divs only: a paragraph, whatever starts it. Not a list right after a
    // list, which an edit can join to it.
    if (!others && !list && !pending && n > first && n > started && /^[ \t]*$/.test(text[n - 1]) &&
      !(/_list_open$/.test(t.type) && /_list_close$/.test(before))) cut(found, n);
    started = Math.max(started, n);
    if (t.type === 'fwmd_attr_line') {
      pending = true;
      if (list) list.marked = true;
      continue;
    }
    if (t.type !== 'fwmd_refdef' && t.type !== 'fwmd_note_open') pending = false; // as applyAttrLines() has it
    if (t.type === 'div_open') {
      const meta = t.meta as DivMeta;
      let lang: string | undefined;
      if (seen < open.length) lang = open[seen].lang;
      else {
        resolveToken(ctx, t);
        lang = ownLang(t, divs[divs.length - 1]?.lang);
      }
      seen++;
      if (!divs.length) markers.from(n);
      divs.push(lang === undefined ? { fence: meta.fence } : { fence: meta.fence, lang });
    } else if (t.type === 'blockquote_open' || t.type === 'fwmd_note_open') others++;
    else if (/_list_open$/.test(t.type) && !list && !others) {
      const carried = !!inside?.list && n >= open.length && !held;
      if (context.fwmd && resolvable(t)) resolveToken(ctx, t);
      const lang = carried ? inside!.lang : ownLang(t, divs[divs.length - 1]?.lang);
      list = { level: t.level, line: n, divs: divs.length, lang, carried, marked: false, cuts: [] };
    } else if (t.type === 'list_item_open') {
      if (list && others === items.length) {
        if (n === first && items.length === inside?.list?.length) held = true;
        // Not the first item of the outermost list, where the list starts. Not the second item of a line, and not
        // one in a div that is inside the list.
        if (n !== itemLineSeen && (items.length || n !== list.line) && divs.length === list.divs &&
          !DELIMITER_ROW.test(text[n + 1] ?? '')) {
          const within: Inside = { list: items.slice() };
          if (list.lang !== undefined) within.lang = list.lang;
          cut(list.cuts, n, within);
        }
        items.push({ marker: t.markup, ...(t.meta as Omit<OpenItem, 'marker'>) });
      }
      itemLineSeen = n;
      others++;
    } else if (t.type === 'table_open') {
      if (!others && !list) {
        const carried = inside?.table !== undefined && n >= open.length && n < first; // the reopened one
        table = { columns: 0, lang: carried ? inside!.lang : ownLang(t, divs[divs.length - 1]?.lang) };
      }
    } else if (t.type === 'th_open') {
      if (table) table.columns++;
    } else if (t.type === 'tr_open' && table && (before === 'tbody_open' || before === 'tr_close')) {
      // a body row
      if (n === first && inside?.table === table.columns) held = true;
      const within: Inside = { table: table.columns };
      if (table.lang !== undefined) within.lang = table.lang;
      cut(found, n, within);
    }
  }
  return held ? found : null;
}

// ---- where the content of a block came from ------------------------------------------------

// Fills where[from..] with the file offsets of one content line. The line is the end of its source line (markdown-it
// removes only indentation and container markers before it, and trims spaces after it).
function alignLine(where: Int32Array, from: number, content: string, line: Line | undefined): void {
  if (!line) return;
  const shift = line.text.trimEnd().length - content.trimEnd().length;
  for (let i = 0; i < content.length; i++) {
    const at = shift + i;
    if (at >= 0 && at < line.text.length && same(content[i], line.text[at])) where[from + i] = line.start + at;
  }
}

// markdown-it replaces NUL, and the plugin hides the `{` of a malformed attribute block, one unit for one unit.
const same = (content: string, source: string): boolean =>
  content === source || (content === '\uFFFD' && source === '\0') || (content === '\uE000' && source === '{');

// The file offset of each character of a paragraph or heading: `first` is the line its content starts on.
function placeLines(content: string, lines: Line[], first: number, atx: boolean): Int32Array {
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

// The cells of a table row, as markdown-it's table rule splits and trims them (rules_block/table.mjs), with the
// column of each character. `from` is where the row starts, after the container markers.
function cellsOf(text: string, from: number): { text: string; at: number[] }[] {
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

// The block parser, noting for each list item its columns and for each table cell the column its row starts at: inside a list item or block quote
// that is known only while the block is being parsed.
function noteRows(md: MarkdownIt): void {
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
        t.meta = { row: line, from: self.bMarks[line] + self.tShift[line] - lineStart, cell: self.cell++ };
      }
      return t;
    }
  }
  md.block.State = RowState as unknown as typeof Base;
}

// ---- runs ----------------------------------------------------------------------------------

class Builder {
  readonly runs: Run[] = [];
  private run?: Run & { map: [number, number, number, number][] };
  private broken = true;

  /** The next text starts a new group. */
  break(): void {
    this.broken = true;
  }

  add(text: string, from: number, length: number, lang: string | undefined, kind: RunKind, fallback: number): void {
    let run = this.run;
    const group = this.broken || !run ? (from < 0 ? fallback : from) : run.group;
    if (!run || this.broken || run.lang !== lang || run.kind !== kind) {
      run = this.run = { text: '', from: -1, to: -1, map: [], kind, group };
      if (lang !== undefined) run.lang = lang;
      this.runs.push(run);
      this.broken = false;
    }
    const at = run.text.length;
    run.text += text;
    const last = run.map[run.map.length - 1];
    const literal = text.length === length;
    if (from < 0) length = 0;
    if (last && literal && from >= 0 && last[1] >= 0 && last[2] === last[3] && last[1] + last[3] === from) {
      last[2] += text.length;
      last[3] += length;
    } else run.map.push([at, from, text.length, length]);
    if (from >= 0) {
      if (run.from < 0) run.from = from;
      run.to = from + length;
    }
  }
}

interface Piece {
  builder: Builder;
  file: string; // the block as given
  offset: number;
}

// Adds content[start, start + length), which stands for `text`. A literal stretch is checked unit by unit against
// the file, so a position is given only where the character is there.
function emit(
  p: Piece, content: string, where: Int32Array, start: number, length: number, text: string,
  lang: string | undefined, kind: RunKind, fallback: number,
): void {
  const source = (at: number) => p.file[at - p.offset];
  if (length !== text.length) { // an entity or escape: one stretch for one
    const from = start >= 0 ? where[start] : -1;
    const whole = from >= 0 && where[start + length - 1] === from + length - 1;
    p.builder.add(text, whole ? from : -1, length, lang, kind, fallback);
    return;
  }
  for (let i = 0; i < length;) {
    const at = start >= 0 ? where[start + i] : -1;
    if (at >= 0 && text[i] === '\n') {
      const wide = source(at) === '\r' && source(at + 1) === '\n' ? 2 : 1;
      p.builder.add('\n', at, wide, lang, kind, fallback);
      i++;
      continue;
    }
    const good = (j: number) => {
      const w = start >= 0 ? where[start + j] : -1;
      return w >= 0 && same(content[start + j], source(w)) && (text[j] === content[start + j] || text[j] === '{');
    };
    const placed = good(i);
    let j = i + 1;
    while (j < length && text[j] !== '\n' && good(j) === placed && (!placed || where[start + j] === at + (j - i))) j++;
    p.builder.add(text.slice(i, j), placed ? at : -1, j - i, lang, kind, fallback);
    i = j;
  }
}

function emitInline(
  p: Piece, token: Token, where: Int32Array, ctx: Ctx | undefined, lang: string | undefined, fallback: number,
): void {
  const langs = [lang];
  let bare = 0; // inside a bare URL
  p.builder.break();
  for (const t of (token.children || []) as Tracked[]) {
    if ((t.type === 'link_open' || t.type === 'link_close') && t.info === 'auto') { // a bare URL: its text is the target
      bare += t.nesting;
      p.builder.break();
      continue;
    }
    if (bare || t.type === 'code_inline' || t.type === 'html_inline' || t.type === 'image' || t.type === 'fwmd_note_ref') {
      p.builder.break();
      continue;
    }
    if (t.type === 'span_open' && ctx) resolveToken(ctx, t); // .v and .a
    if (t.nesting === 1) langs.push(ownLang(t, langs[langs.length - 1]));
    else if (t.nesting === -1) {
      if (langs.length > 1) langs.pop();
    } else if (t.type === 'text' || t.type === 'text_special' || t.type === 'softbreak' || t.type === 'hardbreak') {
      const br = t.type === 'softbreak' || t.type === 'hardbreak';
      const content = br ? '\n' : t.content;
      if (!content) continue;
      const own = langs[langs.length - 1];
      const seg = t.lost ? undefined : t.seg;
      let done = 0;
      for (let i = 0; seg && i < seg.length && done < content.length; i += 3) {
        const start = seg[i];
        let size = seg[i + 1];
        let length = seg[i + 2];
        if (length > content.length - done) {
          if (size === length) size = content.length - done;
          length = content.length - done;
        }
        emit(p, token.content, where, start, size, content.slice(done, done + length), own, 'prose', fallback);
        done += length;
      }
      if (done < content.length) p.builder.add(content.slice(done), -1, 0, own, 'prose', fallback);
    }
  }
}

function emitGloss(p: Piece, token: Token, lines: Line[], ctx: Ctx, lang: string | undefined): void {
  const content = token.content.replace(/\n$/, '');
  const where = new Int32Array(content.length).fill(-1);
  const starts: number[] = [];
  let from = 0;
  content.split('\n').forEach((part, i) => {
    starts.push(from);
    alignLine(where, from, part, lines[token.map![0] + 1 + i]);
    from += part.length + 1;
  });
  for (const tier of readGlossTiers(content, ctx).tiers) {
    if (tier.marker === 'sn' || !tier.text) continue; // sense GUIDs, not language text
    const at = tier.line - 1; // readGlossTiers was given fence line 0
    const start = starts[at] + tier.textStart;
    const line = lines[token.map![0] + 1 + at];
    p.builder.break();
    emit(p, content, where, start, tier.text.length, tier.text, tierTag(ctx, tier) ?? lang, tier.marker as RunKind, line.start);
  }
}

/**
 * readBlock() a step at a time: it yields after finding the block structure, between paragraphs, list items and
 * table cells, and between the passes over the whole piece, so a caller can spread the work over time slices. The result is the value the generator returns.
 */
export function* readBlockSteps(block: string, at: BlockAt): Generator<void, ReadResult, void> {
  const { context } = at;
  const skip = headLength(block, context, at.offset);
  const body = block.slice(skip);
  const head = block.slice(0, skip).replace(/^\uFEFF/, '');
  const headLines = head ? splitLines(head, 0).map((l) => l.text) : [];

  const parser = parserFor(context.fwmd);
  const { md } = parser;
  const divs = context.fwmd ? at.divs || [] : [];
  const prefix = reopen(divs, at.inside);
  const added = prefix.split('\n').length - 1; // the reopened lines, which are not in the file
  const lines: Line[] = Array.from({ length: added }, () => ({ text: '', start: -1 }))
    .concat(splitLines(body, at.offset + skip));
  const references: { [label: string]: { href: string; title: string } } = {};
  const notes: { [label: string]: true } = {};
  for (const label of at.definitions || []) {
    const key = normalizeLabel(label);
    if (key.length > 1 && key.startsWith('^')) notes[key] = true;
    else references[key] = { href: '', title: '' };
  }
  const env = { references, fwmdNotes: notes, referenceBudget: Math.max(100000, prefix.length + body.length) };
  const state = new md.core.State(prefix + body, md, env);
  for (const rule of parser.before) rule(state);
  const tokens = state.tokens;
  yield;
  for (const t of tokens) {
    if (t.type !== 'inline') continue;
    md.inline.parse(t.content, md, env, t.children!);
    checkSegments(t.children as Tracked[]);
    yield;
  }
  for (const rule of parser.after) { // a step each
    rule(state);
    yield;
  }
  if (context.fwmd) applyAttrLines(tokens);

  const ctx = toCtx(context);
  let diagnostics: Diagnostic[] = [];
  if (context.fwmd) {
    // before resolveToken rewrites .v and .a
    const source = lines.map((l, i) => (i < divs.length ? '::: x' : l.text));
    const found = checkTokens(tokens, ctx, source, false);
    const move = (line: number) => line - added + headLines.length;
    for (const d of found) {
      d.line = move(d.line);
      if (d.endLine !== undefined) d.endLine = move(d.endLine);
    }
    const front = headLines.length ? checkFrontMatter(context.version, headLines) : [];
    diagnostics = sortByLine(front.concat(found));
    for (const d of diagnostics) {
      d.line += (at.line ?? 1) - 1;
      if (d.endLine !== undefined) d.endLine += (at.line ?? 1) - 1;
    }
    yield;
  }

  const p: Piece = { builder: new Builder(), file: block, offset: at.offset };
  const langs: (string | undefined)[] = [undefined];
  let blockLine = 0;
  let atx = false;
  let row = -1;
  let cells: { text: string; at: number[] }[] = [];
  let seen = 0;
  let carried = at.inside; // its language is that of the first list or table, which may be one reopened here
  for (const t of tokens) {
    if (t.type === 'div_open') {
      if (seen < divs.length) {
        langs.push(divs[seen++].lang);
        continue;
      }
    }
    // `.v` and `.a` of a block; a gloss fence's lang is the one its tiers inherit
    if (context.fwmd && (resolvable(t) || isGloss(t))) resolveToken(ctx, t);
    if (t.map && t.type !== 'inline') blockLine = t.map[0];
    if (t.type === 'heading_open') atx = t.markup[0] === '#';
    else if (t.type === 'heading_close') atx = false;
    // a footnote takes no language from what surrounds its definition: it is shown at the end of the document
    if (carried && t.map && t.map[0] >= divs.length && (carried.list ? /_list_open$/.test(t.type) : t.type === 'table_open')) {
      langs.push(carried.lang);
      carried = undefined;
    } else if (t.nesting === 1) langs.push(t.type === 'fwmd_note_open' ? undefined : ownLang(t, langs[langs.length - 1]));
    else if (t.nesting === -1) {
      if (langs.length > 1) langs.pop();
    } else if (isGloss(t) && t.map) {
      emitGloss(p, t, lines, ctx, ownLang(t, langs[langs.length - 1]));
      yield;
    } else if (t.type === 'inline') {
      const meta = t.meta as { row: number; from: number; cell: number } | null;
      if ((meta ? meta.row : t.map ? t.map[0] : blockLine) < added) continue; // the text of a reopened line
      let where: Int32Array;
      let line: Line;
      if (meta) {
        line = lines[meta.row];
        if (row !== meta.row) {
          row = meta.row;
          cells = cellsOf(line.text, meta.from);
        }
        const cell = cells[meta.cell];
        where = new Int32Array(t.content.length).fill(-1);
        for (let i = 0; cell && i < t.content.length; i++) {
          if (same(t.content[i], line.text[cell.at[i]])) where[i] = line.start + cell.at[i];
        }
      } else {
        const first = t.map ? t.map[0] : blockLine;
        line = lines[first];
        where = placeLines(t.content, lines, first, atx);
      }
      emitInline(p, t, where, context.fwmd ? ctx : undefined, langs[langs.length - 1], line.start);
      yield;
    }
  }
  return { runs: p.builder.runs, diagnostics };
}

/**
 * The runs and findings of a piece of a document: the whole file (offset 0), or a piece cut where the README of
 * markdown-it-fwmd says a caller may cut.
 */
export function readBlock(block: string, at: BlockAt): ReadResult {
  const steps = readBlockSteps(block, at);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
