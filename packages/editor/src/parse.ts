import MarkdownIt from 'markdown-it';
import type { Mark, MarkType, Node as PmNode } from 'prosemirror-model';
import { fwmdSyntax } from 'markdown-it-fwmd';
import { type Meta, parseFrontMatter } from 'markdown-it-fwmd/ws';
import {
  type AttrPair,
  elementAttrs,
  extractFwmdAttrs,
  mergeElementAttrs,
  pickElementAttrs,
} from './attrs.js';
import { LineIndex, computeLfLineStarts } from './lines.js';
import { keepNotes } from './notes.js';
import { fwmdSchema } from './schema.js';
import { SourceMap } from './source-map.js';

type Token = ReturnType<MarkdownIt['parse']>[number];

/**
 * A `^` or `~` the author escaped keeps its own token, which `text_join` would merge into the text: the editor shows it
 * like a bare one, which Pandoc reads as super- or subscript.
 */
function keepLiterals(md: MarkdownIt): void {
  md.core.ruler.before('text_join', 'fwmd_literal', (state) => {
    for (const block of state.tokens) {
      for (const t of block.children ?? []) if (t.type === 'text_special' && /^[\^~]$/.test(t.content)) t.type = 'fwmd_literal';
    }
  });
}

export interface BlockOrigin {
  /** Exact LF-normalized raw markdown of this block (without surrounding separators). */
  raw: string;
  /** Exact LF-normalized separator immediately preceding this block. */
  sepBefore: string;
  /** True when this is a synthetic empty paragraph for an empty/front-matter-only body. */
  syntheticEmpty?: boolean;
}

export interface InitialBlockEntry {
  node: PmNode;
  pmFrom: number;
  pmTo: number;
  mdNormFrom: number;
  mdNormTo: number;
  raw: string;
}

export interface ParsedDoc {
  ok: true;
  doc: PmNode;
  meta: Meta | null;
  origins: WeakMap<PmNode, BlockOrigin>;
  blockEntries: InitialBlockEntry[];
  trailingSep: string;
  lineIndex: LineIndex;
  hasBom: boolean;
  eol: '\n' | '\r\n';
  norm: string;
  /** The link reference definitions of the text, as markdown-it holds them. */
  references: References;
  /** The text as given. */
  text: string;
  readonly sourceMap: SourceMap;
}

export type References = Record<string, unknown>;

export interface MergeConflictError {
  ok: false;
  reason: 'merge-conflict';
  line: number;
  message: string;
}

export type ParseResult = ParsedDoc | MergeConflictError;

export const FM_RE = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const CONFLICT_OPEN_RE = /^<{7}(?:[ \t]|$)/;
const CONFLICT_SEP_RE = /^={7}[ \t]*$/;
const CONFLICT_CLOSE_RE = /^>{7}(?:[ \t]|$)/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`+|~+)[ \t]*$/;

let sharedParser: MarkdownIt | undefined;
export function getParser(): MarkdownIt {
  if (!sharedParser) {
    sharedParser = new MarkdownIt({ html: true, linkify: false }).use(fwmdSyntax).use(keepNotes).use(keepLiterals);
  }
  return sharedParser;
}

/**
 * Checks for paired Git merge conflict blocks (`<<<<<<<` … `=======` … `>>>>>>>`) at the start
 * of lines outside fenced code blocks. Returns the 1-based start line or `null`.
 */
export function detectMergeConflict(src: string): number | null {
  const clean = src.startsWith('\uFEFF') ? src.slice(1) : src;
  const lines = clean.split(/\r?\n/);
  let fenceChar: string | null = null;
  let fenceLen = 0;
  const conflictStack: { startLine: number; sawSep: boolean }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fenceChar) {
      const cm = FENCE_CLOSE_RE.exec(line);
      if (cm && cm[1][0] === fenceChar && cm[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const fm = FENCE_OPEN_RE.exec(line);
    if (fm) {
      const ch = fm[1][0];
      const info = fm[2];
      if (ch === '~' || !info.includes('`')) {
        fenceChar = ch;
        fenceLen = fm[1].length;
        continue;
      }
    }

    if (CONFLICT_OPEN_RE.test(line)) {
      conflictStack.push({ startLine: i + 1, sawSep: false });
      continue;
    }
    if (conflictStack.length > 0 && CONFLICT_SEP_RE.test(line)) {
      conflictStack[conflictStack.length - 1].sawSep = true;
      continue;
    }
    if (conflictStack.length > 0 && CONFLICT_CLOSE_RE.test(line)) {
      const top = conflictStack.pop()!;
      if (top.sawSep) {
        return top.startLine;
      }
    }
  }
  return null;
}

