// markdown-it-fwmd: FieldWorks Markdown on top of markdown-it-attrs and
// markdown-it-bracketed-spans. Same output as filters/fwmd.lua; rules in spec/fwmd.md.
import type MarkdownIt from 'markdown-it';
import attrs from 'markdown-it-attrs';
import bracketedSpans from 'markdown-it-bracketed-spans';
import { Meta, splitFrontMatter } from './yaml.js';
type StateBlock = MarkdownIt.StateBlock;
type StateCore = MarkdownIt.StateCore;
type Token = MarkdownIt.Token;
import { Gloss, Tier, parseGloss, validTag } from './gloss.js';
import { WsProps, resolveWs, wsEntries } from './ws.js';
import { validAttrBody } from './locate.js';

export interface Ctx {
  vernacular?: string;
  analysis?: string;
  version?: string;
  offset: number; // front matter lines before the body
  ws: { [lowerTag: string]: WsProps };
}

function resolveDirFont(ctx: Ctx, tag: string): { dir?: string; font?: string } {
  const r = resolveWs(ctx.ws, tag);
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
function tierTag(ctx: Ctx, t: Tier): string | undefined {
  if (t.invalid) return undefined;
  return t.tag || ctx[FALLBACK[t.marker]];
}

// kind 'top' is a numbered example (label "1"); 'member' is a lettered member of an .example group (label "a").
function glossHtml(ctx: Ctx, g: Gloss, id: string | null, label: string, kind: 'top' | 'member', ext = ''): string {
  const out: string[] = [];
  const idAttr = (id ? ` id="${esc(id)}"` : '') + ext;
  if (kind === 'member') {
    out.push(`<div class="example-member"${idAttr}>`);
    out.push(`<span class="example-letter">${label}.</span>`);
  } else {
    out.push(`<div class="example"${idAttr}>`);
    out.push(`<span class="example-number">(${label})</span>`);
  }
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

const OPEN = /^(:{3,})\s*(?:\{(.*)\}|([^\s{}]+))\s*$/;
const CLOSE = /^:{3,}\s*$/;

function parseAttrBody(body: string): [string, string][] {
  const out: [string, string][] = [];
  const classes: string[] = [];
  const re = /(?:#([^\s}]+))|(?:\.([^\s}]+))|(?:([^\s=}]+)=(?:"([^"]*)"|(\S+)))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m[1]) out.push(['id', m[1]]);
    else if (m[2]) classes.push(m[2]);
    else out.push([m[3], m[4] !== undefined ? m[4] : m[5]]);
  }
  if (classes.length) out.unshift(['class', classes.join(' ')]);
  return out;
}

function lineText(state: StateBlock, line: number): string {
  return state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
}

function divRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const m = OPEN.exec(lineText(state, startLine));
  if (!m) return false;
  let depth = 1;
  let line = startLine + 1;
  for (; line < endLine; line++) {
    const t = lineText(state, line);
    if (CLOSE.test(t)) { if (--depth === 0) break; }
    else if (OPEN.test(t)) depth++;
  }
  if (line >= endLine && depth > 0) return false; // unclosed: not a div
  if (silent) return true;
  const open = state.push('div_open', 'div', 1);
  open.block = true;
  open.map = [startLine, line + 1];
  const attrsList = m[2] !== undefined ? parseAttrBody(m[2]) : [['class', m[3]] as [string, string]];
  for (const [k, v] of attrsList) open.attrSet(k, v);
  const oldParent = state.parentType;
  const oldLine = state.lineMax;
  (state as any).parentType = 'div';
  state.lineMax = line;
  state.md.block.tokenize(state, startLine + 1, line);
  state.lineMax = oldLine;
  (state as any).parentType = oldParent;
  const close = state.push('div_close', 'div', -1);
  close.block = true;
  state.line = line + 1;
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

function resolveToken(ctx: Ctx, tok: Token): void {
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

// Extension attributes of a gloss fence (all but id and class) as data-* HTML attributes, sorted by name.
function extAttrs(t: Token): string {
  return (t.attrs || [])
    .filter((a) => a[0] !== 'id' && a[0] !== 'class')
    .map((a): [string, string] => [a[0].startsWith('data-') || a[0].startsWith('aria-') ? a[0] : 'data-' + a[0], a[1]])
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .map(([k, v]) => ` ${k}="${esc(v)}"`)
    .join('');
}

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
  const tokens = state.tokens;
  const numbers: { [id: string]: string } = {};
  const slots = new Map<Token, Slot>();
  const groups = new Map<Token, string>();
  const bodyOf = (t: Token) => t.content.replace(/\n$/, '');
  let n = 0;

  // pass 1: number examples in document order. An invalid gloss takes no number.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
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
  }

  // pass 2: render
  const out: Token[] = [];
  for (const t of tokens) {
    out.push(t);
    const slot = slots.get(t);
    if (slot) {
      const id = t.attrGet('id');
      const ext = extAttrs(t);
      t.type = 'html_block';
      t.tag = '';
      t.attrs = null;
      t.info = '';
      t.content = slot.gloss
        ? glossHtml(ctx, slot.gloss, id, slot.member ? slot.letter! : slot.label!, slot.member ? 'member' : 'top', ext) + '\n'
        : `<pre class="gloss-invalid"${id ? ` id="${esc(id)}"` : ''}${ext}><code>${esc(bodyOf(t))}</code></pre>\n`;
      continue;
    }
    if (t.type === 'div_open') {
      resolveToken(ctx, t);
      dataPrefix(t);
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
        } else if (c.type === 'image') dataPrefix(c);
      }
    }
  }
  state.tokens = out;
}

function frontMatterRule(state: StateCore): void {
  const { meta, body, lines } = splitFrontMatter(state.src);
  if (!meta) { (state.env as any).fwmd = { ws: {}, offset: 0 }; return; }
  state.src = body;
  (state.env as any).fwmd = readMeta(meta, lines);
}

// Pandoc reads `]{...}` and `){...}` as attributes only when the body is well formed: tokens of
// `#id`, `.class` or `key=value` (value non-empty, bare or quoted). Otherwise the text stays literal.
// markdown-it-attrs is more lenient (bare keys, empty values), so a malformed block is hidden from it
// by swapping its `{` for a private-use character of the same length, which is swapped back afterwards.
const HIDDEN = '\uE000';
function hideMalformedAttrs(state: StateCore): void {
  state.src = state.src.replace(/([\])])\{([^}\n]*)\}/g, (m, c, body) => (validAttrBody(body) ? m : c + HIDDEN + body + '}'));
}
function restoreHidden(state: StateCore): void {
  const fix = (t: Token) => {
    if (t.content.includes(HIDDEN)) t.content = t.content.split(HIDDEN).join('{');
    t.children?.forEach(fix);
  };
  state.tokens.forEach(fix);
}

/** The FWMD syntax (attrs, spans, divs, front matter) without the rendering rule. check() uses this alone. */
export function fwmdSyntax(md: MarkdownIt): void {
  md.use(attrs).use(bracketedSpans);
  md.block.ruler.before('fence', 'fwmd_div', divRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.core.ruler.before('normalize', 'fwmd_front_matter', frontMatterRule);
  md.core.ruler.before('block', 'fwmd_hide_malformed', hideMalformedAttrs);
  md.core.ruler.after('curly_attributes', 'fwmd_restore', restoreHidden);
}

export default function fwmd(md: MarkdownIt): void {
  fwmdSyntax(md);
  md.core.ruler.after('fwmd_restore', 'fwmd', fwmdCore);
}
