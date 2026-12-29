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
import { HIDDEN, apVisible, validJudgement } from './gloss-tiers.js';
import { WsProps, canonicalizeBcp47, resolveWs, wsEntries } from './ws.js';
import { attrBlocks, blockAt } from './locate.js';
import { applyAttrLines, attrSyntax, lineText, ruleOf } from './attrs.js';
import { NoteRef, keepLineEnds, noteSection, noteSyntax, takeNotes } from './notes.js';

export interface Ctx {
  vernacular?: string;
  analysis?: string;
  version?: string;
  offset: number; // front matter lines before the body
  ws: { [lowerTag: string]: WsProps };
  hostWs?: { [lowerTag: string]: WsProps }; // entries a host adds, below front matter
}

export interface FwmdOptions {
  /** Host-supplied writing-system entries, below front matter (ADR 0005). Keys match case-insensitively. */
  hostWs?: { [tag: string]: WsProps };
  /**
   * Prefix added to rendered heading, gloss example, and `.example` group `id` attributes (and `#id` links
   * targeting them) and footnote IDs/hrefs (`fnN`, `fnrefN`, `footnotes`) so multiple documents can share one page.
   */
  idPrefix?: string;
  /**
   * Rewrites link destinations (`href`) at render time. Return a string to replace `href`,
   * or `undefined` to leave it unchanged. Values rejected by `md.validateLink()` (such as `javascript:`)
   * are ignored. `attrs` holds the resolved link attributes.
   */
  rewriteLink?: (href: string, attrs: Record<string, string>) => string | undefined;
  /**
   * When true, writes BCP-47 tags in canonical case (RFC 5646) in rendered `lang` attributes on resolved
   * elements (spans, divs, links, resolved blocks, and glosses). Defaults to false, keeping tags as written (spec R-L1-11).
   */
  canonicalizeLang?: boolean;
}

/** Optional per-render overrides on markdown-it's `env`. */
export interface FwmdEnv {
  fwmd?: Partial<Ctx>;
  fwmdOptions?: FwmdOptions;
}

const pluginOptions = new WeakMap<MarkdownIt, FwmdOptions>();

export function normalizeWsMap(map?: { [tag: string]: WsProps }): { [lowerTag: string]: WsProps } | undefined {
  if (!map) return undefined;
  const out: { [lowerTag: string]: WsProps } = {};
  for (const [k, v] of Object.entries(map)) out[k.toLowerCase()] = v;
  return out;
}