function buildMarkSet(stack: readonly Mark[]): readonly Mark[] {
  let set: readonly Mark[] = [];
  for (const m of stack) {
    set = m.addToSet(set);
  }
  return set;
}

/**
 * A mark carrying the attributes of its `{...}` block. `nest` records how deep it was, so that
 * it is written back in the same order: which element wraps which decides the language that
 * applies and what a viewer renders.
 */
function attributedMark(type: MarkType, attrs: Record<string, unknown>, stack: readonly Mark[]): Mark {
  return type.create({ ...attrs, nest: stack.length });
}

/** em, strong, strike or code; one inside another of the same type adds to its attributes. */
function delimiterMark(type: MarkType, pairs: AttrPair[] | null, stack: readonly Mark[]): Mark {
  const own = elementAttrs(pairs);
  const outer = [...stack].reverse().find((m) => m.type === type);
  const attrs = outer ? mergeElementAttrs(pickElementAttrs(outer.attrs), own) : own;
  return attributedMark(type, { ...attrs }, stack.filter((m) => m !== outer));
}

const EMPHASIS = new Set(['em_open', 'strong_open', 's_open']);

/**
 * The attributes after emphasis come as a span around it, as in Pandoc. The editor keeps them on the
 * emphasis itself, which is written the same way.
 */
function onEmphasis(children: readonly Token[]): Token[] {
  const out = [...children];
  for (let i = 0; i < out.length; i++) {
    const open = out[i];
    if (open.type !== 'span_open' || !open.meta?.fwmdBlock) continue;
    const first = out[i + 1];
    if (!first || !EMPHASIS.has(first.type)) continue;
    const closes = (type: string, level: number, from: number) => out.findIndex((t, j) => j > from && t.type === type && t.level === level);
    const end = closes('span_close', open.level, i);
    const last = closes(first.type.replace('open', 'close'), first.level, i + 1);
    if (last !== end - 1) continue;
    out[i + 1] = Object.assign(Object.create(Object.getPrototypeOf(first)) as Token, first, { attrs: open.attrs });
    out.splice(end, 1);
    out.splice(i, 1);
  }
  return out;
}

/** The text of `tokens` when it is all white space, else null. */
function spaceOnly(tokens: readonly Token[]): string | null {
  let text = '';
  for (const t of tokens) {
    if (t.type === 'softbreak') text += '\n';
    else if (t.type === 'text' && /^\s*$/.test(t.content)) text += t.content;
    else return null;
  }
  return text || null;
}

