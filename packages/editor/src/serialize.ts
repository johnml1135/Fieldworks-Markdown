import { Fragment, type Mark, type Node as PmNode } from 'prosemirror-model';
import {
  type ElementAttrs,
  formatAttrBlock,
  hasElementAttrs,
  mergeElementAttrs,
  pickElementAttrs,
} from './attrs.js';
import { type ContainerTools, type Patched, patchContainer, divFence } from './containers.js';
import { LineIndex } from './lines.js';
import { keyOf } from './notes.js';
import { mergeEdit } from './patch.js';
import { type BlockOrigin, FM_RE, getParser, type InitialBlockEntry, type ParsedDoc, parseFwmd, type References } from './parse.js';
import { SourceMap } from './source-map.js';

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export interface SerializedDoc {
  doc: PmNode;
  markdown: string;
  norm: string;
  origins: WeakMap<PmNode, BlockOrigin>;
  blockEntries: InitialBlockEntry[];
  trailingSep: string;
  lineIndex: LineIndex;
  hasBom: boolean;
  eol: '\n' | '\r\n';
  references: References;
  /** Set while the text is still as loaded. */
  text?: string;
  blockChanges: TextChange[];
  readonly sourceMap: SourceMap;
}

/** A block that was written canonically because its own text could not be patched. */
export interface RewrittenBlock {
  /** The node type, such as `table`. */
  type: string;
  /** The 1-based line it starts on. */
  line: number;
  /** Where the block now is, as offsets into the text. */
  from: number;
  to: number;
  /** The lines that differ, as the author had them and as they were written. */
  before: string;
  after: string;
  /** Words of the author's text that the editor did not show and that are now gone. */
  removed: string[];
  /** The text now reads differently from what the editor shows. */
  inexact: boolean;
}

/** A rewrite in plain words, for a host to show. */
export function describeRewrite({ type, line, before, after, removed, inexact }: RewrittenBlock): string {
  const block = type.replace(/_/g, ' ');
  const quote = (text: string) => {
    const flat = text.replace(/\s+/g, ' ').trim();
    return `"${flat.length > 120 ? `${flat.slice(0, 117)}...` : flat}"`;
  };
  const what = inexact
    ? `The ${block} at line ${line} could not be written exactly as shown: ${quote(before)} became ${quote(after)}.`
    : removed.length
    ? `Text removed from the ${block} at line ${line}: ${removed.map(quote).join(', ')}.`
    : `The ${block} at line ${line} was rewritten in its standard form: ${quote(before)} became ${quote(after)}.`;
  return `${what} Undo brings the earlier text back.`;
}

/** The link and footnote definitions of the document being written. */
let defined: References = {};

/**
 * The text of a span as written between its brackets. Where it is also the label of a definition, a reader takes
 * `[text]{...}` for a link or a note, so its first letter is written as a character reference, which no label
 * matches and every reader reads as that letter.
 */
