import MarkdownIt from 'markdown-it';
import type { Mark, MarkType, Node as PmNode } from 'prosemirror-model';
import {
  type LineEntry,
  type TableCellMeta,
  type Tracked,
  cellsOf,
  fwmdSyntax,
  noteLabelEnd,
  placeLines,
  same as sameChar,
  trackPositions,
} from 'markdown-it-fwmd';
import { type Meta, parseFrontMatter } from 'markdown-it-fwmd/ws';
import {
  type AttrPair,
  elementAttrs,
  extractFwmdAttrs,
  mergeElementAttrs,
  pickElementAttrs,
} from './attrs.js';
import { LineIndex, computeLfLineStarts } from './lines.js';
import { keepNotes, keyOf } from './notes.js';
import { fwmdSchema } from './schema.js';
import { type OffsetRun, SourceMap, getBlockRuns, recordBlockRuns, setBlockRunFallback } from './source-map.js';

type Token = ReturnType<MarkdownIt['parse']>[number];

/**
 * A `^` or `~` the author escaped keeps its own token, which `text_join` would merge into the text: the editor shows it
 * like a bare one, which Pandoc reads as super- or subscript.
 */
function keepLiterals(md: MarkdownIt): void {
  md.core.ruler.after('fwmd_attrs', 'fwmd_literal', (state) => {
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
    sharedParser.core.ruler.disable('text_join');
    trackPositions(sharedParser);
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
    else if ((t.type === 'text' || t.type === 'text_special') && /^\s*$/.test(t.content)) text += t.content;
    else return null;
  }
  return text || null;
}

interface InlineRunTarget {
  runs: OffsetRun[];
  where: Int32Array;
  baseOffset: number;
  norm: string;
  rawLen: number;
}

function pushRun(
  runs: OffsetRun[],
  pmRelFrom: number,
  pmRelTo: number,
  mdRelFrom: number,
  mdRelTo: number,
  atom: boolean,
): void {
  if (pmRelTo <= pmRelFrom || mdRelTo < mdRelFrom) return;
  const prev = runs[runs.length - 1];
  if (
    prev &&
    !atom &&
    !prev.atom &&
    prev.pmRelTo - prev.pmRelFrom === prev.mdRelTo - prev.mdRelFrom &&
    pmRelTo - pmRelFrom === mdRelTo - mdRelFrom &&
    prev.pmRelTo === pmRelFrom &&
    prev.mdRelTo === mdRelFrom
  ) {
    prev.pmRelTo = pmRelTo;
    prev.mdRelTo = mdRelTo;
    return;
  }
  runs.push(atom ? { pmRelFrom, pmRelTo, mdRelFrom, mdRelTo, atom: true } : { pmRelFrom, pmRelTo, mdRelFrom, mdRelTo });
}

function lastAttrEnd(t: Tracked): number | undefined {
  const segs = (t.meta as { fwmdRawSegs?: number[][] } | null)?.fwmdRawSegs;
  if (!segs?.length) return undefined;
  const last = segs[segs.length - 1];
  if (last.length < 3) return undefined;
  const s = last[last.length - 3];
  const l = last[last.length - 2];
  return s >= 0 ? s + l : undefined;
}

function firstAttrStart(t: Tracked): number | undefined {
  const segs = (t.meta as { fwmdRawSegs?: number[][] } | null)?.fwmdRawSegs;
  if (!segs?.length || !segs[0].length) return undefined;
  return segs[0][0] >= 0 ? segs[0][0] : undefined;
}

function mapContentEnd(where: Int32Array, endIdx: number | undefined): number {
  if (endIdx === undefined || endIdx <= 0) return -1;
  const idx = endIdx - 1;
  return idx < where.length && where[idx] >= 0 ? where[idx] + 1 : -1;
}

function emitSegRuns(
  target: InlineRunTarget,
  seg: readonly number[] | undefined,
  pmBase: number,
  textLen: number,
  atomWhenDiff: boolean,
): void {
  if (!seg || !seg.length) return;
  const { runs, where, baseOffset } = target;
  let done = 0;
  for (let i = 0; i < seg.length && done < textLen; i += 3) {
    const start = seg[i];
    let size = seg[i + 1];
    let len = seg[i + 2];
    if (len > textLen - done) {
      if (size === len) size = textLen - done;
      len = textLen - done;
    }
    if (start >= 0 && start < where.length) {
      if (size !== len) {
        const mdFrom = where[start];
        const mdLast = size > 0 && start + size - 1 < where.length ? where[start + size - 1] : -1;
        if (mdFrom >= 0 && mdLast === mdFrom + size - 1) {
          pushRun(runs, pmBase + done, pmBase + done + len, mdFrom - baseOffset, mdLast + 1 - baseOffset, atomWhenDiff);
        }
      } else {
        let j = 0;
        while (j < len) {
          const w = start + j < where.length ? where[start + j] : -1;
          if (w < 0) {
            j++;
            continue;
          }
          let k = j + 1;
          while (k < len && start + k < where.length && where[start + k] === w + (k - j)) k++;
          pushRun(runs, pmBase + done + j, pmBase + done + k, w - baseOffset, w + (k - j) - baseOffset, false);
          j = k;
        }
      }
    }
    done += len;
  }
}

function emitBreakRun(target: InlineRunTarget, tok: Tracked, pmPos: number, hard: boolean): void {
  const { where, baseOffset, runs } = target;
  const startIdx = hard ? (tok.start ?? tok.at) : tok.at;
  if (startIdx === undefined || startIdx < 0 || startIdx >= where.length) return;
  const mdFrom = where[startIdx];
  if (mdFrom < 0) return;
  let mdTo = -1;
  if (tok.end !== undefined && tok.end < where.length && where[tok.end] >= 0) {
    mdTo = where[tok.end];
  } else if (tok.at !== undefined && tok.at < where.length && where[tok.at] >= 0) {
    mdTo = where[tok.at] + 1;
  } else {
    mdTo = mdFrom + 1;
  }
  pushRun(runs, pmPos, pmPos + 1, mdFrom - baseOffset, Math.max(mdFrom, mdTo) - baseOffset, false);
}

function emitCodeRun(target: InlineRunTarget, tok: Tracked, pmPos: number): void {
  const { runs, where, baseOffset, norm } = target;
  const seg = tok.seg;
  const len = tok.content.length;
  if (!seg || seg.length < 3 || seg[0] < 0) return;
  const cStart = seg[0];
  for (let i = 0; i < len; i++) {
    const ci = cStart + i;
    if (ci >= where.length) break;
    const mdFrom = where[ci];
    if (mdFrom < 0) continue;
    let mdTo = mdFrom + 1;
    if (tok.content[i] === ' ' && norm[mdFrom] === '\n' && ci + 1 < where.length && where[ci + 1] >= 0) {
      mdTo = where[ci + 1];
    }
    pushRun(runs, pmPos + i, pmPos + i + 1, mdFrom - baseOffset, mdTo - baseOffset, false);
  }
}

function emitAtomTokenRun(target: InlineRunTarget, tok: Tracked, pmPos: number, includeAttrs: boolean): void {
  const { where, baseOffset, runs } = target;
  const mdFrom = tok.start !== undefined && tok.start >= 0 && tok.start < where.length ? where[tok.start] : -1;
  const endIdx = (includeAttrs ? lastAttrEnd(tok) : undefined) ?? tok.end;
  const mdTo = mapContentEnd(where, endIdx);
  if (mdFrom >= 0 && mdTo >= mdFrom) {
    pushRun(runs, pmPos, pmPos + 1, mdFrom - baseOffset, mdTo - baseOffset, false);
  }
}

function emitSpaceOnlyRuns(target: InlineRunTarget, spanTok: Tracked, inner: readonly Tracked[], spaceLen: number, pmPos: number): void {
  const { where, baseOffset, runs } = target;
  let emitted = 0;
  let lastCharMd = -1;
  const keep = spaceLen - 1;
  for (const it of inner) {
    if (it.type === 'softbreak') {
      if (emitted < keep) emitBreakRun(target, it, pmPos + emitted, false);
      else if (it.at !== undefined && it.at < where.length && where[it.at] >= 0) lastCharMd = where[it.at];
      emitted++;
    } else if (it.seg && it.content.length > 0) {
      const take = Math.max(0, Math.min(it.content.length, keep - emitted));
      if (take > 0) emitSegRuns(target, it.seg, pmPos + emitted, take, it.type === 'text_special');
      if (emitted + it.content.length >= spaceLen) {
        const idx = spaceLen - 1 - emitted;
        // find content offset of char `idx` in `it`
        let seen = 0;
        for (let k = 0; k < it.seg.length; k += 3) {
          const [s, sz, l] = [it.seg[k], it.seg[k + 1], it.seg[k + 2]];
          if (idx < seen + l) {
            const cIdx = sz === l ? s + (idx - seen) : s;
            if (cIdx >= 0 && cIdx < where.length && where[cIdx] >= 0) lastCharMd = where[cIdx];
            break;
          }
          seen += l;
        }
      }
      emitted += it.content.length;
    }
  }
  const attrEnd = mapContentEnd(where, lastAttrEnd(spanTok));
  const attrStartIdx = firstAttrStart(spanTok);
  const mdFrom = lastCharMd >= 0 ? lastCharMd : attrStartIdx !== undefined && where[attrStartIdx] >= 0 ? where[attrStartIdx] : -1;
  if (mdFrom >= 0 && attrEnd >= mdFrom) {
    pushRun(runs, pmPos + keep, pmPos + keep + 1, mdFrom - baseOffset, attrEnd - baseOffset, false);
  }
}

function parseInlineTokens(children: readonly Token[] | null, target: InlineRunTarget | null, pmStart: number): PmNode[] {
  if (!children || children.length === 0) return [];
  const out: PmNode[] = [];
  const stack: Mark[] = [];
  let pmPos = pmStart;

  const tokens = onEmphasis(children) as Tracked[];
  for (let at = 0; at < tokens.length; at++) {
    const c = tokens[at];
    switch (c.type) {
      case 'text': {
        if (c.content.length > 0) {
          if (target) emitSegRuns(target, c.seg, pmPos, c.content.length, false);
          out.push(fwmdSchema.text(c.content, buildMarkSet(stack)));
          pmPos += c.content.length;
        }
        break;
      }
      case 'text_special': {
        if (c.content.length > 0) {
          if (target) emitSegRuns(target, c.seg, pmPos, c.content.length, true);
          out.push(fwmdSchema.text(c.content, buildMarkSet(stack)));
          pmPos += c.content.length;
        }
        break;
      }
      case 'fwmd_literal': {
        if (target) emitSegRuns(target, c.seg, pmPos, c.content.length, true);
        out.push(fwmdSchema.text(c.content, buildMarkSet([...stack, fwmdSchema.marks.literal.create()])));
        pmPos += c.content.length;
        break;
      }
      case 'softbreak': {
        if (target) emitBreakRun(target, c, pmPos, false);
        out.push(fwmdSchema.text(' ', buildMarkSet(stack)));
        pmPos += 1;
        break;
      }
      case 'hardbreak': {
        if (target) emitBreakRun(target, c, pmPos, true);
        out.push(fwmdSchema.nodes.hard_break.create(null, null, buildMarkSet(stack)));
        pmPos += 1;
        break;
      }
      case 'code_inline': {
        if (c.content.length > 0) {
          if (target) emitCodeRun(target, c, pmPos);
          const code = delimiterMark(fwmdSchema.marks.code, c.attrs, stack);
          out.push(fwmdSchema.text(c.content, buildMarkSet([...stack, code])));
          pmPos += c.content.length;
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
          if (target) emitBreakRun(target, tokens[at + 1], pmPos, true);
          out.push(fwmdSchema.nodes.hard_break.create(null, null, buildMarkSet(stack)));
          pmPos += 1;
          if (target) {
            const s = firstAttrStart(c);
            const e = lastAttrEnd(c);
            const mdFrom = s !== undefined && s < target.where.length ? target.where[s] : -1;
            const mdTo = mapContentEnd(target.where, e);
            if (mdFrom >= 0 && mdTo >= mdFrom) {
              pushRun(target.runs, pmPos, pmPos + 1, mdFrom - target.baseOffset, mdTo - target.baseOffset, false);
            }
          }
          out.push(fwmdSchema.nodes.attr_space.create({ raw: c.meta.fwmdBlock }, null, buildMarkSet(stack)));
          pmPos += 1;
          at = close;
          break;
        }
        const inner = close < 0 ? null : tokens.slice(at + 1, close);
        const space = inner ? spaceOnly(inner) : null;
        if (space !== null) {
          if (target) emitSpaceOnlyRuns(target, c, inner!, space.length, pmPos);
          if (space.length > 1) out.push(fwmdSchema.text(space.slice(0, -1), buildMarkSet(stack)));
          const raw = space.slice(-1) + String(c.meta.fwmdBlock);
          out.push(fwmdSchema.nodes.attr_space.create({ raw }, null, buildMarkSet(stack)));
          pmPos += space.length;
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
        if (target) emitAtomTokenRun(target, c, pmPos, true);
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
        pmPos += 1;
        break;
      }
      case 'fwmd_note_ref': {
        if (target) emitAtomTokenRun(target, c, pmPos, true);
        out.push(fwmdSchema.nodes.note_ref.create({ raw: c.content }, null, buildMarkSet(stack)));
        pmPos += 1;
        break;
      }
      case 'fwmd_dropped': {
        if (target && c.seg && c.seg.length >= 3 && c.seg[0] >= 0) {
          const s = c.seg[0];
          const mdFrom = s < target.where.length ? target.where[s] : -1;
          const mdTo = mapContentEnd(target.where, s + c.seg[1]);
          if (mdFrom >= 0 && mdTo >= mdFrom) {
            pushRun(target.runs, pmPos, pmPos + 1, mdFrom - target.baseOffset, mdTo - target.baseOffset, false);
          }
        }
        out.push(fwmdSchema.nodes.attr_space.create({ raw: c.meta.raw }, null, buildMarkSet(stack)));
        pmPos += 1;
        break;
      }
      case 'html_inline': {
        if (target) emitAtomTokenRun(target, c, pmPos, false);
        out.push(fwmdSchema.nodes.raw_html_inline.create({ raw: c.content }, null, buildMarkSet(stack)));
        pmPos += 1;
        break;
      }
      default: {
        if (c.content && c.content.length > 0) {
          if (target) emitSegRuns(target, c.seg, pmPos, c.content.length, false);
          out.push(fwmdSchema.text(c.content, buildMarkSet(stack)));
          pmPos += c.content.length;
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

interface RunContext {
  runs: OffsetRun[];
  lines: readonly LineEntry[];
  baseOffset: number;
  rawLen: number;
  norm: string;
}

interface TokenCursor {
  tokens: readonly Token[];
  idx: number;
  body: string;
  bodyLineStarts: readonly number[];
  runCtx: RunContext | null;
}

function alignLineRuns(
  ctx: RunContext,
  text: string,
  pmBase: number,
  firstLine: number,
  trimmed: boolean,
): void {
  const { runs, lines, baseOffset, rawLen } = ctx;
  let pm = pmBase;
  const parts = text.split('\n');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    const srcLine = lines[firstLine + i];
    const last = i === parts.length - 1;
    if (srcLine) {
      let source = srcLine.text.replace(/\0/g, '\uFFFD');
      if (trimmed && last) source = source.trimEnd();
      let spaces = 0;
      while (!source.endsWith(line.slice(spaces)) && line[spaces] === ' ') spaces++;
      const rest = line.length - spaces;
      const fromInLine = source.length - rest;
      if (source.endsWith(line.slice(spaces)) && (spaces === 0 || srcLine.text[fromInLine - 1] === '\t')) {
        const mdFrom = srcLine.start + fromInLine - baseOffset;
        if (spaces > 0 && mdFrom - 1 >= 0) {
          runs.push({ pmRelFrom: pm, pmRelTo: pm + spaces, mdRelFrom: mdFrom - 1, mdRelTo: mdFrom, atom: true });
        }
        const hasNl = !last && srcLine.start + srcLine.text.length - baseOffset < rawLen ? 1 : 0;
        if (rest + hasNl > 0 && mdFrom >= 0) {
          pushRun(runs, pm + spaces, pm + line.length + hasNl, mdFrom, mdFrom + rest + hasNl, false);
        }
      }
    }
    pm += line.length + 1;
  }
}

function pushAtomBlockRun(ctx: RunContext, tok: Token, pmBase: number, nodeSize: number): void {
  if (pmBase === 0) {
    ctx.runs.push({ pmRelFrom: 0, pmRelTo: nodeSize, mdRelFrom: 0, mdRelTo: ctx.rawLen, atom: true });
    return;
  }
  const map = tok.map;
  if (!map) return;
  const sLine = Math.max(0, Math.min(map[0], ctx.lines.length - 1));
  const eLine = Math.max(sLine, Math.min(map[1], ctx.lines.length));
  const mdFrom = Math.max(0, ctx.lines[sLine].start - ctx.baseOffset);
  const mdToRaw = eLine < ctx.lines.length ? ctx.lines[eLine].start : ctx.norm.length;
  const mdTo = Math.min(ctx.rawLen, Math.max(mdFrom, mdToRaw - ctx.baseOffset));
  ctx.runs.push({ pmRelFrom: pmBase, pmRelTo: pmBase + nodeSize, mdRelFrom: mdFrom, mdRelTo: mdTo, atom: true });
}

function inlineTargetFor(ctx: RunContext, inner: Token, fallbackLine: number, atx: boolean): InlineRunTarget {
  const first = inner.map ? inner.map[0] : fallbackLine;
  const where = placeLines(inner.content, ctx.lines, first, atx);
  return { runs: ctx.runs, where, baseOffset: ctx.baseOffset, norm: ctx.norm, rawLen: ctx.rawLen };
}

function tableCellTargetFor(ctx: RunContext, inner: Token, rowCache: Map<number, { text: string; at: number[] }[]>): InlineRunTarget | null {
  const meta = inner.meta as TableCellMeta | null;
  if (!meta) return null;
  const rowLine = ctx.lines[meta.row];
  if (!rowLine) return null;
  let cells = rowCache.get(meta.row);
  if (!cells) {
    cells = cellsOf(rowLine.text, meta.from);
    rowCache.set(meta.row, cells);
  }
  const cell = cells[meta.cell];
  const where = new Int32Array(inner.content.length).fill(-1);
  if (cell) {
    for (let i = 0; i < inner.content.length; i++) {
      if (sameChar(inner.content[i], rowLine.text[cell.at[i]])) where[i] = rowLine.start + cell.at[i];
    }
  }
  return { runs: ctx.runs, where, baseOffset: ctx.baseOffset, norm: ctx.norm, rawLen: ctx.rawLen };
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

function parseContainerChildren(cur: TokenCursor, closeType: string, pmBase: number): PmNode[] {
  const children: PmNode[] = [];
  let pmChild = pmBase + 1;
  while (cur.idx < cur.tokens.length) {
    const t = cur.tokens[cur.idx];
    if (t.type === closeType) {
      cur.idx++;
      break;
    }
    const node = parseBlockToken(cur, pmChild);
    if (node) {
      children.push(node);
      pmChild += node.nodeSize;
    }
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

function parseTable(cur: TokenCursor, pmBase: number): PmNode {
  cur.idx++; // table_open
  const rows: PmNode[] = [];
  const rowCache = new Map<number, { text: string; at: number[] }[]>();
  let pmRow = pmBase + 1;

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
      let pmCell = pmRow + 1;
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
              const target = cur.runCtx ? tableCellTargetFor(cur.runCtx, inner, rowCache) : null;
              inlineNodes = parseInlineTokens(inner.children, target, pmCell + 2);
            }
          }
          if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === cellClose) cur.idx++;
          const para = fwmdSchema.nodes.paragraph.create(null, inlineNodes);
          const cellType = isHeader ? fwmdSchema.nodes.table_header : fwmdSchema.nodes.table_cell;
          const cellNode = cellType.create({ align }, para);
          cells.push(cellNode);
          pmCell += cellNode.nodeSize;
        } else {
          cur.idx++;
        }
      }
      if (cells.length > 0) {
        const extra = line === undefined ? '' : extraCells(cur, line, cells.length);
        const rowNode = fwmdSchema.nodes.table_row.create({ extra }, cells);
        rows.push(rowNode);
        pmRow += rowNode.nodeSize;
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

function parseList(cur: TokenCursor, ordered: boolean, pmBase: number): PmNode {
  const openTok = cur.tokens[cur.idx++];
  const closeType = ordered ? 'ordered_list_close' : 'bullet_list_close';
  const items: PmNode[] = [];
  let tight = true;
  let pmItem = pmBase + 1;

  while (cur.idx < cur.tokens.length) {
    const t = cur.tokens[cur.idx];
    if (t.type === closeType) {
      cur.idx++;
      break;
    }
    if (t.type === 'list_item_open') {
      cur.idx++;
      const itemBlocks: PmNode[] = [];
      let pmChild = pmItem + 1;
      while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== 'list_item_close') {
        const inner = cur.tokens[cur.idx];
        if (inner.type === 'paragraph_open' && !inner.hidden) {
          tight = false;
        }
        const b = parseBlockToken(cur, pmChild);
        if (b) {
          itemBlocks.push(b);
          pmChild += b.nodeSize;
        }
      }
      if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === 'list_item_close') {
        cur.idx++;
      }
      if (itemBlocks.length === 0) {
        itemBlocks.push(fwmdSchema.nodes.paragraph.create());
      }
      const itemNode = fwmdSchema.nodes.list_item.create(null, itemBlocks);
      items.push(itemNode);
      pmItem += itemNode.nodeSize;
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

function parseBlockToken(cur: TokenCursor, pmBase: number): PmNode | null {
  const t = cur.tokens[cur.idx];
  switch (t.type) {
    case 'paragraph_open': {
      cur.idx++;
      let inlineNodes: PmNode[] = [];
      let source = '';
      const savedRuns = cur.runCtx ? cur.runCtx.runs.length : 0;
      const fallbackLine = t.map ? t.map[0] : 0;
      while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== 'paragraph_close') {
        const inner = cur.tokens[cur.idx++];
        if (inner.type === 'inline') {
          const target = cur.runCtx ? inlineTargetFor(cur.runCtx, inner, fallbackLine, false) : null;
          inlineNodes = parseInlineTokens(inner.children, target, pmBase + 1);
          source = inner.content;
        }
      }
      if (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type === 'paragraph_close') cur.idx++;
      // Nothing but blocks, as in `{.g} {lang=it}`: the ones before the space are dropped, so only the whole
      // line says what was written. It marks no block.
      if (inlineNodes.length && inlineNodes.every((n) => n.type.name === 'attr_space')) {
        const attrNode = fwmdSchema.nodes.attr_line.create({ raw: source, lost: true });
        if (cur.runCtx) {
          cur.runCtx.runs.length = savedRuns;
          pushAtomBlockRun(cur.runCtx, t, pmBase, attrNode.nodeSize);
        }
        return attrNode;
      }
      return fwmdSchema.nodes.paragraph.create(null, inlineNodes);
    }

    // Lines of only `{...}`, which mark the block below. The block takes none of their attributes here.
    case 'fwmd_attr_line': {
      cur.idx++;
      // No pairs: a definition directly above took them. `lost`: one below did.
      const attrNode = fwmdSchema.nodes.attr_line.create({ raw: t.content, lost: !!t.meta.lost || !t.meta.pairs.length });
      if (cur.runCtx) pushAtomBlockRun(cur.runCtx, t, pmBase, attrNode.nodeSize);
      return attrNode;
    }

    case 'heading_open': {
      const level = Math.max(1, Math.min(6, Number(t.tag.slice(1)) || 1));
      const a = extractFwmdAttrs(t.attrs, { withVia: false, withGuid: false });
      const atx = t.markup[0] === '#';
      const fallbackLine = t.map ? t.map[0] : 0;
      cur.idx++;
      let inlineNodes: PmNode[] = [];
      while (cur.idx < cur.tokens.length && cur.tokens[cur.idx].type !== 'heading_close') {
        const inner = cur.tokens[cur.idx++];
        if (inner.type === 'inline') {
          const target = cur.runCtx ? inlineTargetFor(cur.runCtx, inner, fallbackLine, atx) : null;
          inlineNodes = parseInlineTokens(inner.children, target, pmBase + 1);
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
      const children = parseContainerChildren(cur, 'blockquote_close', pmBase);
      if (children.length === 0) children.push(fwmdSchema.nodes.paragraph.create());
      return fwmdSchema.nodes.blockquote.create(null, children);
    }

    case 'div_open': {
      const fence = readDivFence(cur, t);
      const a = extractFwmdAttrs(t.attrs, { withVia: true, withGuid: false });
      cur.idx++;
      const children = parseContainerChildren(cur, 'div_close', pmBase);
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
      return parseList(cur, false, pmBase);

    case 'ordered_list_open':
      return parseList(cur, true, pmBase);

    case 'table_open':
      return parseTable(cur, pmBase);

    case 'hr': {
      cur.idx++;
      const hr = fwmdSchema.nodes.horizontal_rule.create();
      if (cur.runCtx) pushAtomBlockRun(cur.runCtx, t, pmBase, hr.nodeSize);
      return hr;
    }

    case 'fence': {
      cur.idx++;
      const rawBody = t.content.replace(/\n$/, '');
      const fence = t.markup || '```';
      const a = extractFwmdAttrs(t.attrs, { withVia: false, withGuid: false });
      if (hasClass(t, 'gloss')) {
        const gloss = fwmdSchema.nodes.gloss_block.create({
          id: a.id,
          classes: a.classes.length > 0 ? a.classes : ['gloss'],
          lang: a.lang,
          dir: a.dir,
          extraAttrs: a.extraAttrs,
          info: t.info || '',
          fence,
          raw: rawBody,
        });
        if (cur.runCtx) pushAtomBlockRun(cur.runCtx, t, pmBase, gloss.nodeSize);
        return gloss;
      }
      const textNode = rawBody.length > 0 ? [fwmdSchema.text(rawBody)] : [];
      const code = fwmdSchema.nodes.code_block.create(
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
      if (cur.runCtx && rawBody.length > 0 && t.map) {
        alignLineRuns(cur.runCtx, rawBody, pmBase + 1, t.map[0] + 1, false);
      }
      return code;
    }

    case 'code_block': {
      cur.idx++;
      const rawBody = t.content.replace(/\n$/, '');
      const textNode = rawBody.length > 0 ? [fwmdSchema.text(rawBody)] : [];
      const code = fwmdSchema.nodes.code_block.create(
        {
          info: '',
          fence: '',
          id: null,
          classes: [],
          extraAttrs: [],
        },
        textNode,
      );
      if (cur.runCtx && rawBody.length > 0 && t.map) {
        alignLineRuns(cur.runCtx, rawBody, pmBase + 1, t.map[0], false);
      }
      return code;
    }

    case 'fwmd_note_def': {
      cur.idx++;
      const note = fwmdSchema.nodes.note_def.create(null, fwmdSchema.text(t.content));
      if (cur.runCtx && t.map) {
        alignLineRuns(cur.runCtx, t.content, pmBase + 1, t.map[0], true);
      }
      return note;
    }

    case 'html_block': {
      cur.idx++;
      const html = fwmdSchema.nodes.raw_html_block.create({ raw: t.content.replace(/\n$/, '') });
      if (cur.runCtx) pushAtomBlockRun(cur.runCtx, t, pmBase, html.nodeSize);
      return html;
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
  const bodyLines: LineEntry[] = bodyLineStarts.map((start, i) => {
    const end = i + 1 < bodyLineStarts.length ? bodyLineStarts[i + 1] - 1 : body.length;
    return { text: body.slice(start, end), start: bodyOffsetInNorm + start };
  });
  const env: { references?: References } = { references: { ...references } };
  const tokens = getParser().parse(norm, env);

  const origins = new WeakMap<PmNode, BlockOrigin>();
  const blockEntries: InitialBlockEntry[] = [];
  const docChildren: PmNode[] = [];
  let pmCursor = 0;

  if (frontMatterNode) {
    origins.set(frontMatterNode, { raw: fmRaw, sepBefore: '' });
    recordBlockRuns(frontMatterNode, fmRaw, [
      { pmRelFrom: 0, pmRelTo: frontMatterNode.nodeSize, mdRelFrom: 0, mdRelTo: fmEndInNorm, atom: true },
    ]);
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
  const cur: TokenCursor = { tokens, idx: 0, body, bodyLineStarts, runCtx: null };
  let bodyCount = 0;

  while (cur.idx < tokens.length) {
    const startTok = tokens[cur.idx];
    const map = startTok.map;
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

    const runs: OffsetRun[] = [];
    cur.runCtx = { runs, lines: bodyLines, baseOffset: rawStart, rawLen: rawEnd - rawStart, norm };
    const node = parseBlockToken(cur, 0);
    cur.runCtx = null;
    if (!node) continue;

    const sepBefore = norm.slice(normCursor, rawStart);
    const raw = norm.slice(rawStart, rawEnd);
    normCursor = rawEnd;

    origins.set(node, { raw, sepBefore });
    recordBlockRuns(node, raw, runs);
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
    recordBlockRuns(emptyPara, '', []);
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

interface BlockLinkTarget {
  text: string;
  href: string;
  title: string;
}

function collectBlockLinkTargets(node: PmNode): { links: BlockLinkTarget[]; images: BlockLinkTarget[] } {
  const links: BlockLinkTarget[] = [];
  const images: BlockLinkTarget[] = [];
  const active: { mark: Mark; text: string }[] = [];
  const flush = (mark: Mark) => {
    const idx = active.findIndex((a) => a.mark.eq(mark));
    if (idx >= 0) {
      const [done] = active.splice(idx, 1);
      links.push({ text: done.text, href: String(mark.attrs.href || ''), title: String(mark.attrs.title || '') });
    }
  };
  node.descendants((child) => {
    if (child.type.name === 'image') {
      const alt = String(child.attrs.alt || '');
      images.push({ text: alt, href: String(child.attrs.src || ''), title: String(child.attrs.title || '') });
      for (const a of active) a.text += alt;
      return false;
    }
    if (!child.isInline) {
      for (const a of active.splice(0)) {
        links.push({ text: a.text, href: String(a.mark.attrs.href || ''), title: String(a.mark.attrs.title || '') });
      }
      return true;
    }
    const linkMarks = child.marks.filter((m) => m.type === fwmdSchema.marks.link);
    for (const a of [...active]) {
      if (!linkMarks.some((m) => m.eq(a.mark))) flush(a.mark);
    }
    for (const m of linkMarks) {
      if (!active.some((a) => a.mark.eq(m))) active.push({ mark: m, text: '' });
    }
    const piece = child.isText
      ? child.text || ''
      : child.type.name === 'note_ref'
        ? String(child.attrs.raw || '')
        : child.type.name === 'hard_break'
          ? '\n'
          : '';
    for (const a of active) a.text += piece;
    return true;
  });
  for (const a of active) {
    links.push({ text: a.text, href: String(a.mark.attrs.href || ''), title: String(a.mark.attrs.title || '') });
  }
  return { links, images };
}

function textIndexToSrc(seg: readonly number[], index: number): number {
  let tPos = 0;
  for (let i = 0; i < seg.length; i += 3) {
    const s = seg[i];
    const sLen = seg[i + 1];
    const tLen = seg[i + 2];
    if (index < tPos + tLen) return sLen === tLen ? s + (index - tPos) : s;
    tPos += tLen;
  }
  return -1;
}

function isBackslashEscaped(src: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && src.charCodeAt(i) === 0x5c; i--) backslashes++;
  return (backslashes & 1) === 1;
}

function inlinePlainText(md: MarkdownIt, src: string, references: References): string {
  const out: string[] = [];
  const tokens = md.parseInline(src, { references: { ...references } });
  const walk = (children: readonly Token[]) => {
    for (const c of children) {
      if (c.type === 'text' || c.type === 'text_special' || c.type === 'code_inline' || c.type === 'fwmd_literal') {
        out.push(c.content);
      } else if (c.type === 'softbreak' || c.type === 'hardbreak') {
        out.push('\n');
      } else if (c.type === 'fwmd_note_ref') {
        out.push(c.content);
      } else if (c.type === 'image') {
        out.push(c.content || c.attrGet('alt') || '');
      } else if (c.children) {
        walk(c.children);
      }
    }
  };
  for (const t of tokens) if (t.children) walk(t.children);
  return out.join('');
}

// Reconstruct link/image reference entries for an uncached block by scanning unescaped `[` positions
// that survived `md.parse(raw, references)` as plain `text` tokens (never code spans, HTML, or escapes).
function collectBlockLinkReferences(md: MarkdownIt, node: PmNode, raw: string, references: References): void {
  const { links, images } = collectBlockLinkTargets(node);
  if (links.length === 0 && images.length === 0) return;

  const brackets: number[] = [];
  const tokens = md.parse(raw, { references: { ...references } });
  const walk = (children: readonly Tracked[]) => {
    for (const c of children) {
      if (c.type === 'text' && c.seg && c.content.includes('[')) {
        for (let i = c.content.indexOf('['); i >= 0; i = c.content.indexOf('[', i + 1)) {
          const at = textIndexToSrc(c.seg, i);
          if (at >= 0) brackets.push(at);
        }
      } else if (c.children) {
        walk(c.children as Tracked[]);
      }
    }
  };
  for (const t of tokens) {
    if (t.type === 'inline' && t.children) walk(t.children as Tracked[]);
  }
  if (brackets.length === 0) return;

  // Innermost/rightmost first so nested images like `[![alt][img]][link]` resolve before their enclosing link.
  brackets.sort((a, b) => b - a);
  const inlineState = new md.inline.State(raw, md, { references: {} }, []);
  for (const at of brackets) {
    const labelEnd = md.helpers.parseLinkLabel(inlineState, at, false);
    if (labelEnd < 0) continue;
    const isImage = at > 0 && raw.charCodeAt(at - 1) === 0x21 && !isBackslashEscaped(raw, at - 1);
    const pool = isImage ? images : links;
    if (pool.length === 0) continue;

    const after = raw.charCodeAt(labelEnd + 1);
    if (after === 0x28) continue; // inline `(url)` link or image
    let refLabel: string;
    if (after === 0x5b) {
      const refEnd = md.helpers.parseLinkLabel(inlineState, labelEnd + 1, false);
      if (refEnd === labelEnd + 2) {
        refLabel = raw.slice(at + 1, labelEnd);
      } else if (refEnd > labelEnd + 2) {
        refLabel = raw.slice(labelEnd + 2, refEnd);
      } else {
        refLabel = raw.slice(at + 1, labelEnd);
      }
    } else {
      if (after === 0x7b) continue; // bracketed span `[x]{...}`, not a shortcut reference
      refLabel = raw.slice(at + 1, labelEnd);
    }

    const key = md.utils.normalizeReference(refLabel);
    if (!key || Object.prototype.hasOwnProperty.call(references, key)) continue;
    const plain = inlinePlainText(md, raw.slice(at + 1, labelEnd), references);
    const target = pool.find((item) => item.text === plain);
    if (target) {
      references[key] = { href: target.href, title: target.title };
    }
  }
}

function buildStandaloneBlockRuns(node: PmNode, raw: string): OffsetRun[] {
  const type = node.type.name;
  if (type === 'front_matter' || type === 'gloss_block' || type === 'horizontal_rule' || type === 'raw_html_block' || type === 'attr_line') {
    return [{ pmRelFrom: 0, pmRelTo: node.nodeSize, mdRelFrom: 0, mdRelTo: raw.length, atom: true }];
  }
  const references: References = {};
  const md = getParser();
  node.descendants((child) => {
    if (child.type.name === 'note_ref') {
      const refRaw = String(child.attrs.raw || '');
      const close = noteLabelEnd(refRaw, 0, refRaw.length);
      if (close >= 0) references[keyOf(md, refRaw.slice(2, close))] = true;
    }
  });
  collectBlockLinkReferences(md, node, raw, references);
  const parsed = parseFwmd(raw, references);
  if (!parsed.ok) return [];
  const entry = parsed.blockEntries[0];
  return entry ? getBlockRuns(entry.node, entry.raw) : [];
}

setBlockRunFallback(buildStandaloneBlockRuns);