function parseInlineTokens(children: readonly Token[] | null): PmNode[] {
  if (!children || children.length === 0) return [];
  const out: PmNode[] = [];
  const stack: Mark[] = [];

  const tokens = onEmphasis(children);
  for (let at = 0; at < tokens.length; at++) {
    const c = tokens[at];
    switch (c.type) {
      case 'text': {
        if (c.content.length > 0) {
          out.push(fwmdSchema.text(c.content, buildMarkSet(stack)));
        }
        break;
      }
      case 'fwmd_literal': {
        out.push(fwmdSchema.text(c.content, buildMarkSet([...stack, fwmdSchema.marks.literal.create()])));
        break;
      }
      case 'softbreak': {
        out.push(fwmdSchema.text(' ', buildMarkSet(stack)));
        break;
      }
      case 'hardbreak': {
        out.push(fwmdSchema.nodes.hard_break.create(null, null, buildMarkSet(stack)));
        break;
      }
      case 'code_inline': {
        if (c.content.length > 0) {
          const code = delimiterMark(fwmdSchema.marks.code, c.attrs, stack);
          out.push(fwmdSchema.text(c.content, buildMarkSet([...stack, code])));
        }
        break;
      }
      case 'em_open': {
        stack.push(delimiterMark(fwmdSchema.marks.em, c.attrs, stack));
        break;
      }
      case 'strong_open': {
        stack.push(delimiterMark(fwmdSchema.marks.strong, c.attrs, stack));
        break;
      }
      case 's_open': {
        stack.push(delimiterMark(fwmdSchema.marks.strike, c.attrs, stack));
        break;
      }
      case 'span_open': {
        const close = c.meta?.fwmdBlock ? tokens.findIndex((t, j) => j > at && t.type === 'span_close' && t.level === c.level) : -1;
        // a `{...}` that starts a line after a hard break is around the break alone
        if (close === at + 2 && tokens[at + 1].type === 'hardbreak') {
          out.push(fwmdSchema.nodes.hard_break.create(null, null, buildMarkSet(stack)));
          out.push(fwmdSchema.nodes.attr_space.create({ raw: c.meta.fwmdBlock }, null, buildMarkSet(stack)));
          at = close;
          break;
        }
        const space = close < 0 ? null : spaceOnly(tokens.slice(at + 1, close));
        if (space !== null) {
          if (space.length > 1) out.push(fwmdSchema.text(space.slice(0, -1), buildMarkSet(stack)));
          const raw = space.slice(-1) + String(c.meta.fwmdBlock);
          out.push(fwmdSchema.nodes.attr_space.create({ raw }, null, buildMarkSet(stack)));
          at = close;
          break;
        }
        const a = extractFwmdAttrs(c.attrs, { withVia: true, withGuid: false });
        stack.push(
          attributedMark(
            fwmdSchema.marks.ws,
            { lang: a.lang, via: a.via, dir: a.dir, id: a.id, classes: a.classes, extraAttrs: a.extraAttrs, stuck: !!c.meta?.fwmdBlock },
            stack,
          ),
        );
        break;
      }
      case 'link_open': {
        const a = extractFwmdAttrs(c.attrs, { withVia: false, withGuid: true, omit: ['href', 'title'] });
        stack.push(
          attributedMark(
            fwmdSchema.marks.link,
            {
              href: c.attrGet('href') || '',
              title: c.attrGet('title'),
              id: a.id,
              classes: a.classes,
              lang: c.attrGet('lang'),
              dir: c.attrGet('dir'),
              guid: a.guid,
              extraAttrs: a.extraAttrs,
            },
            stack,
          ),
        );
        break;
      }
      case 'em_close':
      case 'strong_close':
      case 's_close':
      case 'span_close':
      case 'link_close': {
        const targetType =
          c.type === 'em_close'
            ? fwmdSchema.marks.em
            : c.type === 'strong_close'
              ? fwmdSchema.marks.strong
              : c.type === 's_close'
                ? fwmdSchema.marks.strike
                : c.type === 'span_close'
                  ? fwmdSchema.marks.ws
                  : fwmdSchema.marks.link;
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].type === targetType) {
            stack.splice(i, 1);
            break;
          }
        }
        break;
      }
      case 'image': {
        const a = extractFwmdAttrs(c.attrs, { withVia: false, withGuid: true, omit: ['src', 'alt', 'title'] });
        const alt = c.content || c.attrGet('alt') || '';
        out.push(
          fwmdSchema.nodes.image.create(
            {
              src: c.attrGet('src') || '',
              alt,
              title: c.attrGet('title'),
              id: a.id,
              classes: a.classes,
              lang: c.attrGet('lang'),
              dir: c.attrGet('dir'),
              guid: a.guid,
              extraAttrs: a.extraAttrs,
            },
            null,
            buildMarkSet(stack),
          ),
        );
        break;
      }
      case 'fwmd_note_ref': {
        out.push(fwmdSchema.nodes.note_ref.create({ raw: c.content }, null, buildMarkSet(stack)));
        break;
      }
      case 'fwmd_dropped': {
        out.push(fwmdSchema.nodes.attr_space.create({ raw: c.meta.raw }, null, buildMarkSet(stack)));
        break;
      }
      case 'html_inline': {
        out.push(fwmdSchema.nodes.raw_html_inline.create({ raw: c.content }, null, buildMarkSet(stack)));
        break;
      }
      default: {
        if (c.content && c.content.length > 0) {
          out.push(fwmdSchema.text(c.content, buildMarkSet(stack)));
        }
        break;
      }
    }
  }

  return out;
}

