// markdown-it-fwmd: FieldWorks Markdown on top of markdown-it-bracketed-spans and the attribute rules of
// attrs.ts. Same output as filters/fwmd.lua; rules in spec/fwmd.md.
import type MarkdownIt from 'markdown-it';
import bracketedSpans from 'markdown-it-bracketed-spans';
import { Meta, splitFrontMatter, stripBom } from './yaml.js';
type StateBlock = MarkdownIt.StateBlock;
type StateCore = MarkdownIt.StateCore;
// not MarkdownIt.Token: that namespace does not exist in the ESM types a consumer compiles against
type Token = ReturnType<MarkdownIt['parse']>[number];
import { Gloss, Tier, parseGloss, validTag } from './gloss.js';
import { WsProps, resolveWs, wsEntries } from './ws.js';
import { attrBlocks, blockAt } from './locate.js';
import { applyAttrLines, attrSyntax } from './attrs.js';
import { NoteRef, noteSection, noteSyntax, takeNotes } from './notes.js';

export interface Ctx {
  vernacular?: string;
  analysis?: string;
  version?: string;
  offset: number; // front matter lines before the body
  ws: { [lowerTag: string]: WsProps };
  hostWs?: { [lowerTag: string]: WsProps }; // entries a host adds, below front matter
}

function resolveDirFont(ctx: Ctx, tag: string): { dir?: string; font?: string } {
  const r = resolveWs(ctx.ws, tag, ctx.hostWs);
  return { dir: r.direction, font: r.font };
}

function str(v: string | Meta | undefined): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