function effectiveOptions(state: StateCore): FwmdOptions {
  const base = pluginOptions.get(state.md);
  const over = (state.env as FwmdEnv | undefined)?.fwmdOptions;
  if (!base) return over || {};
  if (!over) return base;
  return {
    hostWs: over.hostWs ? { ...normalizeWsMap(base.hostWs), ...normalizeWsMap(over.hostWs) } : base.hostWs,
    idPrefix: over.idPrefix ?? base.idPrefix,
    rewriteLink: over.rewriteLink ?? base.rewriteLink,
    canonicalizeLang: over.canonicalizeLang ?? base.canonicalizeLang,
  };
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

function langAttrs(ctx: Ctx, tag: string | null | undefined, canonicalizeLang = false): string {
  if (!tag) return '';
  const { dir, font } = resolveDirFont(ctx, tag);
  const outTag = canonicalizeLang ? canonicalizeBcp47(tag) : tag;
  let s = ` lang="${esc(outTag)}"`;
  if (dir) s += ` dir="${dir}"`;
  if (font) s += ` style="font-family: '${esc(cssFont(font))}'"`;
  return s;
}

const FALLBACK: { [m: string]: 'vernacular' | 'analysis' } = {
  tx: 'vernacular', mb: 'vernacular', lc: 'vernacular',
  ge: 'analysis', ps: 'analysis', wg: 'analysis', wc: 'analysis', wt: 'analysis',
  ft: 'analysis', lt: 'analysis', nt: 'analysis',
};

// The tag a tier is rendered in: its own, else the default for its type; none when the tag is invalid or non-language.
export function tierTag(ctx: Ctx, t: Tier): string | undefined {
  if (t.invalid) return undefined;
  const kind = FALLBACK[t.marker];
  return t.tag || (kind ? ctx[kind] : undefined);
}

const PHRASE = new Set(['ft', 'lt', 'nt']);

// kind 'top' is a numbered example (label "1"); 'member' is a lettered member of an .example group (label "a").
function glossHtml(
  ctx: Ctx,
  g: Gloss,
  label: string,
  kind: 'top' | 'member',
  ext: string,
  canonicalizeLang = false,
  judgement?: string,
): string {
  const out: string[] = [];
  out.push(`<div${ext}>`);
  out.push(kind === 'member' ? `<span class="example-letter">${label}.</span>` : `<span class="example-number">(${label})</span>`);
  if (judgement) {
    out.push(`<div class="gloss" data-judgement="${esc(judgement)}">`);
    out.push(`<span class="gloss-judgement">${esc(judgement)}</span>`);
  } else {
    out.push('<div class="gloss">');
  }
  let inTable = false;
  for (const t of g.tiers) {
    if (HIDDEN.has(t.marker)) continue; // not shown
    if (t.marker === 'ap' && !apVisible(g.apwords)) continue;
    const a = langAttrs(ctx, tierTag(ctx, t), canonicalizeLang);
    if (PHRASE.has(t.marker)) {
      if (inTable) {
        out.push('</table>');
        inTable = false;
      }
      out.push(`<p class="${t.marker}"${a}>${esc(t.text)}</p>`);
      continue;
    }
    if (!inTable) {
      out.push('<table class="gloss">');
      inTable = true;
    }
    let row = `<tr class="${t.marker}">`;
    if (t.marker === 'tx') {
      g.txwords.forEach((w, i) => {
        const span = g.mbwords ? Math.max(g.mbwords[i].length, 1) : 1;
        const wa = g.wawords && g.wawords[i] !== '*' ? ` data-analysis="${esc(g.wawords[i])}"` : '';
        row += `<td${span > 1 ? ` colspan="${span}"` : ''}${wa}${a}>${esc(w)}</td>`;
      });
    } else if (t.marker === 'mb') {
      let mi = 0;
      for (let wi = 0; wi < g.mbwords!.length; wi++) {
        for (const m of g.mbwords![wi]) {
          const blank = g.apwords?.[wi] === '*' && m === '*';
          let ids = '';
          if (g.ammorphs && g.ammorphs[mi] !== '*') ids += ` data-allomorph="${esc(g.ammorphs[mi])}"`;
          if (g.msmorphs && g.msmorphs[mi] !== '*') ids += ` data-msa="${esc(g.msmorphs[mi])}"`;
          if (g.snmorphs && g.snmorphs[mi] !== '*') ids += ` data-sense="${esc(g.snmorphs[mi])}"`;
          row += `<td${ids}${a}>${blank ? '' : esc(m)}</td>`;
          mi++;
        }
      }
    } else if (t.marker === 'lc') {
      let mi = 0;
      for (let wi = 0; wi < g.mbwords!.length; wi++) {
        for (let k = 0; k < g.mbwords![wi].length; k++) {
          const v = g.lcmorphs![mi++];
          const blank = g.apwords?.[wi] === '*' && v === '*';
          row += `<td${a}>${blank ? '' : esc(v)}</td>`;
        }
      }
    } else if (t.marker === 'ge' || t.marker === 'ps') {
      const words = (t.marker === 'ge' ? g.gewords : g.pswords)!;
      for (let wi = 0; wi < words.length; wi++) {
        for (const m of words[wi]) {
          const blank = g.apwords?.[wi] === '*' && m === '*';
          row += `<td${a}>${blank ? '' : esc(m)}</td>`;
        }
      }
    } else if (t.marker === 'wg' || t.marker === 'wc' || t.marker === 'wt') {
      const words = (t.marker === 'wg' ? g.wgwords : t.marker === 'wc' ? g.wcwords : g.wtwords)!;
      for (let wi = 0; wi < words.length; wi++) {
        const span = g.mbwords ? Math.max(g.mbwords[wi].length, 1) : 1;
        const v = words[wi];
        const blank = g.apwords?.[wi] === '*' && v === '*';
        const wq = t.marker === 'wt' && g.wqwords && g.wqwords[wi] !== '*' ? ` data-wt-meta="${esc(g.wqwords[wi])}"` : '';
        row += `<td${span > 1 ? ` colspan="${span}"` : ''}${wq}${a}>${blank ? '' : esc(v)}</td>`;
      }
    } else if (t.marker === 'ap') {
      for (let wi = 0; wi < g.apwords!.length; wi++) {
        const span = g.mbwords ? Math.max(g.mbwords[wi].length, 1) : 1;
        const v = g.apwords![wi];
        row += `<td${span > 1 ? ` colspan="${span}"` : ''}>${v === 'approved' || v === '*' ? '' : esc(v)}</td>`;
      }
    }
    out.push(row + '</tr>');
  }
  if (inTable) out.push('</table>');
  out.push('</div></div>');
  return out.join('\n');
}

// ---- fenced divs: `::: {attrs}` ... `:::` -------------------------------------------------

// A class word may hold the `{` of a `]{` or `){`; with no `}` in the word, that opens no block.
const OPEN = /^(:{3,})\s*(?:\{(.*)\}|([^\s{}:](?:[^\s{}]|(?<=[\])])\{)*))\s*$/;