function hasClass(t: Token, cls: string): boolean {
  const c = t.attrGet('class');
  return !!c && c.split(/\s+/).includes(cls);
}

interface TokenCursor {
  tokens: readonly Token[];
  idx: number;
  body: string;
  bodyLineStarts: readonly number[];
}

function readDivFence(cur: TokenCursor, tok: Token): string {
  if (!tok.map) return ':::';
  const start = cur.bodyLineStarts[tok.map[0]];
  if (start === undefined) return ':::';
  const nl = cur.body.indexOf('\n', start);
  const line = nl < 0 ? cur.body.slice(start) : cur.body.slice(start, nl);
  const m = /^\s*(:{3,})/.exec(line);
  return m ? m[1] : ':::';
}

function parseContainerChildren(cur: TokenCursor, closeType: string): PmNode[] {
  const children: PmNode[] = [];
  while (cur.idx < cur.tokens.length) {
    const t = cur.tokens[cur.idx];
    if (t.type === closeType) {
      cur.idx++;
      break;
    }
    const node = parseBlockToken(cur);
    if (node) children.push(node);
  }
  return children;
}

/** The source of the cells of the row on `line` after the first `count`, when they say anything. */
function extraCells(cur: TokenCursor, line: number, count: number): string {
  const start = cur.bodyLineStarts[line];
  const end = cur.body.indexOf('\n', start);
  const row = cur.body
    .slice(start, end < 0 ? undefined : end)
    .replace(/^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*\|?/, '')
    .replace(/(?<!\\)\|[ \t]*$/, '');
  const extra = row.split(/(?<!\\)\|/).slice(count);
  return extra.some((cell) => cell.trim()) ? `${extra.join('|').trimEnd()} |` : '';
}

function parseTable(cur: TokenCursor): PmNode {
  cur.idx++; // table_open
  const rows: PmNode[] = [];

  while (cur.idx < cur.tokens.length) {
    const t = cur.tokens[cur.idx];
    if (t.type === 'table_close') {
      cur.idx++;
      break;
    }
    if (t.type === 'thead_open' || t.type === 'tbody_open' || t.type === 'thead_close' || t.type === 'tbody_close') {
      cur.idx++;
      continue;
    }
    if (t.type === 'tr_open') {
      const line = t.map?.[0];
      cur.idx++;
      const cells: PmNode[] = [];
      while (cur.idx < cur.tokens.length) {
        const ct = cur.tokens[cur.idx];
        if (ct.type === 'tr_close') {
          cur.idx++;
          break;
        }
        if (ct.type === 'th_open' || ct.type === 'td_open') {
          const isHeader = ct.type === 'th_open';
          const cellClose = isHeader ? 'th_close' : 'td_close';
          const style = ct.attrGet('style') || '';
          const alignMatch = /text-align\s*:\s*(left|center|right)/i.exec(style);
          const align = alignMatch ? (alignMatch[1].toLowerCase() as 'left' | 'center' | 'right') : null;
          cur.idx++;
          let inlineNodes: PmNode[] = [];
          while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== cellClose) {
            const inner = cur.tokens[cur.idx++];
            if (inner.type === 'inline') {
              inlineNodes = parseInlineTokens(inner.children);
            }
          }
          if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === cellClose) cur.idx++;
          const para = fwmdSchema.nodes.paragraph.create(null, inlineNodes);
          const cellType = isHeader ? fwmdSchema.nodes.table_header : fwmdSchema.nodes.table_cell;
          cells.push(cellType.create({ align }, para));
        } else {
          cur.idx++;
        }
      }
      if (cells.length > 0) {
        const extra = line === undefined ? '' : extraCells(cur, line, cells.length);
        rows.push(fwmdSchema.nodes.table_row.create({ extra }, cells));
      }
      continue;
    }
    cur.idx++;
  }

  if (rows.length === 0) {
    const cell = fwmdSchema.nodes.table_cell.create(null, fwmdSchema.nodes.paragraph.create());
    rows.push(fwmdSchema.nodes.table_row.create(null, [cell]));
  }
  return fwmdSchema.nodes.table.create(null, rows);
}

