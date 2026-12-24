// The `{...}` blocks of FWMD, read as Pandoc's commonmark_x reads them (spec R-L1-18 to R-L1-25): a line of its own
// marks the block below; a block in text belongs to the element, word or space just before it.
import type MarkdownIt from 'markdown-it';
import { AttrPair, attrBlocks, blockAt, lineBlocks } from './locate.js';

type StateBlock = MarkdownIt.StateBlock;
type StateCore = MarkdownIt.StateCore;
// not MarkdownIt.Token: that namespace does not exist in the ESM types a consumer compiles against
type Token = ReturnType<MarkdownIt['parse']>[number];

/** `token.meta.fwmdRaw`: the blocks written in the text that gave a token attributes, as written. */
function noteRaw(t: Token, raw: string): void {
  t.meta = { ...t.meta, fwmdRaw: [...(t.meta?.fwmdRaw || []), raw] };
}

/** `token.meta` of a block that lines above give attributes: the body line ranges of those lines, nearest last. */
export interface LineMarks { fwmdLines: [number, number][] }

// Adds attribute blocks written before what the token already has (a heading's or fence's own, a link's href):
// all classes are kept, the first id wins, and for any other key the later value wins, so the token's own does.
function addAttrs(t: Token, pairs: AttrPair[]): void {
  if (!pairs.length) return;
  const own = new Map((t.attrs || []) as AttrPair[]);
  const added = new Map<string, string>();
  const classes: string[] = [];
  for (const [k, v] of pairs) {
    if (k === 'class') {
      classes.push(v);
      added.set(k, ''); // keeps the place where classes were first written
    } else if (k !== 'id' || !added.has(k)) added.set(k, v);
  }
  if (classes.length) added.set('class', [...new Set([...classes, ...(own.get('class')?.split(' ') || [])])].join(' '));
  const out = new Map(own);
  for (const [k, v] of added) if (k === 'class' || k === 'id' || !own.has(k)) out.set(k, v);
  t.attrs = [...out];
}

// ---- a line of attributes -----------------------------------------------------------------

export const lineText = (state: StateBlock, line: number): string =>
  state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);

/**
 * The block rule. Lines of only `{...}` that touch each other become one `fwmd_attr_line` token, whose content is
 * those lines and which renders as nothing. They cannot interrupt a paragraph of their own container; a line
 * outside the container (less indented than the list item, without the quote's `>`) ends it.
 */
function attrLineRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  if (!lineBlocks(lineText(state, startLine))) return false;
  // Directly under a link reference definition the line is paragraph text, as Pandoc reads it.
  const prior = state.tokens[state.tokens.length - 1];
  // When nothing follows, that paragraph is empty, and Pandoc drops it.
  const lost = prior?.type === 'fwmd_refdef' && prior.map![1] === startLine && !prior.meta.footnote;
  if (!silent && lost && startLine + 1 < endLine && !state.isEmpty(startLine + 1)) return false;
  if (silent) return (state.parentType as string) !== 'paragraph' || state.sCount[startLine] < state.blkIndent;
  const lines: string[] = [];
  const pairs: AttrPair[] = [];
  let line = startLine;
  for (; line < endLine && state.sCount[line] >= state.blkIndent && state.sCount[line] - state.blkIndent < 4; line++) {
    const found = lineBlocks(lineText(state, line));
    if (!found) break;
    lines.push(lineText(state, line).trimEnd());
    for (const pair of found) pairs.push(pair);
  }
  if (!lines.length) return false;
  const t = state.push('fwmd_attr_line', '', 0);
  t.block = true;
  t.map = [startLine, line];
  t.content = lines.join('\n');
  t.meta = { pairs: lost ? [] : pairs };
  state.line = line;
  return true;
}

type Ruler<T> = { __rules__: { name: string; fn: T }[] };
export const ruleOf = <T>(ruler: unknown, name: string): T => (ruler as Ruler<T>).__rules__.find((r) => r.name === name)!.fn;