/** `token.meta` of a `div_open`: the length of its fence, and whether its own closing line was found. */
export interface DivMeta { fence: number; closed: boolean }

// Where a div's content ends, as Pandoc reads it. A closing line closes the innermost open div whose fence is no
// longer than it, even from inside a fenced code block. A div with no closer runs to the end of its container.
// An opening line inside a code or HTML block is text. markdown-it's own rules say what stands inside a div: divRule
// parses the content, closeRule meets the closing line, and code and HTML blocks are handed an end before it.

/** A div whose content is being parsed. */
interface Open {
  len: number;
  min: number; // the shortest fence of this div and those around it
  col: number; // the block indent its content is parsed at
  quotes: number; // the block quote markers before it
  level: number; // the token level of its own blocks
  end?: number; // the closing line met, its own or that of a div around it
  own?: boolean;
  inside?: boolean; // that line was met inside a list item or another block of the content
  next?: number; // the first line past the last one asked from that closes a div
}
interface Divs {
  open: Open[]; // innermost last
  closers: number[]; // the lines that hold only `:::`, quote markers aside
  quotes: number[]; // by line, for those
  colons: number[]; // by line, the fence length of those
  found: Map<number, { end: number; closed: boolean; col: number }>; // by opening line, for a second parse
}

const CLOSER = /^[ \t>]*:{3,}[ \t]*$/;
const quoteMarks = (text: string) => text.split('>').length - 1;
const states = new WeakMap<StateBlock, Divs>();

function divsOf(state: StateBlock): Divs {
  let divs = states.get(state);
  if (!divs) {
    divs = { open: [], closers: [], quotes: [], colons: [], found: new Map() };
    const lines = state.src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!CLOSER.test(lines[i])) continue;
      divs.closers.push(i);
      divs.quotes[i] = quoteMarks(lines[i]);
      divs.colons[i] = lines[i].lastIndexOf(':') - lines[i].indexOf(':') + 1;
    }
    states.set(state, divs);
  }
  return divs;
}