export function readMeta(meta: Meta | null, offset = 0): Ctx {
  const ctx: Ctx = { ws: {}, offset };
  if (!meta) return ctx;
  ctx.vernacular = str(meta['vernacular']);
  ctx.analysis = str(meta['analysis']);
  ctx.version = str(meta['fwmd']);
  ctx.ws = wsEntries(meta);
  return ctx;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// A font name may only ever set font-family: drop quotes, backslashes, semicolons, angle brackets, braces, ampersands and control characters.
const cssFont = (s: string) => s.replace(/[\u0000-\u001f\u007f'"\\;<>&{}]/g, '');

function langAttrs(ctx: Ctx, tag: string | null | undefined): string {
  if (!tag) return '';
  const { dir, font } = resolveDirFont(ctx, tag);
  let s = ` lang="${esc(tag)}"`;
  if (dir) s += ` dir="${dir}"`;
  if (font) s += ` style="font-family: '${esc(cssFont(font))}'"`;
  return s;
}

const FALLBACK: { [m: string]: 'vernacular' | 'analysis' } = {
  tx: 'vernacular', mb: 'vernacular', ge: 'analysis', ps: 'analysis', sn: 'analysis', ft: 'analysis', lt: 'analysis', nt: 'analysis',
};

// The tag a tier is rendered in: its own, else the default for its type; none when the tag is invalid.
export function tierTag(ctx: Ctx, t: Tier): string | undefined {
  if (t.invalid) return undefined;
  return t.tag || ctx[FALLBACK[t.marker]];
}

// kind 'top' is a numbered example (label "1"); 'member' is a lettered member of an .example group (label "a").
function glossHtml(ctx: Ctx, g: Gloss, label: string, kind: 'top' | 'member', ext: string): string {
  const out: string[] = [];
  out.push(`<div${ext}>`);
  out.push(kind === 'member' ? `<span class="example-letter">${label}.</span>` : `<span class="example-number">(${label})</span>`);
  out.push('<table class="gloss">');
  let ncols = 0;
  if (g.mbwords) for (const w of g.mbwords) ncols += Math.max(w.length, 1);
  else ncols = g.txwords.length;
  for (const t of g.tiers) {
    if (t.marker === 'sn') continue; // not shown
    const a = langAttrs(ctx, tierTag(ctx, t));
    let row = `<tr class="${t.marker}">`;
    if (t.marker === 'tx') {
      g.txwords.forEach((w, i) => {
        const span = g.mbwords ? Math.max(g.mbwords[i].length, 1) : 1;
        row += `<td${span > 1 ? ` colspan="${span}"` : ''}${a}>${esc(w)}</td>`;
      });
    } else if (t.marker === 'mb' || t.marker === 'ge' || t.marker === 'ps') {
      for (const w of (t.marker === 'mb' ? g.mbwords : t.marker === 'ge' ? g.gewords : g.pswords)!) {
        for (const m of w) row += `<td${a}>${esc(m)}</td>`;
      }
    } else {
      row += `<td${ncols > 1 ? ` colspan="${ncols}"` : ''}${a}>${esc(t.text)}</td>`;
    }
    out.push(row + '</tr>');
  }
  out.push('</table></div>');
  return out.join('\n');
}

// ---- fenced divs: `::: {attrs}` ... `:::` -------------------------------------------------

const OPEN = /^(:{3,})\s*(?:\{(.*)\}|([^\s{}:][^\s{}]*))\s*$/;
const CLOSE = /^:{3,}\s*$/;

function lineText(state: StateBlock, line: number): string {
  return state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
}

/** `token.meta` of a `div_open`: the length of its fence, and whether its own closing line was found. */
export interface DivMeta { fence: number; closed: boolean }

// Where a div's content ends, as Pandoc reads it. A closing line closes the innermost open div whose fence is no
// longer than it, even from inside a fenced code block. A div with no closer runs to the end of its container.
// An opening line inside a code or HTML block is text. One scan answers for every div nested in the one asked about.

interface DivEnd {
  end: number; // the closing line, else the first line after the content
  closed: boolean; // `end` is this div's own closing line
  indent: number; // the block indent the opening line is parsed at
  limit: number; // the container end the scan stopped at
}
// A fenced code block or HTML block the scan is inside; `col` and `quotes` say what container it is in.
interface Opaque { ends: (text: string) => boolean; html: boolean; blankEnds: boolean; col: number; quotes: number }

const CODE_FENCE = /^(?:(`{3,})(?![^`]*`)|(~{3,}))/; // `[^`]`: a long run of backticks must fail at once
const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])(?: {1,4}(?! )| |$)/;
const BLOCK_START = /^(?:[-+*>#]|\d{1,9}[.)]|:::|```|~~~)/; // a dedented line that cannot be a lazy continuation
const scanned = new WeakMap<StateBlock, Map<number, DivEnd>>();

const closesFence = (ch: string, len: number) => (text: string) => {
  const t = text.trimEnd();
  return t.length >= len && t === ch.repeat(t.length);
};

// The start and end conditions of markdown-it's html_block rule (rules_block/html_block.mjs, not exported). The last
// one, a lone tag, cannot interrupt a paragraph.
const HTML_NAMES = 'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const ATTRIBUTE = `(?:[ \\t]+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:[ \\t]*=[ \\t]*(?:[^"'=<>\`\\x00-\\x20]+|'[^']*'|"[^"]*"))?)`;
const BLANK_END = /^$/;
const HTML_BLOCKS: [RegExp, RegExp][] = [
  [/^<(script|pre|style|textarea)(?=(\s|>|$))/i, /<\/(script|pre|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Za-z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [new RegExp(`^</?(${HTML_NAMES})(?=(\\s|/?>|$))`, 'i'), BLANK_END],
  [new RegExp(`^(?:<[A-Za-z][A-Za-z0-9\\-]*${ATTRIBUTE}*[ \\t]*/?>|</[A-Za-z][A-Za-z0-9\\-]*[ \\t]*>)\\s*$`), BLANK_END],
];
const htmlBlock = (text: string, inParagraph: boolean): number =>
  text[0] !== '<' ? -1 : HTML_BLOCKS.findIndex(([start], i) => (!inParagraph || i < HTML_BLOCKS.length - 1) && start.test(text));

// The text after `n` block quote markers, or null when the line has fewer.
function unquoted(text: string, n: number): string | null {
  for (; n > 0; n--) {
    const m = /^ {0,3}> ?/.exec(text);
    if (!m) return null;
    text = text.slice(m[0].length);
  }
  return text;
}

function scanDivs(state: StateBlock, startLine: number, endLine: number, len: number, ends: Map<number, DivEnd>): DivEnd {
  // open divs, innermost last; `col` is the indent of their content relative to the block indent, `min` the
  // shortest fence up to here, so a line that can close none of them is dismissed at once
  const open = [{ line: startLine, len, col: 0, min: len }];
  const lists: number[] = [];
  let inside: Opaque | null = null;
  let blank = false;
  let paragraph = false; // the line before was paragraph text
  let line = startLine + 1;
  const done = (at: number, closed: boolean) => {
    const d = open.pop()!;
    ends.set(d.line, { end: at, closed, indent: state.blkIndent + d.col, limit: endLine });
  };
  for (; line < endLine && open.length; line++) {
    const text = lineText(state, line);
    if (text === '') {
      blank = true;
      paragraph = false;
      if (inside && inside.blankEnds) inside = null;
      continue;
    }
    const rel = state.sCount[line] - state.blkIndent;
    if (rel < 0 && (blank || BLOCK_START.test(text))) { // the container has ended: the parser stops there itself
      line = endLine;
      break;
    }
    blank = false;
    while (lists.length && rel < lists[lists.length - 1]) lists.pop();
    while (open.length > 1 && rel < open[open.length - 1].col) done(line, false);
    const colons = CLOSE.test(text) ? text.trimEnd().length : 0;
    const top = open[open.length - 1];
    let k = colons >= top.min && rel - top.col < 4 ? open.length - 1 : -1;
    while (k >= 0 && !(colons >= open[k].len && rel - open[k].col < 4)) k--;
    if (inside) {
      const inner: string | null = inside.quotes ? unquoted(text, inside.quotes) : text;
      if (inner !== null && (inside.quotes || rel >= inside.col)) {
        const blankLine = inside.blankEnds && inner.trim() === '';
        if (blankLine || ((inside.html || inside.quotes || rel - inside.col < 4) && inside.ends(inner))) { inside = null; continue; }
        if (k < 0) continue;
      }
      inside = null; // its container ended, or a div closes around it
    }
    if (k >= 0) {
      while (open.length > k + 1) done(line, false);
      done(line, true);
      paragraph = false;
      continue;
    }
    const base = lists.length ? lists[lists.length - 1] : 0;
    if (rel - base >= 4) continue; // indented code
    let rest = text;
    let col = base;
    let quotes = 0;
    let nested = false; // a second marker on the line, as in `- - item`
    for (;;) {
      const q = /^ {0,3}> ?/.exec(rest);
      if (q) { quotes++; rest = rest.slice(q[0].length); continue; }
      const li = LIST_MARKER.exec(rest);
      if (!li) break;
      rest = rest.slice(li[0].length);
      if (!quotes) { col = (nested ? col : rel) + li[0].length; lists.push(col); nested = true; }
    }
    const inParagraph = paragraph;
    paragraph = false;
    const f = CODE_FENCE.exec(rest);
    if (f) {
      const run = f[1] || f[2];
      inside = { ends: closesFence(run[0], run.length), html: false, blankEnds: false, col: quotes ? 0 : col, quotes };
      continue;
    }
    const h = htmlBlock(rest, inParagraph);
    if (h >= 0) {
      const end = HTML_BLOCKS[h][1];
      if (!end.test(rest)) inside = { ends: (t) => end.test(t), html: true, blankEnds: end === BLANK_END, col: quotes ? 0 : col, quotes };
      continue;
    }
    const o = quotes ? null : OPEN.exec(rest);
    if (o) open.push({ line, len: o[1].length, col, min: Math.min(o[1].length, open[open.length - 1].min) });
    else paragraph = rest !== '' && !/^#{1,6}( |$)/.test(rest);
  }
  while (open.length) done(line, false);
  return ends.get(startLine)!;
}

function divEnd(state: StateBlock, startLine: number, endLine: number, len: number): DivEnd {
  let ends = scanned.get(state);
  if (!ends) scanned.set(state, (ends = new Map()));
  const hit = ends.get(startLine);
  if (hit && hit.indent === state.blkIndent && hit.end <= endLine && endLine <= hit.limit) return hit;
  return scanDivs(state, startLine, endLine, len, ends);
}

function divRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const m = OPEN.exec(lineText(state, startLine));
  if (!m) return false;
  // markdown-it drops whatever is nested past maxNesting, so a deeper opener stays text.
  if (state.level >= (state.md.options as { maxNesting: number }).maxNesting * 0.8) return false;
  if (silent) return true;
  const { end, closed } = divEnd(state, startLine, endLine, m[1].length);
  const open = state.push('div_open', 'div', 1);
  open.block = true;
  const text = lineText(state, startLine);
  const attrsList = m[2] !== undefined ? attrBlocks(text, text.indexOf('{'))?.pairs || [] : [['class', m[3]] as [string, string]];
  for (const [k, v] of attrsList) {
    if (k === 'class') open.attrJoin(k, v);
    else open.attrSet(k, v);
  }
  open.meta = { fence: m[1].length, closed } satisfies DivMeta; // runs.ts: which divs are still open
  const oldParent = state.parentType;
  const oldLine = state.lineMax;
  (state as any).parentType = 'div';
  state.lineMax = end;
  state.line = startLine + 1;
  state.md.block.tokenize(state, startLine + 1, end);
  // Short of `end`, the container ran out first (a quote or list item): what follows is not ours to skip.
  const next = state.line < end ? state.line : closed ? end + 1 : end;
  open.map = [startLine, next];
  state.lineMax = oldLine;
  (state as any).parentType = oldParent;
  const close = state.push('div_close', 'div', -1);
  close.block = true;
  state.line = next;
  return true;
}

// With `html: false` markdown-it has no HTML blocks, so an opening `:::` inside one (a commented-out div) would
// become a real div. Such a block is read as one paragraph of escaped text; one with no opener is left alone.
interface HtmlSeen { openers: number[]; none: number[] } // `none[i]`: no opener before this line in a block of kind i
const htmlSeen = new WeakMap<StateBlock, HtmlSeen>();

function hiddenOpenersRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if ((state.md.options as { html: boolean }).html || state.sCount[startLine] - state.blkIndent >= 4) return false;
  const h = htmlBlock(lineText(state, startLine), silent);
  if (h < 0) return false;
  let seen = htmlSeen.get(state);
  if (!seen) {
    const openers: number[] = [];
    for (let i = 0; i < state.lineMax; i++) if (OPEN.test(lineText(state, i))) openers.push(i);
    htmlSeen.set(state, (seen = { openers, none: [] }));
  }
  const lastOpener = seen.openers[seen.openers.length - 1];
  if (lastOpener === undefined || lastOpener <= startLine || startLine < (seen.none[h] || 0)) return false;
  const end = HTML_BLOCKS[h][1];
  let next = startLine + 1;
  let opener = false;
  if (!end.test(lineText(state, startLine))) {
    for (; next < endLine; next++) {
      const text = lineText(state, next);
      if (state.sCount[next] < state.blkIndent && (end === BLANK_END || text !== '')) break;
      if (end.test(text)) {
        if (text !== '') next++;
        break;
      }
      if (OPEN.test(text)) opener = true;
    }
  }
  if (!opener) { seen.none[h] = next; return false; }
  if (silent) return true;
  const open = state.push('paragraph_open', 'p', 1);
  open.map = [startLine, next];
  const inline = state.push('inline', '', 0);
  inline.content = state.getLines(startLine, next, state.blkIndent, false).trim();
  inline.map = [startLine, next];
  inline.children = [];
  state.push('paragraph_close', 'p', -1);
  state.line = next;
  return true;
}

// ---- the core rule ------------------------------------------------------------------------

const HTML5_ATTRS = new Set([
  'class', 'id', 'lang', 'dir', 'style', 'title', 'href', 'src', 'alt', 'rel', 'target', 'hreflang', 'width', 'height',
  'colspan', 'rowspan', 'align', 'hidden', 'tabindex', 'translate', 'name', 'type', 'start', 'value', 'open',
]);

function dataPrefix(tok: Token): void {
  if (!tok.attrs) return;
  for (const a of tok.attrs) {
    if (!HTML5_ATTRS.has(a[0]) && !a[0].startsWith('data-') && !a[0].startsWith('aria-')) a[0] = 'data-' + a[0];
  }
}

export function resolveToken(ctx: Ctx, tok: Token): void {
  const cls = (tok.attrGet('class') || '').split(/\s+/).filter(Boolean);
  const hasV = cls.includes('v');
  const hasA = cls.includes('a');
  let tag = tok.attrGet('lang');
  const drop = (c: string) => {
    const rest = cls.filter((x) => x !== c);
    tok.attrs = (tok.attrs || []).filter((a) => a[0] !== 'class');
    if (rest.length) tok.attrPush(['class', rest.join(' ')]);
  };
  if ((hasV || hasA) && tag) return;
  if (hasV && hasA) return;
  if (hasV) {
    if (!ctx.vernacular) return;
    tag = ctx.vernacular;
    drop('v');
  } else if (hasA) {
    if (!ctx.analysis) return;
    tag = ctx.analysis;
    drop('a');
  }
  if (!tag || !validTag(tag)) return;
  tok.attrSet('lang', tag);
  const { dir, font } = resolveDirFont(ctx, tag);
  if (dir && tok.attrGet('dir') === null) tok.attrSet('dir', dir);
  if (font) {
    const prior = tok.attrGet('style');
    tok.attrSet('style', `font-family: '${cssFont(font)}'` + (prior ? '; ' + prior : ''));
  }
}

// The attributes of a gloss fence, or of lines above it, other than id: its classes besides gloss, lang, dir and
// style as they are, and the others as data-* HTML attributes, sorted by name.
const GLOSS_AS_WRITTEN = /^(?:lang|dir|style|data-.*|aria-.*)$/;
function extAttrs(t: Token, kind: string, id: string | null): string {
  const classes = [kind, ...(t.attrGet('class') || '').split(/\s+/).filter((c) => c && c !== 'gloss')];
  return ` class="${esc(classes.join(' '))}"` + (id ? ` id="${esc(id)}"` : '') + (t.attrs || [])
    .filter((a) => a[0] !== 'id' && a[0] !== 'class')
    .map((a): [string, string] => [GLOSS_AS_WRITTEN.test(a[0]) ? a[0] : 'data-' + a[0], a[1]])
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .map(([k, v]) => ` ${esc(k)}="${esc(v)}"`)
    .join('');
}

// The blocks that lines above can mark whose lang, dir and font are resolved; on a heading, table or code block
// they are kept as written.
const RESOLVED = new Set(['paragraph_open', 'bullet_list_open', 'ordered_list_open', 'blockquote_open', 'hr']);

/** Whether resolveToken applies to a block token: a div, or a block that a line above marks. */
export const resolvable = (t: Token): boolean =>
  t.type === 'div_open' || (RESOLVED.has(t.type) && !!(t.meta as { fwmdLines?: unknown } | null)?.fwmdLines);

const hasClass = (t: Token, c: string) => (t.attrGet('class') || '').split(/\s+/).includes(c);
const isGloss = (t: Token) => t.type === 'fence' && hasClass(t, 'gloss');

function letter(i: number): string { // 1 -> a, 26 -> z, 27 -> aa
  let s = '';
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(97 + r) + s;
    i = (i - r - 1) / 26;
  }
  return s;
}

interface Slot { gloss: Gloss | null; label?: string; letter?: string; member: boolean }

function fwmdCore(state: StateCore): void {
  const env = state.env as { fwmd?: Ctx };
  const ctx = env.fwmd || { ws: {}, offset: 0 };
  applyAttrLines(state.tokens);
  const notes = takeNotes(state.tokens, state.Token, state.src.length);
  const hidden = (t: Token) => t.type === 'fwmd_attr_line' || t.type === 'fwmd_refdef';
  for (const use of notes.uses) use.body = use.body!.filter((t) => !hidden(t));
  const main = notes.main.filter((t) => !hidden(t));
  const numbers: { [id: string]: string } = {};
  const slots = new Map<Token, Slot>();
  const groups = new Map<Token, string>();
  const bodyOf = (t: Token) => t.content.replace(/\n$/, '');
  let n = 0;

  // pass 1: number examples in document order, a footnote's where it is referenced. An invalid gloss takes no number.
  const number = (tokens: Token[]): void => { for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    for (const c of (t.type === 'inline' && t.children) || []) {
      const body = c.type === 'fwmd_note_ref' ? (c.meta as NoteRef).body : undefined;
      if (body) number(body);
    }
    if (t.type === 'div_open' && hasClass(t, 'example')) {
      let j = i + 1;
      while (j < tokens.length && !(tokens[j].type === 'div_close' && tokens[j].level === t.level)) j++;
      const members = tokens.slice(i + 1, j).filter((x) => isGloss(x) && x.level === t.level + 1);
      if (members.length === 0) continue; // check mode reports fwmd.example.empty
      const parsed = members.map((m) => ({ m, g: parseGloss(bodyOf(m), ctx) }));
      let num: string | undefined;
      if (parsed.some((p) => p.g)) {
        num = String(++n);
        groups.set(t, num);
        const id = t.attrGet('id');
        if (id) numbers[id] = num;
      }
      let k = 0;
      for (const { m, g } of parsed) {
        if (g) {
          const lt = letter(++k);
          slots.set(m, { gloss: g, label: num! + lt, letter: lt, member: true });
          const id = m.attrGet('id');
          if (id) numbers[id] = num! + lt;
        } else {
          slots.set(m, { gloss: null, member: true });
        }
      }
    } else if (isGloss(t) && !slots.has(t)) {
      const g = parseGloss(bodyOf(t), ctx);
      if (g) {
        const label = String(++n);
        slots.set(t, { gloss: g, label, member: false });
        const id = t.attrGet('id');
        if (id) numbers[id] = label;
      } else {
        slots.set(t, { gloss: null, member: false });
      }
    }
  } };
  number(main);

  // pass 2: render
  const out: Token[] = [];
  for (const t of main.concat(noteSection(notes.uses, state.Token))) {
    out.push(t);
    const slot = slots.get(t);
    if (slot) {
      const id = t.attrGet('id');
      resolveToken(ctx, t);
      const ext = extAttrs(t, !slot.gloss ? 'gloss-invalid' : slot.member ? 'example-member' : 'example', id);
      t.type = 'html_block';
      t.tag = '';
      t.attrs = null;
      t.info = '';
      t.content = slot.gloss
        ? glossHtml(ctx, slot.gloss, slot.member ? slot.letter! : slot.label!, slot.member ? 'member' : 'top', ext) + '\n'
        : `<pre${ext}><code>${esc(bodyOf(t))}</code></pre>\n`;
      continue;
    }
    if (resolvable(t)) resolveToken(ctx, t);
    if (t.block && t.type !== 'inline') dataPrefix(t);
    if (t.type === 'div_open') {
      const num = groups.get(t);
      if (num) {
        const head = new state.Token('html_block', '', 0);
        head.content = `<span class="example-number">(${num})</span>\n`;
        out.push(head);
      }
    }
    if (t.type === 'inline' && t.children) {
      const ch = t.children;
      for (let i = 0; i < ch.length; i++) {
        const c = ch[i];
        if (c.type === 'span_open') { resolveToken(ctx, c); dataPrefix(c); }
        else if (c.type === 'link_open') {
          dataPrefix(c);
          const href = c.attrGet('href') || '';
          if (href.startsWith('#') && numbers[href.slice(1)] !== undefined) {
            let j = i + 1;
            while (j < ch.length && ch[j].type !== 'link_close') j++;
            const text = new state.Token('text', '', 0);
            text.content = `(${numbers[href.slice(1)]})`;
            ch.splice(i + 1, j - i - 1, text);
          }
        } else if (c.type === 'image' || c.type === 'code_inline') dataPrefix(c);
      }
    }
  }
  state.tokens = out;
}

function frontMatterRule(state: StateCore): void {
  const src = stripBom(state.src);
  state.src = src;
  const { meta, body, lines } = splitFrontMatter(src);
  if (!meta) { (state.env as any).fwmd = { ws: {}, offset: 0 }; return; }
  state.src = body;
  (state.env as any).fwmd = readMeta(meta, lines);
}

// Pandoc reads `]{...}` and `){...}` as attributes only when the body is well formed: tokens of
// `#id`, `.class` or `key=value` (value non-empty, bare or quoted). Otherwise the text stays literal.
// The bracketed span rule takes any braces after `]` or `)`, so a malformed block is hidden from it
// by swapping its `{` for a private-use character of the same length, which is swapped back afterwards.
const HIDDEN = '\uE000';
function hideMalformedAttrs(state: StateCore): void {
  let close = -1; // the next `}`, kept so that many `{` cost one search
  state.src = state.src.replace(/([\])])\{/g, (m: string, c: string, at: number, src: string) => {
    if (close >= 0 && close < at) close = -1;
    if (close < 0) close = src.indexOf('}', at);
    if (close < 0) close = src.length;
    // with no `}` left it is text too: unhidden, markdown-it-bracketed-spans takes the brackets away
    return close < src.length && blockAt(src, at + 1) ? m : c + HIDDEN;
  });
}
function restoreHidden(state: StateCore): void {
  const shown = (s: string) => s.split(HIDDEN).join('{');
  const fix = (t: Token) => {
    t.content = shown(t.content);
    // a `]{` or `){` in a quoted value was read with the block it stands in
    for (const a of t.attrs || []) if (typeof a[1] === 'string') a[1] = shown(a[1]);
    const raw = (t.meta as { fwmdRaw?: string[] } | null)?.fwmdRaw;
    if (raw) t.meta = { ...t.meta, fwmdRaw: raw.map(shown) };
    t.children?.forEach(fix);
  };
  state.tokens.forEach(fix);
}

/** The FWMD syntax (attrs, spans, divs, front matter) without the rendering rule. check() uses this alone. */
export function fwmdSyntax(md: MarkdownIt): void {
  md.use(bracketedSpans);
  attrSyntax(md);
  md.block.ruler.before('fence', 'fwmd_div', divRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.block.ruler.before('paragraph', 'fwmd_hidden_openers', hiddenOpenersRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.core.ruler.before('normalize', 'fwmd_front_matter', frontMatterRule);
  md.core.ruler.before('block', 'fwmd_hide_malformed', hideMalformedAttrs);
  md.core.ruler.after('fwmd_attrs', 'fwmd_restore', restoreHidden);
}

export default function fwmd(md: MarkdownIt): void {
  fwmdSyntax(md);
  noteSyntax(md);
  md.core.ruler.after('fwmd_nested_notes', 'fwmd', fwmdCore);
}