// `[d]{.x}` is a span, as Pandoc reads it, also when `d` is a link label: the link and picture rules leave such
// brackets to the span rule, and the `!` before them stays text. `bracket` is where the rule's `[` stands.
function spanBeforeLabel(md: MarkdownIt, name: 'link' | 'image', bracket: number): void {
  const read = ruleOf<Parameters<typeof md.inline.ruler.at>[1]>(md.inline.ruler, name);
  md.inline.ruler.at(name, (state, silent) => {
    const at = state.pos + bracket;
    // with no definitions no label is a link, and the label need not be found twice
    if (state.env.references && state.src.charCodeAt(at) === 0x5b && (!bracket || state.src.charCodeAt(state.pos) === 0x21)) {
      const after = state.md.helpers.parseLinkLabel(state, at, false) + 1;
      if (after > 0 && after < state.posMax && state.src.charCodeAt(after) === 0x7b && blockAt(state.src, after)) return false;
    }
    return read(state, silent);
  });
}

// markdown-it-bracketed-spans writes tokens also when it is only asked what stands at a `[`, as the label of an outer
// bracket is looked for: a code span there was then read twice, the second time as Markdown (#107). It also takes any
// braces after `]`; Pandoc reads them as attributes only when they are well formed, else the brackets are text too.
function quietSpans(md: MarkdownIt): void {
  const read = ruleOf<Parameters<typeof md.inline.ruler.at>[1]>(md.inline.ruler, 'bracketed-spans');
  md.inline.ruler.at('bracketed-spans', (state, silent) => {
    if (silent || state.src.charCodeAt(state.pos) !== 0x5b) return false;
    const after = state.md.helpers.parseLinkLabel(state, state.pos, false) + 1;
    if (after > 0 && after < state.posMax && state.src.charCodeAt(after) === 0x7b && !blockAt(state.src, after)) return false;
    return read(state, silent);
  });
}

// markdown-it remembers where runs of backticks of other lengths stand, but not the run that closed a code span. Read
// again, as a label is, after a later backtick found no closer, that code span was read as Markdown (#107).
function keepClosers(md: MarkdownIt): void {
  const read = ruleOf<Parameters<typeof md.inline.ruler.at>[1]>(md.inline.ruler, 'backticks');
  md.inline.ruler.at('backticks', (state, silent) => {
    const start = state.pos;
    if (!read(state, silent)) return false;
    let length = 1;
    while (state.src.charCodeAt(start + length) === 0x60) length++;
    if (state.pos > start + length) { // closed
      const known = (state as unknown as { backticks: { [length: number]: number } }).backticks;
      known[length] = Math.max(known[length] || 0, state.pos - length);
    }
    return true;
  });
}