// The index in `open` of the div that the line closes, or -1.
function closedBy(state: StateBlock, { open, quotes, colons: lengths }: Divs, line: number): number {
  if (!open.length || quotes[line] === undefined) return -1;
  const colons = lengths[line];
  if (colons < open[open.length - 1].min) return -1;
  for (let k = open.length - 1; k >= 0; k--) {
    const { len, col, quotes: around } = open[k];
    if (colons < len) continue;
    const rel = state.sCount[line] - col;
    if (quotes[line] === around && rel >= 0 && rel < 4) return k;
    // A closer indented less than the innermost matching div (or outside its quote) stays text, as in Pandoc.
    if (quotes[line] < around || (quotes[line] === around && rel < 0)) return -1;
  }
  return -1;
}

// The first line after `startLine` that closes a div, or `endLine`: where a code or HTML block there stops. Asked
// in document order, so one search answers until its line is passed.
function beforeCloser(state: StateBlock, startLine: number, endLine: number): number {
  const divs = states.get(state);
  const top = divs?.open[divs.open.length - 1];
  if (!top) return endLine;
  if (top.next === undefined || top.next <= startLine) {
    const { closers } = divs!;
    let low = 0;
    for (let high = closers.length; low < high; ) {
      const mid = (low + high) >> 1;
      if (closers[mid] > startLine) high = mid;
      else low = mid + 1;
    }
    while (low < closers.length && closedBy(state, divs!, closers[low]) < 0) low++;
    top.next = low < closers.length ? closers[low] : Infinity;
  }
  return Math.min(top.next, endLine);
}

// A closing line ends a paragraph, list or quote as a terminator does, and ends the content of the innermost div.
function closeRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const divs = states.get(state);
  const k = divs ? closedBy(state, divs, startLine) : -1;
  if (k < 0) return false;
  if (silent) return true;
  const top = divs!.open[divs!.open.length - 1];
  top.end = startLine;
  top.own = k === divs!.open.length - 1;
  top.inside = state.level !== top.level || state.blkIndent !== top.col;
  state.line = endLine; // every block around it up to the div is done
  return true;
}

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

function divRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const m = OPEN.exec(lineText(state, startLine));
  if (!m) return false;
  // markdown-it drops whatever is nested past maxNesting, so a deeper opener stays text.
  if (state.level >= (state.md.options as { maxNesting: number }).maxNesting * 0.8) return false;
  if (silent) return true;
  const len = m[1].length;
  const open = state.push('div_open', 'div', 1);
  open.block = true;
  const text = lineText(state, startLine);
  const attrsList = m[2] !== undefined ? attrBlocks(text, text.indexOf('{'))?.pairs || [] : [['class', m[3]] as [string, string]];
  for (const [k, v] of attrsList) {
    if (k === 'class') open.attrJoin(k, v);
    else if (k !== 'id' || open.attrGet('id') === null) open.attrSet(k, v);
  }
  const oldParent = state.parentType;
  const oldLine = state.lineMax;
  const divs = divsOf(state);
  const around = divs.open[divs.open.length - 1];
  const lineStart = state.src.lastIndexOf('\n', state.bMarks[startLine] - 1) + 1;
  const div: Open = {
    len, min: Math.min(len, around ? around.min : len), col: state.blkIndent, level: state.level,
    quotes: quoteMarks(state.src.slice(lineStart, state.bMarks[startLine] + state.tShift[startLine])),
  };
  const same = !!around && around.len === div.len && around.col === div.col && around.quotes === div.quotes;
  const tokens = state.tokens.length;
  const parse = (end: number, next?: number) => {
    (state as any).parentType = 'div';
    state.lineMax = end;
    state.line = startLine + 1;
    div.next = next; // a second parse starts above what was last asked
    state.md.block.tokenize(state, startLine + 1, end);
  };
  const known = divs.found.get(startLine);
  let end = known && known.col === state.blkIndent ? Math.min(known.end, endLine) : undefined;
  let closed = end !== undefined && known!.closed && known!.end === end;
  divs.open.push(div);
  if (end === undefined) {
    const restoreLines = keepLineEnds(state);
    parse(endLine, same ? around.next : undefined);
    end = div.end;
    closed = !!div.own;
    // A closing line inside a list item or the like left that block unended: parse again, up to the line.
    if (div.inside) {
      state.tokens.length = tokens;
      restoreLines();
      parse(end!);
    }
    divs.found.set(startLine, { end: end ?? endLine, closed, col: state.blkIndent });
  } else parse(end, same ? around.next : undefined);
  divs.open.pop();
  // With no closing line, the container ran out first (a quote or list item): what follows is not ours to skip.
  const next = end === undefined ? Math.min(state.line, endLine) : state.line < end ? state.line : closed ? end + 1 : end;
  open.meta = { fence: len, closed } satisfies DivMeta; // runs.ts: which divs are still open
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