function parseList(cur: TokenCursor, ordered: boolean): PmNode {
  const openTok = cur.tokens[cur.idx++];
  const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
  const items: PmNode[] = [];
  let tight = true;

  while (cur.idx < cur.tokens.length) {
    const t = cur.tokens[cur.idx];
    if (t.type === closeType) {
      cur.idx++;
      break;
    }
    if (t.type === 'list_item_open') {
      cur.idx++;
      const itemBlocks: PmNode[] = [];
      while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== 'list_item_close') {
        const inner = cur.tokens[cur.idx];
        if (inner.type === 'paragraph_open' && !inner.hidden) {
          tight = false;
        }
        const b = parseBlockToken(cur);
        if (b) itemBlocks.push(b);
      }
      if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === 'list_item_close') {
        cur.idx++;
      }
      if (itemBlocks.length === 0) {
        itemBlocks.push(fwmdSchema.nodes.paragraph.create());
      }
      items.push(fwmdSchema.nodes.list_item.create(null, itemBlocks));
    } else {
      cur.idx++;
    }
  }

  if (items.length === 0) {
    items.push(fwmdSchema.nodes.list_item.create(null, fwmdSchema.nodes.paragraph.create()));
  }

  if (ordered) {
    const startAttr = openTok.attrGet('start');
    const order = startAttr ? Number(startAttr) || 1 : 1;
    return fwmdSchema.nodes.ordered_list.create({ order, tight }, items);
  }
  const bullet = openTok.markup === '*' || openTok.markup === '+' ? openTok.markup : '-';
  return fwmdSchema.nodes.bullet_list.create({ tight, bullet }, items);
}