// A link reference definition leaves no token, but it can lose the attributes of a line: note where each is.
function noteDefinitions(md: MarkdownIt): void {
  const read = ruleOf<Parameters<typeof md.block.ruler.at>[1]>(md.block.ruler, 'reference');
  md.block.ruler.at('reference', (state, startLine, endLine, silent) => {
    if (!read(state, startLine, endLine, silent)) return false;
    if (!silent) {
      // a footnote definition directly above a line of attributes does not lose them
    const footnote = /^\[\^/.test(state.src.slice(state.bMarks[startLine] + state.tShift[startLine]));
    const t = state.push('fwmd_refdef', '', 0);
      t.map = [startLine, state.line];
      t.meta = { footnote, blankAfter: state.line < state.lineMax && state.isEmpty(state.line) };
    }
    return true;
  });
}

/**
 * Gives each block the attributes of the lines above it. It is not a core rule: the editor keeps the lines apart
 * from the blocks, so the renderer, check() and the text reader call it themselves.
 */
export function applyAttrLines(tokens: Token[]): void {
  let pending: { pairs: AttrPair[]; lines: [number, number] } | undefined;
  const give = (t: Token, from: NonNullable<typeof pending>) => {
    if (t.hidden) return; // the paragraph of a tight list item takes none
    addAttrs(t, from.pairs);
    const meta = (t.meta || {}) as Partial<LineMarks>;
    t.meta = { ...meta, fwmdLines: [from.lines, ...(meta.fwmdLines || [])] };
  };
  // the attributes each open list item gives every one of its own blocks
  const items: { level: number; from: NonNullable<typeof pending> }[] = [];
  for (const t of tokens) {
    if (t.type === 'fwmd_refdef' || t.type === 'fwmd_note_open') continue;
    if (t.type === 'fwmd_attr_line') {
      pending = t.meta.lost ? undefined : { pairs: t.meta.pairs, lines: t.map! };
    } else if (t.nesting === -1) {
      if (t.type === 'list_item_close' && items.length && items[items.length - 1].level === t.level) items.pop();
    } else if (t.type === 'list_item_open') {
      // a line that ends an item marks every block of the next one
      if (pending) items.push({ level: t.level, from: pending });
      pending = undefined;
    } else if (t.type !== 'inline') {
      const item = items[items.length - 1];
      const own = pending;
      pending = undefined;
      if (t.type === 'html_block') continue; // the HTML takes them
      if (own) give(t, own);
      if (item && t.level === item.level + 1) give(t, item.from);
    }
  }
}

// ---- blocks in text ------------------------------------------------------------------------

/** What an inline text token knows of its place, for runs.ts (positions.ts). */
interface Placed extends Token { seg?: number[] }

// The segments of content[from, to), from those of the whole content.
function sliceSegments(seg: number[], from: number, to: number): number[] {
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

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
// Where the word that ends `text` starts; its last character, or run of backticks, when no word does. Read from the end: a `$` pattern
// takes quadratic time on a long word followed by punctuation.
function wordStart(text: string): number {
  let at = text.length;
  while (at > 0 && text[at - 1] === '`') at--;
  if (at < text.length) return at;
  while (at > 0) {
    const size = /[\uDC00-\uDFFF]/.test(text[at - 1]) && at > 1 ? 2 : 1;
    if (!WORD_CHAR.test(text.slice(at - size, at))) return at < text.length ? at : at - size;
    at -= size;
  }
  return 0;
}
const WRAPPED = new Set(['em_close', 'strong_close', 's_close']);

function textPiece(state: StateCore, of: Placed, from: number, to: number): Token {
  const t = new state.Token('text', '', 0) as Placed;
  t.content = of.content.slice(from, to);
  t.level = of.level;
  if (of.seg) t.seg = sliceSegments(of.seg, from, to);
  return t;
}

// A span around out[from..], with the attributes of the block `raw` that follows it.
function wrap(state: StateCore, out: Token[], from: number, pairs: AttrPair[], raw: string): void {
  const level = out[from].level;
  const open = new state.Token('span_open', 'span', 1);
  const close = new state.Token('span_close', 'span', -1);
  open.level = close.level = level;
  open.meta = { fwmdBlock: raw };
  addAttrs(open, pairs);
  for (let i = from; i < out.length; i++) out[i].level++;
  out.splice(from, 0, open);
  out.push(close);
}

// Gives the attribute blocks to what ends `out`. False when it takes none and they stay as text.
function attach(state: StateCore, out: Token[], pairs: AttrPair[], raw: string): boolean {
  let i = out.length - 1;
  while (i >= 0 && out[i].type === 'text' && !out[i].content) i--;
  const last = out[i];
  if (!last || last.nesting === 1) {
    // nothing before them: the braces render as nothing, and the token keeps them for a reader that writes the text back
    const dropped = new state.Token('fwmd_dropped', '', 0);
    dropped.hidden = true;
    dropped.level = last ? last.level + 1 : 0;
    dropped.meta = { raw };
    out.push(dropped);
    return true;
  }
  if (last.type === 'html_inline') return false;
  if (last.type === 'image' || last.type === 'code_inline') {
    addAttrs(last, pairs);
    noteRaw(last, raw);
    return true;
  }
  if (last.type === 'softbreak' || last.type === 'hardbreak' || last.type === 'fwmd_note_ref') {
    wrap(state, out, i, pairs, raw);
    noteRaw(out[i], raw);
    return true;
  }
  if (last.type === 'text' || last.type === 'text_special') {
    const content = last.content;
    const spaced = content.trimEnd().length; // not a `$` pattern: see wordStart
    const from = spaced < content.length ? spaced : wordStart(content);
    const tail = textPiece(state, last, from, content.length);
    const after = out.splice(i);
    if (from) out.push(textPiece(state, last, 0, from));
    out.push(tail, ...after.slice(1));
    const at = out.indexOf(tail);
    wrap(state, out, at, pairs, raw);
    noteRaw(out[at], raw);
    return true;
  }
  // a closing token: find the one that opened it
  let open = i - 1;
  while (open >= 0 && !(out[open].nesting === 1 && out[open].level === last.level)) open--;
  if (open < 0) return false;
  if (WRAPPED.has(last.type)) {
    wrap(state, out, open, pairs, raw);
    noteRaw(out[open], raw);
  } else {
    addAttrs(out[open], pairs); // a span or a link
    // a wrapper span keeps every block written after it
    if (out[open].meta?.fwmdBlock) out[open].meta = { ...out[open].meta, fwmdBlock: out[open].meta.fwmdBlock + raw };
    noteRaw(out[open], raw);
  }
  return true;
}

function inlineAttrs(state: StateCore, children: Token[]): Token[] {
  const out: Token[] = [];
  for (const child of children as Placed[]) {
    if (child.type !== 'text' || !child.content.includes('{')) {
      out.push(child);
      continue;
    }
    const content = child.content;
    let from = 0;
    for (let at = content.indexOf('{'); at >= 0; at = content.indexOf('{', at + 1)) {
      const found = attrBlocks(content, at);
      if (!found) continue;
      if (at > from) out.push(textPiece(state, child, from, at));
      from = attach(state, out, found.pairs, content.slice(at, found.end)) ? found.end : at;
      at = found.end - 1;
    }
    if (!from) out.push(child);
    else if (from < content.length) out.push(textPiece(state, child, from, content.length));
  }
  return out;
}

// A heading's own attributes: the blocks at the end of its text, after a space.
function headingAttrs(state: StateCore, heading: Token, inline: Token): void {
  const children = inline.children!;
  let i = children.length - 1;
  while (i >= 0 && children[i].type === 'text' && !children[i].content) i--;
  const last = children[i] as Placed | undefined;
  if (!last || last.type !== 'text' || !last.content.endsWith('}')) return;
  for (let at = last.content.indexOf('{'); at >= 0; at = last.content.indexOf('{', at + 1)) {
    if (!/\s/.test(last.content.charAt(at - 1))) continue;
    const found = attrBlocks(last.content, at);
    if (!found) continue;
    if (found.end !== last.content.length) {
      at = found.end - 1; // a start within these blocks ends where they do
      continue;
    }
    addAttrs(heading, found.pairs);
    noteRaw(heading, last.content.slice(at));
    children[i] = textPiece(state, last, 0, last.content.slice(0, at).trimEnd().length);
    return;
  }
}

// The attributes at the end of a fence's opening line.
function fenceAttrs(t: Token): void {
  const info = t.info.trimEnd();
  if (!info.endsWith('}')) return;
  for (let at = info.indexOf('{'); at >= 0; at = info.indexOf('{', at + 1)) {
    const found = attrBlocks(info, at);
    if (!found) continue;
    if (found.end !== info.length) {
      at = found.end - 1;
      continue;
    }
    // Pandoc takes backslash escapes out of a fence line, not out of a span
    addAttrs(t, found.pairs.map(([k, v]): AttrPair => [k, v.replace(/\\([!-/:-@[-`{-~])/g, '$1')]));
    t.info = info.slice(0, at).trimEnd();
    return;
  }
}

// A definition with a blank line after it, found between a line of attributes and the block, takes the line's
// attributes. The line is marked, so that the renderer and the editor agree on it.
export function markLostLines(tokens: Token[]): void {
  let line: Token | undefined;
  for (const t of tokens) {
    if (t.type === 'fwmd_attr_line') line = t;
    else if (t.type === 'fwmd_refdef') {
      if (line && t.meta.blankAfter) line.meta.lost = true;
    } else if (t.type === 'fwmd_note_open') {
      // a footnote definition takes what the line says
      if (line) line.meta.lost = true;
      line = undefined;
    } else if (t.nesting !== -1 && t.type !== 'inline') line = undefined;
  }
}

function textAttrs(state: StateCore): void {
  const tokens = state.tokens;
  markLostLines(tokens);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'fence') {
      fenceAttrs(t);
      // as Pandoc reads it, the first word of a fence is its class, so ```` ```gloss ```` is a gloss too
      if (state.md.utils.unescapeAll(t.info).trim().split(/\s+/)[0] === 'gloss') addAttrs(t, [['class', 'gloss']]);
    }
    else if (t.type === 'inline' && t.children && t.content.includes('{')) {
      if (tokens[i - 1]?.type === 'heading_open') headingAttrs(state, tokens[i - 1], t);
      t.children = inlineAttrs(state, t.children);
    }
  }
}

// markdown-it writes a fence's attributes on <code>; Pandoc puts them on <pre>.
function attrsOnPre(md: MarkdownIt): void {
  const fence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const attrs = token.attrs;
    if (!attrs) return fence(tokens, idx, options, env, self);
    token.attrs = null;
    const html = fence(tokens, idx, options, env, self);
    token.attrs = attrs;
    return html.replace(/^<pre(?=[ >])/, () => `<pre${self.renderAttrs(token)}`);
  };
}

// The children of headings, whose attributes stand at the end of the line after a space.
const headings = new WeakSet<Token[]>();

// What attributes can stand directly after: a span, link, picture, code span, emphasis or another block.
const ATTRIBUTED = /[\])`*_~>}]/;

// A `{...}` that may give attributes is read whole, so that nothing in a quoted value is read as Markdown. It stays
// text until inlineAttrs() knows what stands before it.
function bracesRule(state: MarkdownIt.StateInline, silent: boolean): boolean {
  if (state.src.charCodeAt(state.pos) !== 0x7b) return false;
  const block = blockAt(state.src, state.pos);
  if (!block || block.close > state.posMax) return false;
  const before = state.src.charAt(state.pos - 1);
  const ends = headings.has(state.tokens) && /\s/.test(before) && !!attrBlocks(state.src.trimEnd(), state.pos);
  if (!ATTRIBUTED.test(before) && !ends) return false;
  if (!silent) state.pending += state.src.slice(state.pos, block.close);
  state.pos = block.close;
  return true;
}

export function attrSyntax(md: MarkdownIt): void {
  md.inline.ruler.after('text', 'fwmd_braces', bracesRule);
  quietSpans(md);
  keepClosers(md);
  spanBeforeLabel(md, 'link', 0);
  spanBeforeLabel(md, 'image', 1);
  md.core.ruler.before('inline', 'fwmd_headings', (state) => {
    for (let i = 1; i < state.tokens.length; i++) {
      const t = state.tokens[i];
      if (t.type === 'inline' && state.tokens[i - 1].type === 'heading_open') headings.add((t.children ||= []));
    }
  });
  md.block.ruler.before('table', 'fwmd_attr_line', attrLineRule, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  noteDefinitions(md);
  md.core.ruler.after('inline', 'fwmd_attrs', textAttrs);
  md.renderer.rules.fwmd_attr_line = md.renderer.rules.fwmd_refdef = () => '';
  attrsOnPre(md);
}