const LIST_MARK = /(?:[-+*]|\d{1,9}[.)])[ \t]+/y;
// Whether a line holds an opener, possibly behind quote or list markers.
function hasOpener(text: string): boolean {
  if (!text.includes(':::')) return false;
  let i = 0;
  for (;;) {
    while (text[i] === ' ' || text[i] === '\t' || text[i] === '>') i++;
    LIST_MARK.lastIndex = i;
    if (!LIST_MARK.test(text)) break;
    i = LIST_MARK.lastIndex;
  }
  return OPEN.test(text.slice(i));
}

// markdown-it sets parentType to 'table' during body-row termination, though @types/markdown-it omits it from ParentType.
const inTable = (state: StateBlock): boolean => (state.parentType as string) === 'table';

function hiddenOpenersRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if ((state.md.options as { html: boolean }).html || state.sCount[startLine] - state.blkIndent >= 4) return false;
  // A table is not a paragraph: let a lone Type 7 tag terminate it when it hides a ::: opener.
  const h = htmlBlock(lineText(state, startLine), silent && !inTable(state));
  if (h < 0) return false;
  let seen = htmlSeen.get(state);
  if (!seen) {
    const openers: number[] = [];
    // Read the raw source: container rules mutate bMarks/tShift while entering quotes and lists.
    const lines = state.src.split('\n');
    for (let i = 0; i < lines.length; i++) if (hasOpener(lines[i])) openers.push(i);
    htmlSeen.set(state, (seen = { openers, none: [] }));
  }
  const lastOpener = seen.openers[seen.openers.length - 1];
  if (lastOpener === undefined || lastOpener <= startLine || startLine < (seen.none[h] || 0)) return false;
  const end = HTML_BLOCKS[h][1];
  let next = startLine + 1;
  let opener = false;
  if (!end.test(lineText(state, startLine))) {
    for (const stop = beforeCloser(state, startLine, endLine); next < stop; next++) {
      const text = lineText(state, next);
      if (state.sCount[next] < state.blkIndent && (end === BLANK_END || text !== '')) break;
      if (end.test(text)) {
        if (text !== '') next++;
        break;
      }
      if (hasOpener(text)) opener = true;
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

export function resolveToken(ctx: Ctx, tok: Token, canonicalizeLang = false): void {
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
  tok.attrSet('lang', canonicalizeLang ? canonicalizeBcp47(tag) : tag);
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
function extAttrs(t: Token, kind: string, id: string | null, skipJudgement = false): string {
  const classes = [kind, ...(t.attrGet('class') || '').split(/\s+/).filter((c) => c && c !== 'gloss')];
  return ` class="${esc(classes.join(' '))}"` + (id ? ` id="${esc(id)}"` : '') + (t.attrs || [])
    .filter((a) => a[0] !== 'id' && a[0] !== 'class' && !(skipJudgement && a[0] === 'judgement'))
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

export const hasClass = (t: Token, c: string) => (t.attrGet('class') || '').split(/\s+/).includes(c);
export const isGloss = (t: Token) => t.type === 'fence' && hasClass(t, 'gloss');

export function letter(i: number): string { // 1 -> a, 26 -> z, 27 -> aa
  let s = '';
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(97 + r) + s;
    i = (i - r - 1) / 26;
  }
  return s;
}

interface Slot { gloss: Gloss | null; label?: string; letter?: string; member: boolean }

const NOTE_ID_TOKENS = new Set(['fwmd_note_ref', 'fwmd_notes_open', 'fwmd_note_item_open', 'fwmd_note_back']);

function markNotePrefix(tokens: Token[], idPrefix: string): void {
  for (const t of tokens) {
    if (NOTE_ID_TOKENS.has(t.type)) t.meta = { ...(t.meta as object | null), idPrefix };
    if (t.children) markNotePrefix(t.children, idPrefix);
  }
}

function fwmdCore(state: StateCore): void {
  const env = state.env as FwmdEnv;
  const baseCtx: Ctx = env.fwmd && 'ws' in env.fwmd && env.fwmd.ws && env.fwmd.offset !== undefined
    ? (env.fwmd as Ctx)
    : { ws: {}, offset: 0, ...(env.fwmd?.hostWs ? { hostWs: normalizeWsMap(env.fwmd.hostWs) } : {}) };
  const opts = effectiveOptions(state);
  const { idPrefix, rewriteLink, canonicalizeLang } = opts;
  const optHostWs = normalizeWsMap(opts.hostWs);
  const ctx: Ctx = optHostWs
    ? { ...baseCtx, hostWs: baseCtx.hostWs ? { ...optHostWs, ...baseCtx.hostWs } : optHostWs }
    : baseCtx;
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

  const allTokens = main.concat(noteSection(notes.uses, state.Token));
  const prefixedIds = new Set<string>();
  if (idPrefix) {
    for (const t of allTokens) {
      if (t.type === 'heading_open' || groups.has(t)) {
        const id = t.attrGet('id');
        if (id) {
          prefixedIds.add(id);
          t.attrSet('id', idPrefix + id);
        }
      } else if (slots.has(t)) {
        const id = t.attrGet('id');
        if (id) prefixedIds.add(id);
      }
    }
    markNotePrefix(allTokens, idPrefix);
  }

  // pass 2: render
  const out: Token[] = [];
  for (const t of allTokens) {
    out.push(t);
    const slot = slots.get(t);
    if (slot) {
      const rawId = t.attrGet('id');
      const id = rawId && idPrefix ? idPrefix + rawId : rawId;
      const rawJ = t.attrGet('judgement');
      const judgement = validJudgement(rawJ) ? rawJ : undefined;
      resolveToken(ctx, t, canonicalizeLang);
      const ext = extAttrs(t, !slot.gloss ? 'gloss-invalid' : slot.member ? 'example-member' : 'example', id, !!slot.gloss || judgement === undefined);
      t.type = 'html_block';
      t.tag = '';
      t.attrs = null;
      t.info = '';
      t.content = slot.gloss
        ? glossHtml(ctx, slot.gloss, slot.member ? slot.letter! : slot.label!, slot.member ? 'member' : 'top', ext, canonicalizeLang, judgement) + '\n'
        : `<pre${ext}><code>${esc(bodyOf(t))}</code></pre>\n`;
      continue;
    }
    if (resolvable(t)) resolveToken(ctx, t, canonicalizeLang);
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
        if (c.type === 'span_open') { resolveToken(ctx, c, canonicalizeLang); dataPrefix(c); }
        else if (c.type === 'link_open') {
          resolveToken(ctx, c, canonicalizeLang);
          dataPrefix(c);
          let href = c.attrGet('href') || '';
          if (href.startsWith('#') && numbers[href.slice(1)] !== undefined) {
            const rawTarget = href.slice(1);
            if (idPrefix) {
              href = '#' + idPrefix + rawTarget;
              c.attrSet('href', href);
            }
            let j = i + 1;
            while (j < ch.length && ch[j].type !== 'link_close') j++;
            const text = new state.Token('text', '', 0);
            text.content = `(${numbers[rawTarget]})`;
            ch.splice(i + 1, j - i - 1, text);
          } else if (idPrefix && href.startsWith('#') && prefixedIds.has(href.slice(1))) {
            href = '#' + idPrefix + href.slice(1);
            c.attrSet('href', href);
          }
          if (rewriteLink) {
            const attrs: Record<string, string> = {};
            if (c.attrs) for (const [k, v] of c.attrs) attrs[k] = v;
            const next = rewriteLink(href, attrs);
            if (next !== undefined && state.md.validateLink(next)) c.attrSet('href', next);
          }
        } else if (c.type === 'image' || c.type === 'code_inline') {
          dataPrefix(c);
          if (c.children) plainText(c.children);
        }
      }
    }
  }
  state.tokens = out;
}

// markdown-it's `text_join` does not reach into a picture's text, and `alt` leaves out what is still `text_special`:
// escaped characters and character references.
function plainText(children: Token[]): void {
  for (const c of children) {
    if (c.type === 'text_special') c.type = 'text';
    if (c.children) plainText(c.children);
  }
}

function frontMatterRule(state: StateCore): void {
  const src = stripBom(state.src);
  state.src = src;
  const env = state.env as FwmdEnv;
  const callerHostWs = normalizeWsMap(env.fwmd?.hostWs);
  const { meta, body, lines } = splitFrontMatter(src);
  const ctx: Ctx = meta ? readMeta(meta, lines) : { ws: {}, offset: 0 };
  if (callerHostWs) ctx.hostWs = callerHostWs;
  if (meta) state.src = body;
  env.fwmd = ctx;
}

// markdown-it's table rule borrows blockquote's terminators, so html_block refuses Type 7 tags even though a table
// is not a paragraph. Let a lone open/close tag terminate a table (matching GFM and Pandoc).
const isTableTag = (state: StateBlock, line: number): boolean =>
  (state.md.options as { html: boolean }).html
  && inTable(state)
  && state.sCount[line] - state.blkIndent < 4
  && htmlBlock(lineText(state, line), false) === HTML_BLOCKS.length - 1;

// markdown-it's own rule, handed an end that its block cannot run past.
function endBeforeCloser(md: MarkdownIt, name: string, first: string, alt: string[]): void {
  const read = ruleOf<Parameters<typeof md.block.ruler.at>[1]>(md.block.ruler, name);
  const isHtml = name === 'html_block';
  md.block.ruler.at(name, (state, startLine, endLine, silent) => {
    const ch = state.src[state.bMarks[startLine] + state.tShift[startLine]];
    // only a line that may open the block: the search is not worth it elsewhere
    const opens = !silent && first.includes(ch);
    if (read(state, startLine, opens ? beforeCloser(state, startLine, endLine) : endLine, silent)) return true;
    return isHtml && silent && ch === '<' && isTableTag(state, startLine);
  }, { alt });
}

/** The FWMD syntax (attrs, spans, divs, front matter) without the rendering rule. check() uses this alone. */
export function fwmdSyntax(md: MarkdownIt): void {
  md.use(bracketedSpans);
  attrSyntax(md);
  md.block.ruler.before('fence', 'fwmd_div', divRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.block.ruler.before('table', 'fwmd_div_close', closeRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  endBeforeCloser(md, 'fence', '`~', ['paragraph', 'reference', 'blockquote', 'list']);
  endBeforeCloser(md, 'html_block', '<', ['paragraph', 'reference', 'blockquote']);
  md.block.ruler.before('paragraph', 'fwmd_hidden_openers', hiddenOpenersRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.core.ruler.before('normalize', 'fwmd_front_matter', frontMatterRule);
}

export default function fwmd(md: MarkdownIt, options?: FwmdOptions): void {
  if (options) pluginOptions.set(md, options);
  fwmdSyntax(md);
  noteSyntax(md);
  md.core.ruler.after('fwmd_nested_notes', 'fwmd', fwmdCore);
}