function parseBlockToken(cur: TokenCursor): PmNode | null {
  const t = cur.tokens[cur.idx];
  switch (t.type) {
    case 'paragraph_open': {
      cur.idx++;
      let inlineNodes: PmNode[] = [];
      let source = '';
      while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== 'paragraph_close') {
        const inner = cur.tokens[cur.idx++];
        if (inner.type === 'inline') {
          inlineNodes = parseInlineTokens(inner.children);
          source = inner.content;
        }
      }
      if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === 'paragraph_close') cur.idx++;
      // Nothing but blocks, as in `{.g} {lang=it}`: the ones before the space are dropped, so only the whole
      // line says what was written. It marks no block.
      if (inlineNodes.length && inlineNodes.every((n) => n.type.name === 'attr_space')) {
        return fwmdSchema.nodes.attr_line.create({ raw: source, lost: true });
      }
      return fwmdSchema.nodes.paragraph.create(null, inlineNodes);
    }

    // Lines of only `{...}`, which mark the block below. The block takes none of their attributes here.
    case 'fwmd_attr_line': {
      cur.idx++;
      // No pairs: a definition directly above took them. `lost`: one below did.
      return fwmdSchema.nodes.attr_line.create({ raw: t.content, lost: !!t.meta.lost || !t.meta.pairs.length });
    }

    case 'heading_open': {
      const level = Math.max(1, Math.min(6, Number(t.tag.slice(1)) || 1));
      const a = extractFwmdAttrs(t.attrs, { withVia: false, withGuid: false });
      cur.idx++;
      let inlineNodes: PmNode[] = [];
      while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== 'heading_close') {
        const inner = cur.tokens[cur.idx++];
        if (inner.type === 'inline') {
          inlineNodes = parseInlineTokens(inner.children);
        }
      }
      if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === 'heading_close') cur.idx++;
      return fwmdSchema.nodes.heading.create(
        { level, id: a.id, classes: a.classes, lang: a.lang, dir: a.dir, extraAttrs: a.extraAttrs },
        inlineNodes,
      );
    }

    case 'blockquote_open': {
      cur.idx++;
      const children = parseContainerChildren(cur, 'blockquote_close');
      if (children.length === 0) children.push(fwmdSchema.nodes.paragraph.create());
      return fwmdSchema.nodes.blockquote.create(null, children);
    }

    case 'div_open': {
      const fence = readDivFence(cur, t);
      const a = extractFwmdAttrs(t.attrs, { withVia: true, withGuid: false });
      cur.idx++;
      const children = parseContainerChildren(cur, 'div_close');
      if (children.length === 0) children.push(fwmdSchema.nodes.paragraph.create());
      return fwmdSchema.nodes.fenced_div.create(
        {
          id: a.id,
          classes: a.classes,
          lang: a.lang,
          via: a.via,
          dir: a.dir,
          extraAttrs: a.extraAttrs,
          fence,
        },
        children,
      );
    }

    case 'bullet_list_open':
      return parseList(cur, false);

    case 'ordered_list_open':
      return parseList(cur, true);

    case 'table_open':
      return parseTable(cur);

    case 'hr': {
      cur.idx++;
      return fwmdSchema.nodes.horizontal_rule.create();
    }

    case 'fence': {
      cur.idx++;
      const rawBody = t.content.replace(/\n$/, '');
      const fence = t.markup || '```';
      const a = extractFwmdAttrs(t.attrs, { withVia: false, withGuid: false });
      if (hasClass(t, 'gloss')) {
        return fwmdSchema.nodes.gloss_block.create({
          id: a.id,
          classes: a.classes.length > 0 ? a.classes : ['gloss'],
          lang: a.lang,
          dir: a.dir,
          extraAttrs: a.extraAttrs,
          info: t.info || '',
          fence,
          raw: rawBody,
        });
      }
      const textNode = rawBody.length > 0 ? [fwmdSchema.text(rawBody)] : [];
      return fwmdSchema.nodes.code_block.create(
        {
          info: t.info || '',
          fence,
          id: a.id,
          classes: a.classes,
          lang: a.lang,
          dir: a.dir,
          extraAttrs: a.extraAttrs,
        },
        textNode,
      );
    }

    case 'code_block': {
      cur.idx++;
      const rawBody = t.content.replace(/\n$/, '');
      const textNode = rawBody.length > 0 ? [fwmdSchema.text(rawBody)] : [];
      return fwmdSchema.nodes.code_block.create(
        {
          info: '',
          fence: '',
          id: null,
          classes: [],
          extraAttrs: [],
        },
        textNode,
      );
    }

    case 'fwmd_note_def': {
      cur.idx++;
      return fwmdSchema.nodes.note_def.create(null, fwmdSchema.text(t.content));
    }

    case 'html_block': {
      cur.idx++;
      return fwmdSchema.nodes.raw_html_block.create({ raw: t.content.replace(/\n$/, '') });
    }

    default: {
      cur.idx++;
      return null;
    }
  }
}

/** The parser that reads documents, for what must match it, such as footnote labels. */
export const fwmdParser = () => getParser();