function spanText(text: string): string {
  const md = getParser();
  const note = text.startsWith('^') && keyOf(md, text.slice(1)) in defined;
  if (!note && !(md.utils.normalizeReference(text) in defined)) return text;
  return text.replace(
    /^((?:[*_~]|\\[!-/:-@[-`{-~])*)([\p{L}\p{N}^])/u,
    (_all, before: string, first: string) => `${before}&#${first.codePointAt(0)};`,
  );
}

/** `text` without block markers, escapes and spacing. */
const content = (text: string): string =>
  text
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Math.min(Number(code), 0x10ffff)))
    .replace(/^(?:[ \t]*(?:>|#{1,6}(?=\s)|[-+*](?=\s)|\d{1,9}[.)](?=\s)))+/gm, '')
    .replace(/^[ \t]*(?:=+|-+)[ \t]*$/gm, '')
    .replace(/[ \t]#+[ \t]*$/gm, '')
    .replace(/\\(?=[!-/:-@[-`{-~])|\s+/g, '');

/** A changed block that could not keep its author's way of writing it. */
interface Lossy {
  node: PmNode;
  /** Blocks split off it, which took some of its text. */
  split: PmNode[];
  /** The blocks it replaced, as their author wrote them and as the editor understood them. */
  raw: string;
  held: string;
  /** The text does not read back as what the editor shows. */
  inexact?: boolean;
}

const WORD = /[\p{L}\p{N}\p{M}]+/gu;

/** The runs of words in `raw` that are in neither `after` nor `held`, the editor's reading of `raw`. */
function removedWords(raw: string, held: string, after: string): string[] {
  const counts = (text: string) => {
    const map = new Map<string, number>();
    for (const word of text.match(WORD) ?? []) map.set(word, (map.get(word) ?? 0) + 1);
    return map;
  };
  const [had, shown, written] = [counts(raw), counts(held), counts(after)];
  // How many of each word are lost: those the editor never held, less any that were written.
  const lost = new Map<string, number>();
  for (const [word, n] of had) lost.set(word, n - Math.max(shown.get(word) ?? 0, written.get(word) ?? 0));
  const runs: { from: number; to: number }[] = [];
  // From the end, since what the editor drops most often trails what it keeps.
  for (const match of [...raw.matchAll(WORD)].reverse()) {
    const left = lost.get(match[0]) ?? 0;
    if (left <= 0) continue;
    lost.set(match[0], left - 1);
    const to = match.index + match[0].length;
    if (runs[0] && /^[ \t,.;:='-]*$/.test(raw.slice(to, runs[0].from))) runs[0].from = match.index;
    else runs.unshift({ from: match.index, to });
  }
  return runs.map((run) => raw.slice(run.from, run.to));
}

/** `a` and `b` without the whole lines they start and end with alike. */
function differingLines(a: string, b: string): [string, string] {
  const x = a.split('\n');
  const y = b.split('\n');
  let start = 0;
  while (start < x.length - 1 && start < y.length - 1 && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - 1 - start && end < y.length - 1 - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  return [x.slice(start, x.length - end).join('\n'), y.slice(start, y.length - end).join('\n')];
}

export type SerializePrev = ParsedDoc | SerializedDoc;

function escapeInlineText(text: string, isLineStart: boolean): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' || c === '`' || c === '*' || c === '_' || c === '<' || c === '[' || c === ']') {
      out += '\\' + c;
    } else if (c === '&' && /^&(?:#[xX]?[0-9a-fA-F]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/.test(text.slice(i))) {
      out += '\\&';
    } else if (c === '~' && text[i + 1] === '~') {
      out += '\\~';
    } else {
      out += c;
    }
  }
  if (isLineStart && out.length > 0) {
    // a marker starts its block after up to three spaces too
    const indent = /^[ \t]*/.exec(out)![0];
    let rest = out.slice(indent.length);
    if (/^(?:#{1,6}(?:[ \t]|$)|>[ \t]?|[-+*][ \t]|\d+[.)][ \t])/.test(rest)) {
      if (rest[0] === '#' || rest[0] === '>' || rest[0] === '-' || rest[0] === '+' || rest[0] === '*') {
        rest = '\\' + rest;
      } else {
        const m = /^(\d+)([.)][ \t])/.exec(rest);
        if (m) rest = m[1] + '\\' + m[2] + rest.slice(m[0].length);
      }
    }
    out = indent + rest;
  }
  return out;
}

const readable = (url: string): string =>
  url.replace(/(?:%[89A-F][0-9A-F])+/g, (run) => {
    try {
      const text = decodeURIComponent(run);
      return /^[\p{L}\p{M}\p{N}]+$/u.test(text) && encodeURIComponent(text) === run ? text : run;
    } catch {
      return run;
    }
  });

/** Spaces, angle brackets and unbalanced parentheses would end a link destination early. */
function escapeDestination(url: string): string {
  let depth = 0;
  let balanced = true;
  for (const c of url) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) balanced = false;
  }
  // Letters of other scripts are written as letters: reading encodes them again.
  return readable(url)
    .replace(balanced && depth === 0 ? /[<>\\]/g : /[()<>\\]/g, '\\$&')
    .replace(/ /g, '%20');
}

function escapeCodeSpan(text: string): string {
  let maxRun = 0;
  let cur = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '`') {
      cur++;
      if (cur > maxRun) maxRun = cur;
    } else {
      cur = 0;
    }
  }
  const fence = '`'.repeat(maxRun + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.length > 1 && text.startsWith(' ') && text.endsWith(' ')) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function serializeMarkOpen(mark: Mark): string {
  switch (mark.type.name) {
    case 'ws':
      return '[';
    case 'link':
      return '[';
    case 'em':
      return '*';
    case 'strong':
      return '**';
    case 'strike':
      return '~~';
    case 'code':
      return '';
    default:
      return '';
  }
}

function serializeMarkClose(mark: Mark): string {
  switch (mark.type.name) {
    case 'ws': {
      const attrs = formatAttrBlock({
        id: mark.attrs.id,
        classes: mark.attrs.classes,
        via: mark.attrs.via,
        lang: mark.attrs.lang,
        dir: mark.attrs.dir,
        extraAttrs: mark.attrs.extraAttrs,
      });
      return `]${attrs}`;
    }
    case 'link': {
      const href = String(mark.attrs.href || '');
      const title = mark.attrs.title ? ` "${String(mark.attrs.title).replace(/"/g, '\\"')}"` : '';
      const attrs = formatElement(mark.attrs);
      return `](${escapeDestination(href)}${title})${attrs}`;
    }
    case 'em':
      return `*${formatElement(mark.attrs)}`;
    case 'strong':
      return `**${formatElement(mark.attrs)}`;
    case 'strike':
      return `~~${formatElement(mark.attrs)}`;
    case 'code':
      return '';
    default:
      return '';
  }
}

/** The `{...}` block of a construct, or `''` when it has no attributes. */
function formatElement(attrs: Record<string, unknown>): string {
  return formatAttrBlock({
    id: attrs.id as string | null,
    classes: attrs.classes as string[],
    lang: attrs.lang as string | null,
    dir: attrs.dir as string | null,
    guid: attrs.guid as string | null | undefined,
    extraAttrs: attrs.extraAttrs as [string, string][],
  });
}

const DELIM_MARK_NAMES = new Set(['em', 'strong', 'strike']);

interface InlineLeaf {
  text?: string;
  isCode?: boolean;
  codeAttrs?: string;
  node?: PmNode;
}

interface SpanGroup {
  mark: Mark | null;
  children: (SpanGroup | InlineLeaf)[];
}

function isSpanGroup(node: SpanGroup | InlineLeaf): node is SpanGroup {
  return 'mark' in node;
}

/** Whether the set has the mark, however deep it was nested where it was parsed. */
function hasMark(set: readonly Mark[], mark: Mark): boolean {
  return set.some((m) => m.type === mark.type && m.type.create({ ...m.attrs, nest: mark.attrs.nest }).eq(mark));
}

function markRunLength(children: readonly PmNode[], startIdx: number, mark: Mark): number {
  let len = 0;
  for (let j = startIdx; j < children.length; j++) {
    if (!hasMark(children[j].marks, mark)) break;
    len++;
  }
  return len;
}

function buildSpanTree(fragment: Fragment): SpanGroup {
  const children: PmNode[] = [];
  for (let i = 0; i < fragment.childCount; i++) {
    children.push(fragment.child(i));
  }

  const root: SpanGroup = { mark: null, children: [] };
  const stack: SpanGroup[] = [root];

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const nextMarks = child.marks;

    // Among ws marks the order of the set is the order of nesting, so one that must open
    // outside an open one closes it first.
    const inSet = (m: Mark) => nextMarks.findIndex((x) => hasMark([x], m));
    let popTo = -1;
    for (let s = 1; s < stack.length; s++) {
      const open = stack[s].mark!;
      const inverted =
        open.type.name === 'ws' &&
        nextMarks
          .slice(0, Math.max(0, inSet(open)))
          .some((m) => m.type === open.type && !stack.slice(1, s).some((g) => hasMark([g.mark!], m)));
      if (!hasMark(nextMarks, open) || inverted) {
        popTo = s;
        break;
      }
    }
    // A span with an id is written once: bold, italic or strikethrough that ends inside one that starts here
    // closes before it and opens again within it.
    const id = nextMarks.find((m) => m.type.name === 'ws' && m.attrs.id && !stack.some((g) => g.mark && hasMark([g.mark], m)));
    if (id) {
      const cut = stack.findIndex(
        (g) => g.mark && DELIM_MARK_NAMES.has(g.mark.type.name) && markRunLength(children, i, g.mark) < markRunLength(children, i, id),
      );
      if (cut > 0 && (popTo === -1 || cut < popTo)) popTo = cut;
    }
    if (popTo !== -1) {
      stack.length = popTo;
    }

    const activeMarks = stack.slice(1).map((s) => s.mark!);
    const opening = nextMarks
      .map((m, origIdx) => ({ m, origIdx }))
      .filter(({ m }) => !hasMark(activeMarks, m))
      .sort((a, b) => {
        const lenDiff = markRunLength(children, i, b.m) - markRunLength(children, i, a.m);
        return lenDiff || (a.m.attrs.nest ?? 0) - (b.m.attrs.nest ?? 0) || a.origIdx - b.origIdx;
      });
    const wsInOrder = opening.filter(({ m }) => m.type.name === 'ws').sort((a, b) => a.origIdx - b.origIdx);
    let nextWs = 0;
    for (let k = 0; k < opening.length; k++) {
      if (opening[k].m.type.name === 'ws') opening[k] = wsInOrder[nextWs++];
    }

    for (const { m } of opening) {
      const grp: SpanGroup = { mark: m, children: [] };
      stack[stack.length - 1].children.push(grp);
      stack.push(grp);
    }

    const code = nextMarks.find((m) => m.type.name === 'code');
    if (child.isText) {
      if (child.text) {
        stack[stack.length - 1].children.push({
          text: child.text,
          isCode: !!code,
          ...(code ? { codeAttrs: formatElement(code.attrs) } : {}),
        });
      }
    } else {
      stack[stack.length - 1].children.push({ node: child });
    }
  }

  return root;
}

function normalizeSpanChildren(
  rawChildren: readonly (SpanGroup | InlineLeaf)[],
): (SpanGroup | InlineLeaf)[] {
  const out: (SpanGroup | InlineLeaf)[] = [];
  for (const child of rawChildren) {
    if (!isSpanGroup(child)) {
      out.push(child);
      continue;
    }
    const normalizedInner = normalizeSpanChildren(child.children);
    const markName = child.mark?.type.name ?? '';
    if (!DELIM_MARK_NAMES.has(markName)) {
      out.push({ mark: child.mark, children: normalizedInner });
      continue;
    }

    const prefix: (SpanGroup | InlineLeaf)[] = [];
    while (normalizedInner.length > 0) {
      const first = normalizedInner[0];
      if (!isSpanGroup(first) && first.text !== undefined && !first.isCode) {
        if (/^\s+$/.test(first.text)) {
          prefix.push(first);
          normalizedInner.shift();
          continue;
        }
        const m = /^(\s+)([\s\S]+)$/.exec(first.text);
        if (m) {
          prefix.push({ text: m[1], isCode: false });
          normalizedInner[0] = { text: m[2], isCode: false };
        }
      }
      break;
    }

    const suffix: (SpanGroup | InlineLeaf)[] = [];
    while (normalizedInner.length > 0) {
      const last = normalizedInner[normalizedInner.length - 1];
      if (!isSpanGroup(last) && last.text !== undefined && !last.isCode) {
        if (/^\s+$/.test(last.text)) {
          suffix.unshift(last);
          normalizedInner.pop();
          continue;
        }
        const m = /^([\s\S]*?)(\s+)$/.exec(last.text);
        if (m && m[1].length > 0) {
          normalizedInner[normalizedInner.length - 1] = { text: m[1], isCode: false };
          suffix.unshift({ text: m[2], isCode: false });
        }
      }
      break;
    }

    out.push(...prefix);
    if (normalizedInner.length > 0) {
      out.push({ mark: child.mark, children: normalizedInner });
    }
    out.push(...suffix);
  }
  return out;
}

function serializeSpanNodes(
  nodes: readonly (SpanGroup | InlineLeaf)[],
  escapeBlockStart: boolean,
  isAtBlockStart: { value: boolean },
): string {
  let out = '';
  const isCode = (n: SpanGroup | InlineLeaf | undefined): boolean =>
    !!n && isSpanGroup(n) && n.mark?.type.name === 'code';
  for (const [index, item] of nodes.entries()) {
    if (isSpanGroup(item)) {
      const open = item.mark ? serializeMarkOpen(item.mark) : '';
      if (open) isAtBlockStart.value = false;
      let inner = serializeSpanNodes(item.children, escapeBlockStart, isAtBlockStart);
      // Against another code span the backticks would run together: brackets keep them apart.
      const attrs = isCode(item) ? formatElement(item.mark!.attrs) : '';
      if (attrs && (isCode(nodes[index - 1]) || isCode(nodes[index + 1]))) {
        inner = `[${inner.slice(0, -attrs.length)}]${attrs}`;
      }
      const close = item.mark ? serializeMarkClose(item.mark) : '';
      // a span with nothing in braces is no span, and is left as it is
      if (item.mark?.type.name === 'ws' && close.length > 1) inner = spanText(inner);
      if (close) isAtBlockStart.value = false;
      out += `${open}${inner}${close}`;
      continue;
    }

    if (item.text !== undefined) {
      if (item.isCode) {
        out += escapeCodeSpan(item.text) + (item.codeAttrs ?? '');
      } else {
        out += escapeInlineText(item.text, escapeBlockStart && isAtBlockStart.value);
      }
      // a line of nothing but space so far is still at its start
      if (item.isCode || /[^ \t]/.test(item.text)) isAtBlockStart.value = false;
    } else if (item.node) {
      const child = item.node;
      if (child.type.name === 'hard_break') {
        out += '  \n';
        // A new line, where a `- ` or `# ` would start a list or heading.
        isAtBlockStart.value = true;
        continue;
      } else if (child.type.name === 'raw_html_inline' || child.type.name === 'note_ref' || child.type.name === 'attr_space') {
        out += String(child.attrs.raw || '');
      } else if (child.type.name === 'image') {
        const src = String(child.attrs.src || '');
        const alt = String(child.attrs.alt || '');
        const title = child.attrs.title ? ` "${String(child.attrs.title).replace(/"/g, '\\"')}"` : '';
        const attrs = formatElement(child.attrs);
        out += `![${alt}](${escapeDestination(src)}${title})${attrs}`;
      }
      isAtBlockStart.value = false;
    }
  }
  return out;
}

/** A footnote reference that starts a line, with up to three spaces before it, and the `:` after it. */
const COLON_AFTER_NOTE = /((?:^|\n) {0,3}\[\^(?:\\.|[^\\[\]\n])*\]):/g;

function serializeInline(fragment: Fragment, escapeBlockStart: boolean): string {
  const tree = buildSpanTree(breaksOutsideMarks(fragment));
  const normalized = normalizeSpanChildren(tree.children);
  const text = serializeSpanNodes(normalized, escapeBlockStart, { value: true });
  // A line that starts with `[^a]:` is a definition. Only a reference can be written so: typed text has its
  // `[` escaped.
  return escapeBlockStart ? text.replace(COLON_AFTER_NOTE, '$1\\:') : text;
}

/** Emphasis cannot end or start at a line break, so a break keeps only the marks around both sides. */
function breaksOutsideMarks(fragment: Fragment): Fragment {
  const nodes: PmNode[] = [];
  fragment.forEach((node, _offset, i) => {
    if (node.type.name !== 'hard_break') return void nodes.push(node);
    const before = i > 0 ? fragment.child(i - 1).marks : [];
    const after = i + 1 < fragment.childCount ? fragment.child(i + 1).marks : [];
    nodes.push(node.mark(node.marks.filter((m) => m.isInSet(before) && m.isInSet(after))));
  });
  return Fragment.fromArray(nodes);
}

/** Text on its own lines. A line break at either end of it cannot be written, and adds lines that pile up. */
const trimBreaks = (text: string): string => text.replace(/^(?: {2}\n)+/, '').replace(/(?: {2}\n)+$/, '');

function serializeBlockList(fragment: Fragment): string {
  const parts: string[] = [];
  // An empty paragraph cannot be written, and its blank lines would pile up.
  for (let i = 0; i < fragment.childCount; i++) {
    if (!isBlank(fragment.child(i))) parts.push(serializeBlock(fragment.child(i)));
  }
  return parts.join('\n\n');
}

function serializeTableCell(cell: PmNode): string {
  const parts: string[] = [];
  let attrs: ElementAttrs = pickElementAttrs(cell.attrs);
  cell.forEach((child) => {
    if (child.type.name !== 'paragraph') return;
    attrs = mergeElementAttrs(attrs, pickElementAttrs(child.attrs));
  });
  const span = hasElementAttrs(attrs) && !BLANK_RE.test(cell.textContent);
  for (let i = 0; i < cell.childCount; i++) {
    const child = cell.child(i);
    if (child.type.name === 'paragraph') {
      let text = serializeInline(child.content, false).replace(/\|/g, '\\|');
      // A lone hard break would end the table's line.
      if (BLANK_RE.test(text)) text = '';
      parts.push(span && text ? withSpan(text, attrs) : text);
    } else {
      // A cell holds one line of text: a heading or quote put in one keeps its text only.
      const text = (node: PmNode): void => {
        if (node.isTextblock) parts.push(serializeInline(node.content, false).replace(/\n+/g, ' ').replace(/\|/g, '\\|'));
        else node.forEach(text);
      };
      text(child);
    }
  }
  return parts.join(' ');
}

/** Only spaces and hard breaks: nothing an attribute block could follow. */
const BLANK_RE = /^[ \t\r\n]*$/;

/** `paragraph` with a span around its text that says `attrs`, outside any span already there. */
function spanned(paragraph: PmNode, attrs: ElementAttrs): PmNode {
  const ws = paragraph.type.schema.marks.ws;
  const via = attrs.lang ? null : (attrs.classes.find((c) => c === 'v' || c === 'a') ?? null);
  const outer = ws.create({ ...attrs, via, classes: attrs.classes.filter((c) => c !== via), nest: 0 });
  const content: PmNode[] = [];
  paragraph.forEach((child) => {
    const marks = child.marks.map((m) => (m.type === ws ? ws.create({ ...m.attrs, nest: m.attrs.nest + 1 }) : m));
    const at = marks.findIndex((m) => m.type === ws);
    content.push(child.mark(at < 0 ? outer.addToSet(marks) : [...marks.slice(0, at), outer, ...marks.slice(at)]));
  });
  return paragraph.type.create(null, content);
}

/**
 * `[text]{attrs}`. The text is wrapped as written, so a span already in it stays, even one that says
 * the same. The spaces at the edges of a block say nothing, so none goes inside.
 */
function withSpan(text: string, attrs: ElementAttrs): string {
  return `[${spanText(text.replace(/^[ \t]+|[ \t]+$/g, ''))}]${formatElement({ ...attrs })}`;
}

/** `text {attrs}`: the space keeps the block's attributes off the construct that ends the text. */
function withAttrs(text: string, attrs: Record<string, unknown> | ElementAttrs): string {
  const block = formatElement(attrs as Record<string, unknown>);
  if (!block) return text;
  // A space left at the end of the text would become part of it before an attribute block.
  const body = text.replace(/[ \t]+$/, '');
  return BLANK_RE.test(body) ? block : `${body} ${block}`;
}

/** An item's attributes are written at the end of its first paragraph or heading. */
function serializeListItem(item: PmNode, tight: boolean): string {
  let attrs = pickElementAttrs(item.attrs);
  const parts: string[] = [];
  for (let i = 0; i < item.childCount; i++) {
    const child = item.child(i);
    const name = child.type.name;
    if (i > 0 && isBlank(child)) continue;
    let text: string;
    if (i === 0 && (name === 'paragraph' || name === 'heading')) {
      attrs = mergeElementAttrs(attrs, pickElementAttrs(child.attrs));
      const bare = child.type.create(name === 'heading' ? { level: child.attrs.level } : null, child.content);
      // A task box stays a task box, outside any span.
      const box = /^\[[ xX]\] /.exec(child.textContent)?.[0] ?? '';
      const span = name === 'paragraph' && hasElementAttrs(attrs) && !BLANK_RE.test(child.textContent.slice(box.length));
      text = span
        ? box + withSpan(serializeBlock(bare.cut(box.length)), attrs)
        : (name === 'heading' ? withAttrs(serializeBlock(bare), attrs) : serializeBlock(bare)).replace(
            /^\\\[([ xX])\\\](?= )/,
            '[$1]',
          );
    } else {
      if (i === 0 && hasElementAttrs(attrs)) parts.push(formatElement({ ...attrs }), '\n');
      text = serializeBlock(child);
    }
    // A nested list needs no blank line, and one would make a tight list loose. An empty first item
    // would without it underline the text above as a heading.
    const nested = (name === 'bullet_list' || name === 'ordered_list') && child.firstChild!.textContent !== '';
    // A `{...}` line stays with the block it marks.
    const marked = item.child(i - 1 < 0 ? 0 : i - 1).type.name === 'attr_line' && name !== 'paragraph';
    if (i > 0) parts.push(tight && (nested || marked) ? '\n' : '\n\n');
    parts.push(text);
  }
  return parts.join('');
}

/** A list's, table's or rule's attributes go on their own line above it. */
function withLineAbove(text: string, node: PmNode): string {
  const block = formatElement(node.attrs);
  return block ? `${block}\n${text}` : text;
}

export function serializeBlock(node: PmNode): string {
  switch (node.type.name) {
    case 'front_matter':
      return String(node.attrs.raw || '');

    case 'paragraph': {
      // White space at the start of a paragraph says nothing, and would end a list item's indent early or make
      // the paragraph a code block.
      const text = trimBreaks(serializeInline(node.content, true)).replace(/^[ \t]+/, '');
      if (BLANK_RE.test(text)) return '';
      const attrs = pickElementAttrs(node.attrs);
      return hasElementAttrs(attrs) ? withSpan(text, attrs) : text;
    }

    case 'attr_line':
      return String(node.attrs.raw || '');

    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
      // A heading is one line.
      const text = trimBreaks(serializeInline(node.content, false)).replace(/(?: {2}\n)+/g, ' ');
      return withAttrs(`${'#'.repeat(level)} ${text}`, node.attrs);
    }

    case 'horizontal_rule':
      return withLineAbove('---', node);

    case 'note_def':
      return node.textContent;

    case 'raw_html_block':
      return String(node.attrs.raw || '');

    case 'gloss_block': {
      let fence = String(node.attrs.fence || '```');
      // a fence written as ```` ```gloss ```` says `.gloss` by that word, and is saved so
      const info = String(node.attrs.info || '');
      const bare = info.trim().split(/\s+/)[0] === 'gloss';
      const classes = node.attrs.classes as string[];
      const attrs = formatElement(bare ? { ...node.attrs, classes: classes.filter((c) => c !== 'gloss') } : node.attrs);
      const raw = String(node.attrs.raw || '');
      // a line of the text must not close the block
      while (new RegExp(`^ {0,3}${fence}`, 'm').test(raw)) fence += fence[0];
      const open = bare ? `${fence}${[info.trimEnd(), attrs].filter(Boolean).join(' ')}` : `${fence}${attrs || info}`;
      return raw.length > 0 ? `${open}\n${raw}\n${fence}` : `${open}\n${fence}`;
    }

    case 'code_block': {
      const text = node.textContent;
      let fence = String(node.attrs.fence || '');
      const info = String(node.attrs.info || '');
      const attrs = formatElement(node.attrs);
      // Indented code cannot begin or end with a blank line.
      if (!fence && !info && !attrs && !/^[ \t]*\n|\n[ \t]*$/.test(text)) {
        return text
          .split('\n')
          .map((l) => (l.length > 0 ? '    ' + l : ''))
          .join('\n');
      }
      if (!fence) fence = '```';
      const fc = fence[0];
      while (text.includes(fence)) fence += fc;
      const open = attrs ? `${fence}${info ? info + ' ' : ''}${attrs}` : `${fence}${info}`;
      return text.length > 0 ? `${open}\n${text}\n${fence}` : `${open}\n${fence}`;
    }

    case 'blockquote': {
      const inner = serializeBlockList(node.content);
      return inner
        .split('\n')
        .map((l) => (l.length > 0 ? '> ' + l : '>'))
        .join('\n');
    }

    case 'fenced_div': {
      const fence = divFence(node, String(node.attrs.fence || ':::'));
      const attrs =
        formatAttrBlock({
          id: node.attrs.id,
          classes: node.attrs.classes,
          via: node.attrs.via,
          lang: node.attrs.lang,
          dir: node.attrs.dir,
          extraAttrs: node.attrs.extraAttrs,
        }) || '{}';
      const inner = serializeBlockList(node.content);
      return `${fence} ${attrs}\n\n${inner}\n\n${fence}`;
    }

    case 'bullet_list': {
      const bullet = String(node.attrs.bullet || '-');
      const tight = node.attrs.tight !== false;
      const sep = tight ? '\n' : '\n\n';
      const items: string[] = [];
      for (let i = 0; i < node.childCount; i++) {
        const item = node.child(i);
        const itemText = serializeListItem(item, tight);
        const lines = itemText.split('\n');
        items.push(
          lines.map((l, idx) => (idx === 0 ? `${bullet} ${l}` : l.length > 0 ? `  ${l}` : '')).join('\n'),
        );
      }
      return withLineAbove(items.join(sep), node);
    }

    case 'ordered_list': {
      const order = Number(node.attrs.order) || 1;
      const tight = node.attrs.tight !== false;
      const sep = tight ? '\n' : '\n\n';
      const items: string[] = [];
      for (let i = 0; i < node.childCount; i++) {
        const item = node.child(i);
        const prefix = `${order + i}. `;
        const pad = ' '.repeat(prefix.length);
        const itemText = serializeListItem(item, tight);
        const lines = itemText.split('\n');
        items.push(
          lines.map((l, idx) => (idx === 0 ? `${prefix}${l}` : l.length > 0 ? `${pad}${l}` : '')).join('\n'),
        );
      }
      return withLineAbove(items.join(sep), node);
    }

    case 'table': {
      const rows: string[] = [];
      for (let r = 0; r < node.childCount; r++) {
        const row = node.child(r);
        const cells: string[] = [];
        const aligns: (string | null)[] = [];
        for (let c = 0; c < row.childCount; c++) {
          const cell = row.child(c);
          cells.push(serializeTableCell(cell));
          if (r === 0) {
            const span = Math.max(1, Number(cell.attrs.colspan) || 1);
            const a = cell.attrs.align;
            const normAlign = a === 'left' || a === 'center' || a === 'right' ? a : null;
            for (let s = 0; s < span; s++) aligns.push(normAlign);
          }
        }
        rows.push(`| ${cells.join(' | ')} |`);
        if (r === 0) {
          const seps = aligns.map((a) =>
            a === 'left' ? ':---' : a === 'center' ? ':---:' : a === 'right' ? '---:' : '---',
          );
          rows.push(`| ${seps.join(' | ')} |`);
        }
      }
      return withLineAbove(rows.join('\n'), node);
    }

    default:
      return node.textContent;
  }
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function computeBlockChanges(
  prev: SerializePrev,
  prevNorm: string,
  newNorm: string,
  newEntries: readonly InitialBlockEntry[],
  newSeps: readonly string[],
  newTrailingSep: string,
  eol: '\n' | '\r\n',
): TextChange[] {
  const oldEntries = prev.blockEntries;
  const oldLen = oldEntries.length;
  const newLen = newEntries.length;

  let prefixCount = 0;
  while (
    prefixCount < oldLen &&
    prefixCount < newLen &&
    oldEntries[prefixCount].node === newEntries[prefixCount].node &&
    oldEntries[prefixCount].raw === newEntries[prefixCount].raw &&
    (prefixCount === 0
      ? oldEntries[0].mdNormFrom === newEntries[0].mdNormFrom
      : prevNorm.slice(oldEntries[prefixCount - 1].mdNormTo, oldEntries[prefixCount].mdNormFrom) ===
        newSeps[prefixCount])
  ) {
    prefixCount++;
  }

  if (prefixCount === oldLen && prefixCount === newLen && prev.trailingSep === newTrailingSep) {
    return [];
  }

  let suffixCount = 0;
  while (
    suffixCount < oldLen - prefixCount &&
    suffixCount < newLen - prefixCount &&
    oldEntries[oldLen - 1 - suffixCount].node === newEntries[newLen - 1 - suffixCount].node &&
    oldEntries[oldLen - 1 - suffixCount].raw === newEntries[newLen - 1 - suffixCount].raw &&
    (suffixCount === 0
      ? prev.trailingSep === newTrailingSep
      : prevNorm.slice(
          oldEntries[oldLen - 1 - suffixCount].mdNormTo,
          oldEntries[oldLen - suffixCount].mdNormFrom,
        ) === newSeps[newLen - suffixCount])
  ) {
    suffixCount++;
  }

  const oldStartNorm =
    prefixCount === 0
      ? 0
      : prefixCount < oldLen
        ? oldEntries[prefixCount - 1].mdNormTo
        : oldEntries[oldLen - 1].mdNormTo;
  const oldEndNorm =
    suffixCount === 0
      ? prevNorm.length
      : oldEntries[oldLen - suffixCount].mdNormFrom;

  const newStartNorm =
    prefixCount === 0
      ? 0
      : prefixCount < newLen
        ? newEntries[prefixCount - 1].mdNormTo
        : newEntries[newLen - 1].mdNormTo;
  const newEndNorm =
    suffixCount === 0
      ? newNorm.length
      : newEntries[newLen - suffixCount].mdNormFrom;

  // Narrow by common UTF-16 prefix and suffix inside the changed span
  let oStart = oldStartNorm;
  let oEnd = oldEndNorm;
  let nStart = newStartNorm;
  let nEnd = newEndNorm;

  while (oStart < oEnd && nStart < nEnd && prevNorm.charCodeAt(oStart) === newNorm.charCodeAt(nStart)) {
    oStart++;
    nStart++;
  }
  if (oStart > oldStartNorm && isLowSurrogate(prevNorm.charCodeAt(oStart))) {
    oStart--;
    nStart--;
  }

  while (oEnd > oStart && nEnd > nStart && prevNorm.charCodeAt(oEnd - 1) === newNorm.charCodeAt(nEnd - 1)) {
    oEnd--;
    nEnd--;
  }
  if (oEnd < oldEndNorm && isHighSurrogate(prevNorm.charCodeAt(oEnd - 1))) {
    oEnd++;
    nEnd++;
  }

  const insertNorm = newNorm.slice(nStart, nEnd);
  const insert = eol === '\r\n' ? insertNorm.replace(/\n/g, '\r\n') : insertNorm;

  return [
    {
      from: prev.lineIndex.normToOrig(oStart),
      to: prev.lineIndex.normToOrig(oEnd),
      insert,
    },
  ];
}

/** Origins whose raw is known to leave no div open. */
const selfContained = new WeakSet<BlockOrigin>();

/** `raw` plus the closing lines its divs lack. A div with no closer would take in whatever is written after it. */
function closeDivs(raw: string): string {
  const fences = raw.match(/:{3,}/g);
  if (!fences) return raw;
  // as long as the longest fence, so that each line added closes the innermost div still open
  const closer = fences.reduce((a, b) => (b.length > a.length ? b : a));
  let closed = raw;
  for (let i = 0; i < fences.length; i++) {
    const lines = closed.split('\n').length;
    const tokens = getParser().parse(`${closed}\n\nx\n`, {});
    // the probe line comes out as a paragraph of its own once nothing before it is open
    if (tokens.some((t) => t.type === 'paragraph_open' && t.level === 0 && t.map![0] === lines + 1)) break;
    closed += `\n${closer}`;
  }
  return closed;
}

/** What the text says about one top-level block, apart from the block's node. */
export interface TextState {
  blocks: readonly BlockOrigin[];
  trailingSep: string;
  hasBom: boolean;
  eol: '\n' | '\r\n';
  references: References;
  /** The exact text of a state that was loaded rather than written here, such as one with mixed line ends. */
  text?: string;
}

export function textStateOf(prev: SerializePrev): TextState {
  return states.get(prev) ?? readState(prev);
}

/** The state each assembled document was built from, so a keystroke does not collect it again. */
const states = new WeakMap<SerializePrev, TextState>();

function readState(prev: SerializePrev): TextState {
  const blocks: BlockOrigin[] = [];
  prev.doc.forEach((node) => blocks.push(prev.origins.get(node) ?? { raw: serializeBlock(node), sepBefore: '\n\n' }));
  return {
    blocks,
    trailingSep: prev.trailingSep,
    hasBom: prev.hasBom,
    eol: prev.eol,
    references: prev.references,
    text: prev.text,
  };
}

/** The serialized form of `doc` when its text is `state`. `blockChanges` leads from `prev` to it. */
export function assembleDoc(doc: PmNode, state: TextState, prev: SerializePrev): SerializedDoc {
  const { hasBom, eol, trailingSep, references } = state;
  const origins = new WeakMap<PmNode, BlockOrigin>();
  const entries: InitialBlockEntry[] = [];
  const seps: string[] = [];
  const parts: string[] = [];
  let normCursor = 0;
  let pmCursor = 0;
  doc.forEach((node, _offset, i) => {
    const origin = state.blocks[i];
    const { raw, sepBefore } = origin;
    parts.push(sepBefore, raw);
    seps.push(sepBefore);
    const mdNormFrom = normCursor + sepBefore.length;
    const mdNormTo = mdNormFrom + raw.length;
    normCursor = mdNormTo;
    origins.set(node, origin);
    entries.push({ node, pmFrom: pmCursor, pmTo: pmCursor + node.nodeSize, mdNormFrom, mdNormTo, raw });
    pmCursor += node.nodeSize;
  });
  parts.push(trailingSep);

  const norm = parts.join('');
  const body = eol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
  const markdown = state.text ?? (hasBom ? '\uFEFF' + body : body);
  const lineIndex = new LineIndex(markdown, norm, hasBom, eol);
  const blockChanges = computeBlockChanges(prev, prev.norm, norm, entries, seps, trailingSep, eol);

  let cachedSourceMap: SourceMap | undefined;
  const assembled: SerializedDoc = {
    doc,
    markdown,
    norm,
    origins,
    blockEntries: entries,
    trailingSep,
    references,
    text: state.text,
    lineIndex,
    hasBom,
    eol,
    blockChanges,
    get sourceMap(): SourceMap {
      if (!cachedSourceMap) cachedSourceMap = new SourceMap(entries, lineIndex);
      return cachedSourceMap;
    },
  };
  states.set(assembled, state);
  return assembled;
}

/** `node` with the attributes of its text said by a span, however they were written. */
function asSpan(node: PmNode): PmNode {
  const name = node.type.name;
  const attrs = pickElementAttrs(node.attrs);
  if (!hasElementAttrs(attrs)) return node;
  if (name === 'paragraph') return BLANK_RE.test(node.textContent) ? node : spanned(node, attrs);
  if (name !== 'list_item' && name !== 'table_cell' && name !== 'table_header') return node;
  const first = node.firstChild;
  if (first?.type.name !== 'paragraph' || BLANK_RE.test(first.textContent)) return node;
  const inner = first.type.create(mergeElementAttrs(attrs, pickElementAttrs(first.attrs)), first.content);
  return node.type.create(
    { ...node.attrs, id: null, classes: [], lang: null, dir: null, extraAttrs: [] },
    node.content.replaceChild(0, inner),
  );
}

/** A node as the text can say it: without nesting depth, edge spaces or empty paragraphs. */
function meaning(written: PmNode): unknown {
  const node = asSpan(written);
  const marks = (n: PmNode) => n.marks.map((m) => [m.type.name, { ...m.attrs, nest: 0, stuck: false }]);
  if (node.isText) return { text: node.text, marks: marks(node) };
  const children: unknown[] = [];
  node.forEach((child) => {
    if (child.type.name === 'paragraph' && child.content.size === 0 && node.childCount > 1) return;
    const value = meaning(child);
    const last = children[children.length - 1] as { text?: string; marks: unknown } | undefined;
    const next = value as { text?: string; marks: unknown };
    if (last?.text !== undefined && next.text !== undefined && JSON.stringify(last.marks) === JSON.stringify(next.marks)) {
      last.text += next.text;
    } else {
      children.push(value);
    }
  });
  if (node.isTextblock && !node.type.spec.code) {
    const first = children[0] as { text?: string } | undefined;
    if (first?.text !== undefined) first.text = first.text.replace(/^[ \t]+/, '');
    const last = children[children.length - 1] as { text?: string } | undefined;
    if (last?.text !== undefined) last.text = last.text.replace(/[ \t]+$/, '');
  }
  return {
    type: node.type.name,
    // whether a definition takes a line's attributes is read from the text around it
    attrs:
      node.type.name === 'attr_line'
        ? { raw: node.attrs.raw }
        // a div's fence is as long as what it holds needs, which says nothing
        : node.type.name === 'fenced_div'
          ? { ...node.attrs, fence: undefined }
          : node.attrs,
    marks: marks(node),
    children: children.filter((c) => (c as { text?: string }).text !== ''),
  };
}

/** A paragraph that writes nothing: empty, or holding only spaces and line breaks. */
const isBlank = (node: PmNode): boolean => {
  if (node.type.name !== 'paragraph') return false;
  if (node.content.size === 0) return true;
  let blank = true;
  node.forEach((child) => {
    blank &&= child.type.name === 'hard_break' || (child.isText && !/[^ \t]/.test(child.text!) && child.marks.length === 0);
  });
  return blank;
};

const meaningOf = (nodes: readonly PmNode[]): string => JSON.stringify(nodes.filter((n) => !isBlank(n)).map(meaning));

interface Meaning {
  type?: string;
  text?: string;
  children?: Meaning[];
}

/** The meaning of a block without the spaces and breaks that a writer may drop beside a line break. */
function said(node: PmNode): string {
  const trim = (value: Meaning): Meaning => {
    if (!value.children) return value;
    const children = value.children.map(trim);
    const isBreak = (i: number) => children[i]?.type === 'hard_break';
    children.forEach((child, i) => {
      if (child.text === undefined) return;
      if (isBreak(i - 1)) child.text = child.text.replace(/^[ \t]+/, '');
      if (isBreak(i + 1)) child.text = child.text.replace(/[ \t]+$/, '');
    });
    const kept = children.filter((child) => child.text !== '');
    while (kept[0]?.type === 'hard_break') kept.shift();
    while (kept[kept.length - 1]?.type === 'hard_break') kept.pop();
    return { ...value, children: kept };
  };
  return JSON.stringify(trim(meaning(node) as Meaning));
}

interface Candidate {
  blocks: ParsedDoc['blockEntries'];
  origins: ParsedDoc['origins'];
  trailing: string;
}

/** `text` read as a run of body blocks, or null when it cannot be. */
function readBlocks(text: string, references: References): Candidate | null {
  // The leading line keeps a rule at the start from being read as front matter.
  const parsed = parseFwmd('\n' + text, references);
  if (!parsed.ok) return null;
  const blocks = parsed.blockEntries.filter((e) => !parsed.origins.get(e.node)?.syntheticEmpty);
  return { blocks, origins: parsed.origins, trailing: blocks.length ? parsed.trailingSep : parsed.trailingSep.slice(1) };
}

const asBlankLine = (sep: string): string => (sep.trim() ? sep : '\n\n');

/** A separator that also keeps what a removed one said, such as link definitions. */
function carry(kept: string, sep: string): string {
  if (!kept) return sep;
  return `${sep.includes('\n') ? sep.replace(/\n+$/, '') : sep}\n\n${kept}\n\n`;
}

interface Run {
  nodes: readonly PmNode[];
  /** The text of each node that needs no canonical serialization. */
  origins: (BlockOrigin | undefined)[];
}

/** Whether a list comes before block `j`, with nothing but `{...}` lines between. */
function afterList(nodes: readonly PmNode[], j: number): boolean {
  let i = j - 1;
  while (i >= 0 && nodes[i].type.name === 'attr_line') i--;
  return !!nodes[i]?.type.name.endsWith('_list');
}

/** Whether block `j` is indented code that would be read as part of the list or definition now above it. */
function swallowed(nodes: readonly PmNode[], j: number): boolean {
  const node = nodes[j];
  if (node.type.name !== 'code_block' || node.attrs.fence) return false;
  let i = j - 1;
  while (i >= 0 && isBlank(nodes[i])) i--;
  return isListOrNote(nodes[i]);
}

const isListOrNote = (node: PmNode | undefined): boolean => !!node && /_list$|^note_def$/.test(node.type.name);

/** Whether block `j` is a list whose empty first item, right under a paragraph, would make that a heading. */
function underlines(nodes: readonly PmNode[], j: number): boolean {
  return nodes[j].type.name === 'bullet_list' && nodes[j].firstChild!.textContent === '' && nodes[j - 1]?.type.name === 'paragraph';
}

/**
 * `text` without the indent of its first line. A fence or list is read relative to that indent, so each of its
 * lines loses as much.
 */
function unindent(text: string): string {
  const indent = /^ {1,3}(?! )/.exec(text)?.[0].length;
  if (!indent) return text;
  const relative = /^ *(```|~~~|[-+*][ \t]|\d+[.)][ \t])/.test(text);
  return text.replace(new RegExp(`^ {1,${indent}}`, relative ? 'gm' : ''), '');
}

/**
 * Writes the blocks `next` in place of the blocks `old`. What the edit changed is applied to the old
 * text; the result is used only if it reads back as the new blocks.
 */

function rewrite(
  old: Run,
  next: Run,
  hints: ReadonlyMap<PmNode, BlockOrigin> | undefined,
  head: boolean,
  tail: string | null,
  references: References,
): { blocks: BlockOrigin[]; trailing: string | null; rewritten: Lossy[] } {
  const unchanged = new Map<PmNode, BlockOrigin>();
  old.nodes.forEach((n, i) => unchanged.set(n, old.origins[i]!));
  const stays = new Set(next.nodes);
  // An empty paragraph is not written, so it has no separator: that of the next block spans it.
  const firstSolid = next.nodes.findIndex((n) => !isBlank(n));
  const firstOld = old.nodes.findIndex((n) => !isBlank(n));
  const firstSep = old.origins[firstOld]?.sepBefore ?? '';

  // Changed blocks of the two sides, paired in order, so a rewritten block keeps its separator.
  // Empty paragraphs write nothing, so none takes a block's place or its separator.
  const replaced = old.nodes.map((n, i) => (stays.has(n) || isBlank(n) ? -1 : i)).filter((i) => i >= 0);
  const added = next.nodes.map((n, i) => (unchanged.has(n) || isBlank(n) ? -1 : i)).filter((i) => i >= 0);
  const partner = new Map<number, number>(added.slice(0, replaced.length).map((n, i) => [n, replaced[i]]));
  // What preceded each block that goes without a replacement, such as link definitions.
  let kept = replaced
    .slice(added.length)
    // What precedes the first block of the document stays with whichever block is first.
    .filter((i) => !head || firstSolid < 0 || i !== firstOld)
    .map((i) => ({ i, text: old.origins[i]!.sepBefore.trim() }))
    .filter(({ text }) => text);
  const together = (all: typeof kept) => all.map(({ text }) => text).join('\n\n');

  const dedent = new Set<number>();
  const seps = next.nodes.map((node, j) => {
    const same = unchanged.get(node);
    const from = partner.get(j);
    let sep = same ? same.sepBefore : from !== undefined ? old.origins[from]!.sepBefore : '\n\n';
    if (isBlank(node)) return '';
    // What precedes the first block of the document stays above, with whichever block is now first.
    if (head && j > firstSolid && (same ? node === old.nodes[firstOld] : from === firstOld)) sep = '\n\n';
    // The first block keeps what its own separator says, after that of the blocks removed above it.
    if (j === firstSolid && head) {
      const at = same ? old.nodes.indexOf(node) : (from ?? -1);
      const above = together(kept.filter(({ i }) => i < at));
      kept = kept.filter(({ i }) => i >= at);
      const more = [above, sep === firstSep ? '' : sep.trim()].filter(Boolean).join('\n\n');
      return more ? carry(more, firstSep) : firstSep;
    }
    if (j === 0) return sep;
    if (kept.length) {
      sep = carry(together(kept), sep);
      kept = [];
    }
    // A block whose `{...}` line has gone from above it must not run into the text now there.
    const was = same ? old.nodes[old.nodes.indexOf(node) - 1] : undefined;
    if (was?.type.name === 'attr_line' && next.nodes[j - 1] !== was && !/^\r?\n[ \t]*\r?\n/.test(sep)) sep = `\n${sep}`;
    // Nor keep an indent that would now put it into a list above.
    if (was?.type.name === 'attr_line' && next.nodes[j - 1] !== was && afterList(next.nodes, j)) {
      sep = sep.replace(/[ \t]+$/, '');
      dedent.add(j);
    }
    if (underlines(next.nodes, j) && !/\n[ \t>]*\r?\n/.test(sep)) return '\n\n';
    return sep.includes('\n') ? sep : '\n\n';
  });
  let end = tail;
  if (kept.length) end = carry(together(kept), end ?? '');

  const oldTexts = old.nodes.map((n, i) => (stays.has(n) ? old.origins[i]!.raw : serializeBlock(n)));
  const newTexts = next.nodes.map((n, j) => {
    let text = unchanged.get(n)?.raw ?? hints?.get(n)?.raw ?? serializeBlock(n);
    // Code newly below a list or definition is fenced, so that it stays code.
    if (swallowed(next.nodes, j) && !isListOrNote(unchanged.has(n) ? old.nodes[old.nodes.indexOf(n) - 1] : undefined)) {
      text = serializeBlock(n.type.create({ ...n.attrs, fence: '```' }, n.content));
    }
    return dedent.has(j) ? unindent(text) : text;
  });
  const join = (texts: readonly string[], sepAt: (i: number) => string, after: string | null) =>
    texts.map((t, i) => sepAt(i) + t).join('') + (after ?? '');
  const base = join(oldTexts, (i) => old.origins[i]!.sepBefore, tail);
  const ours = join(old.origins.map((o) => o!.raw), (i) => old.origins[i]!.sepBefore, tail);
  const theirs = join(newTexts, (i) => seps[i], end);
  // What follows the last block, such as a link definition, must not run into a changed one.
  const last = next.nodes[next.nodes.length - 1];
  const apart = end?.trim() && !unchanged.has(last) ? `\n\n${end.replace(/^\n+/, '')}` : end;
  // A `{...}` line would become the end of a changed paragraph written right above it.
  const touches = (i: number) =>
    !unchanged.has(next.nodes[i]) || (next.nodes[i].type.name === 'attr_line' && !unchanged.has(next.nodes[i - 1]));
  const spaced = join(newTexts, (i) => (i > 0 && touches(i) ? asBlankLine(seps[i]) : seps[i]), apart);

  // Containers are patched inside, unless their text was just typed as source.
  const patched = new Map<number, Patched>();
  for (const j of added) {
    const i = partner.get(j);
    if (i === undefined || hints?.has(next.nodes[j])) continue;
    const inside = patchContainer(old.nodes[i], old.origins[i]!.raw, next.nodes[j], containerTools(references));
    if (inside) patched.set(j, inside);
  }
  const structural = () =>
    added.length > 0 && patched.size === added.length
      ? join(
          newTexts.map((t, j) => patched.get(j)?.raw ?? t),
          (i) => seps[i],
          apart,
        )
      : null;
  // Text typed as source is taken as typed.
  const typed = added.length > 0 && added.every((j) => hints?.has(next.nodes[j]));

  const wanted = meaningOf(next.nodes);
  let canonical: string | undefined;
  const reads = (text: string): Candidate | null => {
    const read = readBlocks(text, references);
    if (!read) return null;
    const got = meaningOf(read.blocks.map((b) => b.node));
    if (got === wanted) return read;
    // Some documents cannot be written exactly; accept what our own serialization would say.
    canonical ??= meaningOf(readBlocks(spaced, references)?.blocks.map((b) => b.node) ?? []);
    return got === canonical ? read : null;
  };

  const solid = next.nodes.filter((n) => !isBlank(n)).length;
  let chosen: Candidate | null = null;
  let used = -1;
  const attempts = [
    structural,
    () => mergeEdit(base, ours, theirs, 'before'),
    () => mergeEdit(base, ours, theirs, 'after'),
    () => mergeEdit(base, ours, spaced, 'before'),
    () => theirs,
    () => spaced,
  ];
  for (let i = typed ? 4 : 0; i < attempts.length; i++) {
    const text = attempts[i]();
    if (text === null) continue;
    const read = reads(text);
    if (read && read.blocks.length === solid) {
      chosen = read;
      used = i;
      break;
    }
  }
  // The changed blocks whose own way of writing was not kept. Blocks without a partner, such as one
  // joined into the block before it, count with the last.
  const lossy = (j: number): Lossy => {
    const own = j === added[added.length - 1] ? replaced.slice(added.length - 1) : [];
    if (!own.length && partner.has(j)) own.push(partner.get(j)!);
    return {
      node: next.nodes[j],
      split: j === added[replaced.length - 1] ? added.slice(replaced.length).map((i) => next.nodes[i]) : [],
      raw: own.map((i) => old.origins[i]!.raw).join('\n\n'),
      held: own.map((i) => serializeBlock(old.nodes[i])).join('\n\n'),
    };
  };
  let rewritten: Lossy[] = [];
  if (used === 0) {
    rewritten = added.filter((j) => patched.get(j)?.rewritten).map(lossy);
  } else if (used < 0) {
    // Nothing reads back as what is shown.
    rewritten = added.map((j) => ({ ...lossy(j), inexact: true }));
  } else if (!typed && used > 3) {
    rewritten = added
      .filter((j) => partner.has(j))
      .map(lossy)
      .filter(({ raw, held }) => raw !== held);
  }

  // A block that reads only as our own writing of it would, not as it is shown, is reported too.
  if (chosen && used >= 0) {
    const read = chosen.blocks;
    next.nodes
      .map((node, j) => ({ node, j }))
      .filter(({ node }) => !isBlank(node))
      .forEach(({ node, j }, k) => {
        // Only for what this edit changed: a block left as it was has been reported already.
        if (!added.includes(j) || said(node) === said(read[k].node)) return;
        rewritten = [...rewritten.filter((r) => r.node !== node), { ...lossy(j), inexact: true }];
      });
  }

  let k = 0;
  const blocks = next.nodes.map((node, j): BlockOrigin => {
    if (isBlank(node)) return { raw: '', sepBefore: '' };
    const entry = chosen?.blocks[k++];
    if (!entry) return { raw: newTexts[j], sepBefore: j === firstSolid ? seps[j] : asBlankLine(seps[j]) };
    let sepBefore = chosen!.origins.get(entry.node)!.sepBefore;
    if (k === 1) sepBefore = sepBefore.slice(1);
    if (j > firstSolid && !sepBefore.includes('\n')) sepBefore = asBlankLine(seps[j]);
    // A line break the edit left at the end of the text above must not widen the gap.
    const usual = seps[j].includes('\n') ? seps[j] : '\n\n';
    // The blank line that parts a `{...}` line from the text around it stays.
    const above = chosen!.blocks[k - 2]?.raw ?? '';
    const line = node.type.name === 'attr_line' || /(^|\n)[ \t]*\{[^{}\n]*\}[ \t]*$/.test(above);
    if (!typed && !line && j > firstSolid && !sepBefore.trim() && !usual.trim() && sepBefore.length > usual.length) sepBefore = usual;
    return { raw: entry.raw, sepBefore };
  });
  let trailing = end === null ? null : chosen ? chosen.trailing : apart;
  if (trailing !== null && end !== null && !trailing.trim() && !end.trim() && trailing.length > end.length) trailing = end;
  return { blocks, trailing, rewritten };
}

/**
 * Writes the blocks `next` over the blocks `old`, rewriting only the run around those that differ.
 * `trailing` is the text after the last block.
 */
function splice(
  old: readonly PmNode[],
  origins: readonly BlockOrigin[],
  next: readonly PmNode[],
  trailing: string,
  hints: ReadonlyMap<PmNode, BlockOrigin> | undefined,
  references: References,
): { blocks: BlockOrigin[]; trailing: string; rewritten: Lossy[] } {
  let prefix = 0;
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++;
  if (prefix === old.length && prefix === next.length) return { blocks: [...origins], trailing, rewritten: [] };
  let suffix = 0;
  while (
    suffix < old.length - prefix &&
    suffix < next.length - prefix &&
    old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix++;
  }
  // One written block on each side shows whether the new text runs into its neighbors.
  let from = Math.max(0, prefix - 1);
  while (from > 0 && isBlank(old[from])) from--;
  let kept = Math.max(0, suffix - 1);
  while (kept > 0 && isBlank(old[old.length - kept - 1])) kept--;
  const result = rewrite(
    { nodes: old.slice(from, old.length - kept), origins: origins.slice(from, old.length - kept) },
    { nodes: next.slice(from, next.length - kept), origins: [] },
    hints,
    from === 0,
    kept === 0 ? trailing : null,
    references,
  );
  return {
    blocks: [...origins.slice(0, from), ...result.blocks, ...origins.slice(old.length - kept)],
    trailing: result.trailing ?? trailing,
    rewritten: result.rewritten,
  };
}

/**
 * The text of `blocks` with a closer for each div that would take in what is written after it. Only a
 * top-level div can reach past its own block: a quote or list item ends what is open inside it.
 */
function closeFollowed(nodes: readonly PmNode[], blocks: readonly BlockOrigin[]): BlockOrigin[] {
  if (!nodes.some((node) => node.type.name === 'fenced_div')) return [...blocks];
  let last = nodes.length - 1;
  while (last > 0 && isBlank(nodes[last])) last--;
  return blocks.map((block, i) => {
    if (i >= last || nodes[i].type.name !== 'fenced_div' || selfContained.has(block)) return block;
    const raw = closeDivs(block.raw);
    const closed = raw === block.raw ? block : { ...block, raw };
    selfContained.add(closed);
    return closed;
  });
}

/** Closes, before the edit is applied, each untouched div that the edit puts something after. */
function closeOld(old: readonly PmNode[], next: readonly PmNode[], blocks: readonly BlockOrigin[]): BlockOrigin[] {
  const was = new Map(old.map((node, i) => [node, blocks[i]]));
  const closed = closeFollowed(next, next.map((node) => was.get(node) ?? { raw: '', sepBefore: '' }));
  const now = new Map(next.map((node, j) => [node, closed[j]]));
  return old.map((node, i) => now.get(node) ?? blocks[i]);
}

const containerTools = (references: References): ContainerTools => ({
  references,
  serialize: serializeBlock,
  splice: (old, origins, next, trailing) => {
    const result = splice(old, origins, next, trailing, undefined, references);
    return { ...result, rewritten: result.rewritten.length > 0 };
  },
});

/**
 * Serializes `doc`, an edited form of `prev.doc`. Blocks the edit left alone keep their text, and a
 * changed block keeps whatever of its text the edit did not touch. `hints` give the text of blocks
 * that were just read from source. Nothing is refused: `rewritten` names a block that could only be
 * written canonically, so the way its author wrote it may be gone.
 */
export function serializeFwmd(
  doc: PmNode,
  prev: SerializePrev,
  hints?: ReadonlyMap<PmNode, BlockOrigin>,
): SerializedDoc & { rewritten: RewrittenBlock[] } {
  const state = textStateOf(prev);
  const oldNodes: PmNode[] = [];
  const newNodes: PmNode[] = [];
  prev.doc.forEach((n) => oldNodes.push(n));
  doc.forEach((n) => newNodes.push(n));

  if (oldNodes.length === newNodes.length && oldNodes.every((n, i) => n === newNodes[i])) {
    return Object.assign(assembleDoc(doc, state, prev), { rewritten: [] });
  }

  const isFront = (n: PmNode | undefined) => n?.type.name === 'front_matter';
  const oldFront = isFront(oldNodes[0]) ? 1 : 0;
  const newFront = isFront(newNodes[0]) ? 1 : 0;
  const front: BlockOrigin[] = newFront
    ? [newNodes[0] === oldNodes[0] ? state.blocks[0] : { raw: String(newNodes[0].attrs.raw || ''), sepBefore: '' }]
    : [];

  defined = state.references;
  const result = splice(
    oldNodes.slice(oldFront),
    closeOld(oldNodes.slice(oldFront), newNodes.slice(newFront), state.blocks.slice(oldFront)),
    newNodes.slice(newFront),
    state.trailingSep,
    hints,
    state.references,
  );
  const body = closeFollowed(newNodes.slice(newFront), result.blocks);
  const trailingSep = result.trailing;
  // Front matter and the text after it must stay on separate lines.
  const first = body.findIndex((b) => b.raw);
  if (front.length && first >= 0 && !body[first].sepBefore.includes('\n')) {
    body[first] = { raw: body[first].raw, sepBefore: '\n\n' };
  }
  // A `---` break that comes to open the file, with a line further down to close it, would be read
  // as front matter.
  if (!front.length && first === 0 && newNodes[0].type.name === 'horizontal_rule' && !body[0].sepBefore) {
    const text = body.map((b) => b.sepBefore + b.raw).join('') + trailingSep;
    if (FM_RE.test(text)) body[0] = { ...body[0], raw: body[0].raw.replace(/^-{3,}/, '***') };
  }

  const next: TextState = { ...state, blocks: [...front, ...body], trailingSep, text: undefined };
  const written = assembleDoc(doc, next, prev);
  const rewritten = result.rewritten.flatMap(({ node, split, raw, held, inexact = false }): RewrittenBlock[] => {
    const entry = written.blockEntries.find((e) => e.node === node);
    if (!entry || (entry.raw === raw && !inexact)) return [];
    const tails = written.blockEntries.filter((e) => split.includes(e.node));
    const text = [entry, ...tails].map((e) => e.raw).join('\n\n');
    const removed = removedWords(raw, held, text);
    // A change of block markers alone, as from making a paragraph a heading or splitting it, loses
    // nothing.
    if (!inexact && !removed.length && content(raw) === content(text)) return [];
    const [before, after] = differingLines(raw, text);
    return [
      {
        type: node.type.name,
        line: written.norm.slice(0, entry.mdNormFrom).split('\n').length,
        from: written.lineIndex.normToOrig(entry.mdNormFrom),
        to: written.lineIndex.normToOrig((tails[tails.length - 1] ?? entry).mdNormTo),
        before,
        after,
        removed,
        inexact,
      },
    ];
  });
  return Object.assign(written, { rewritten });
}