/** `references` are definitions found elsewhere in the document that `src` is a piece of. */
export function parseFwmd(src: string, references?: References): ParseResult {
  const conflictLine = detectMergeConflict(src);
  if (conflictLine !== null) {
    return {
      ok: false,
      reason: 'merge-conflict',
      line: conflictLine,
      message: `Merge conflict marker found at line ${conflictLine}`,
    };
  }

  const lineIndex = LineIndex.fromOriginal(src);
  const norm = lineIndex.norm;
  const fmMatch = FM_RE.exec(norm);

  let fmRaw = '';
  let fmEndInNorm = 0;
  let bodyOffsetInNorm = 0;
  let meta: Meta | null = null;
  let frontMatterNode: PmNode | null = null;

  if (fmMatch) {
    fmEndInNorm = fmMatch[0].endsWith('\n') ? fmMatch[0].length - 1 : fmMatch[0].length;
    fmRaw = norm.slice(0, fmEndInNorm);
    bodyOffsetInNorm = fmMatch[0].length;
    meta = parseFrontMatter(norm).frontMatter;
    frontMatterNode = fwmdSchema.nodes.front_matter.create({ raw: fmRaw });
  }

  const body = norm.slice(bodyOffsetInNorm);
  const bodyLineStarts = computeLfLineStarts(body);
  const env: { references?: References } = { references: { ...references } };
  const tokens = getParser().parse(norm, env);

  const origins = new WeakMap<PmNode, BlockOrigin>();
  const blockEntries: InitialBlockEntry[] = [];
  const docChildren: PmNode[] = [];
  let pmCursor = 0;

  if (frontMatterNode) {
    origins.set(frontMatterNode, { raw: fmRaw, sepBefore: '' });
    docChildren.push(frontMatterNode);
    blockEntries.push({
      node: frontMatterNode,
      pmFrom: pmCursor,
      pmTo: pmCursor + frontMatterNode.nodeSize,
      mdNormFrom: 0,
      mdNormTo: fmEndInNorm,
      raw: fmRaw,
    });
    pmCursor += frontMatterNode.nodeSize;
  }

  let normCursor = fmEndInNorm;
  const cur: TokenCursor = { tokens, idx: 0, body, bodyLineStarts };
  let bodyCount = 0;

  while (cur.idx < tokens.length) {
    const startTok = tokens[cur.idx];
    const map = startTok.map;
    const node = parseBlockToken(cur);
    if (!node) continue;

    let rawStart = normCursor;
    let rawEnd = normCursor;
    if (map) {
      const sLine = Math.max(0, Math.min(map[0], bodyLineStarts.length - 1));
      const eLine = Math.max(sLine, Math.min(map[1], bodyLineStarts.length));
      rawStart = bodyOffsetInNorm + bodyLineStarts[sLine];
      rawEnd = eLine < bodyLineStarts.length ? bodyOffsetInNorm + bodyLineStarts[eLine] - 1 : norm.length;
      while (rawEnd > rawStart && norm[rawEnd - 1] === '\n') {
        rawEnd--;
      }
      if (rawStart < normCursor) rawStart = normCursor;
      if (rawEnd < rawStart) rawEnd = rawStart;
    }

    const sepBefore = norm.slice(normCursor, rawStart);
    const raw = norm.slice(rawStart, rawEnd);
    normCursor = rawEnd;

    origins.set(node, { raw, sepBefore });
    docChildren.push(node);
    blockEntries.push({
      node,
      pmFrom: pmCursor,
      pmTo: pmCursor + node.nodeSize,
      mdNormFrom: rawStart,
      mdNormTo: rawEnd,
      raw,
    });
    pmCursor += node.nodeSize;
    bodyCount++;
  }

  if (bodyCount === 0) {
    const emptyPara = fwmdSchema.nodes.paragraph.create();
    origins.set(emptyPara, { raw: '', sepBefore: '', syntheticEmpty: true });
    docChildren.push(emptyPara);
    blockEntries.push({
      node: emptyPara,
      pmFrom: pmCursor,
      pmTo: pmCursor + emptyPara.nodeSize,
      mdNormFrom: normCursor,
      mdNormTo: normCursor,
      raw: '',
    });
  }

  const trailingSep = norm.slice(normCursor);
  const doc = fwmdSchema.nodes.doc.create(null, docChildren);

  let cachedSourceMap: SourceMap | undefined;
  return {
    ok: true,
    doc,
    meta,
    origins,
    blockEntries,
    trailingSep,
    lineIndex,
    hasBom: lineIndex.hasBom,
    eol: lineIndex.eol,
    norm,
    references: env.references ?? {},
    text: src,
    get sourceMap(): SourceMap {
      if (!cachedSourceMap) {
        cachedSourceMap = new SourceMap(blockEntries, lineIndex);
      }
      return cachedSourceMap;
    },
  };
}
