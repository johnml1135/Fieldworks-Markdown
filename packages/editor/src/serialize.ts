import type { Fragment, Mark, Node as PmNode } from 'prosemirror-model';
import {
  type ElementAttrs,
  formatAttrBlock,
  hasElementAttrs,
  mergeElementAttrs,
  pickElementAttrs,
} from './attrs.js';
import { LineIndex } from './lines.js';
import { getParser, type BlockOrigin, type InitialBlockEntry, type ParsedDoc } from './parse.js';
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
  blockChanges: TextChange[];
  readonly sourceMap: SourceMap;
}

export type SerializePrev = ParsedDoc | SerializedDoc;

function escapeInlineText(text: string, isLineStart: boolean): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' || c === '`' || c === '*' || c === '_' || c === '<' || c === '[' || c === ']') {
      out += '\\' + c;
    } else if (c === '~' && text[i + 1] === '~') {
      out += '\\~';
    } else {
      out += c;
    }
  }
  if (isLineStart && out.length > 0) {
    if (/^(?:#{1,6}(?:[ \t]|$)|>[ \t]?|[-+*][ \t]|\d+[.)][ \t])/.test(out)) {
      if (out[0] === '#' || out[0] === '>' || out[0] === '-' || out[0] === '+' || out[0] === '*') {
        out = '\\' + out;
      } else {
        const m = /^(\d+)([.)][ \t])/.exec(out);
        if (m) out = m[1] + '\\' + m[2] + out.slice(m[0].length);
      }
    }
  }
  return out;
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
      return `](${href}${title})${attrs}`;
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
      isAtBlockStart.value = false;
    } else if (item.node) {
      const child = item.node;
      if (child.type.name === 'hard_break') {
        out += '  \n';
      } else if (child.type.name === 'raw_html_inline') {
        out += String(child.attrs.raw || '');
      } else if (child.type.name === 'image') {
        const src = String(child.attrs.src || '');
        const alt = String(child.attrs.alt || '');
        const title = child.attrs.title ? ` "${String(child.attrs.title).replace(/"/g, '\\"')}"` : '';
        const attrs = formatElement(child.attrs);
        out += `![${alt}](${src}${title})${attrs}`;
      }
      isAtBlockStart.value = false;
    }
  }
  return out;
}

function serializeInline(fragment: Fragment, escapeBlockStart: boolean): string {
  const tree = buildSpanTree(fragment);
  const normalized = normalizeSpanChildren(tree.children);
  return serializeSpanNodes(normalized, escapeBlockStart, { value: true });
}

function serializeBlockList(fragment: Fragment): string {
  const parts: string[] = [];
  for (let i = 0; i < fragment.childCount; i++) {
    parts.push(serializeBlock(fragment.child(i)));
  }
  return parts.join('\n\n');
}

function serializeTableCell(cell: PmNode): string {
  const parts: string[] = [];
  let attrs: ElementAttrs = pickElementAttrs(cell.attrs);
  for (let i = 0; i < cell.childCount; i++) {
    const child = cell.child(i);
    if (child.type.name === 'paragraph') {
      attrs = mergeElementAttrs(attrs, pickElementAttrs(child.attrs));
      parts.push(serializeInline(child.content, false).replace(/\|/g, '\\|'));
    } else {
      parts.push(serializeBlock(child).replace(/\n+/g, ' ').replace(/\|/g, '\\|'));
    }
  }
  return withAttrs(parts.join(' '), attrs);
}

/** Only spaces and hard breaks: nothing an attribute block could follow. */
const BLANK_RE = /^[ \t\r\n]*$/;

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
    let text: string;
    if (i === 0 && (name === 'paragraph' || name === 'heading')) {
      attrs = mergeElementAttrs(attrs, pickElementAttrs(child.attrs));
      const bare = child.type.create(name === 'heading' ? { level: child.attrs.level } : null, child.content);
      text = withAttrs(serializeBlock(bare), attrs);
    } else {
      if (i === 0 && hasElementAttrs(attrs)) parts.push(formatElement({ ...attrs }), '\n\n');
      text = serializeBlock(child);
    }
    // A nested list needs no blank line, and one would make a tight list loose.
    if (i > 0) parts.push(tight && (name === 'bullet_list' || name === 'ordered_list') ? '\n' : '\n\n');
    parts.push(text);
  }
  return parts.join('');
}

/** A list's or table's attributes go on their own line after a blank one. */
function withListAttrs(text: string, node: PmNode): string {
  const block = formatElement(node.attrs);
  return block ? `${text}\n\n${block}` : text;
}

export function serializeBlock(node: PmNode): string {
  switch (node.type.name) {
    case 'front_matter':
      return String(node.attrs.raw || '');

    case 'paragraph': {
      // An attribute block on a line of its own would bind to the list or table above.
      const text = serializeInline(node.content, true);
      return BLANK_RE.test(text) ? '' : withAttrs(text, node.attrs);
    }

    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
      const text = serializeInline(node.content, false);
      return withAttrs(`${'#'.repeat(level)} ${text}`, node.attrs);
    }

    case 'horizontal_rule':
      return withAttrs('---', node.attrs);

    case 'raw_html_block':
      return String(node.attrs.raw || '');

    case 'gloss_block': {
      const fence = String(node.attrs.fence || '```');
      const attrs = formatElement(node.attrs);
      const open = attrs ? `${fence}${attrs}` : `${fence}${String(node.attrs.info || '')}`;
      const raw = String(node.attrs.raw || '');
      return raw.length > 0 ? `${open}\n${raw}\n${fence}` : `${open}\n${fence}`;
    }

    case 'code_block': {
      const text = node.textContent;
      let fence = String(node.attrs.fence || '');
      const info = String(node.attrs.info || '');
      const attrs = formatElement(node.attrs);
      if (!fence && !info && !attrs) {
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
      const fence = String(node.attrs.fence || ':::');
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
      return withListAttrs(items.join(sep), node);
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
      return withListAttrs(items.join(sep), node);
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
      return withListAttrs(rows.join('\n'), node);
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

const isEmptyParagraph = (node: PmNode) => node.type.name === 'paragraph' && node.content.size === 0;

export function serializeFwmd(doc: PmNode, prev: SerializePrev): SerializedDoc {
  const hasBom = prev.hasBom;
  const eol = prev.eol;
  const newOrigins = new WeakMap<PmNode, BlockOrigin>();
  const newEntries: InitialBlockEntry[] = [];
  const newSeps: string[] = [];
  const parts: string[] = [];

  const hasFrontMatter = doc.childCount > 0 && doc.child(0).type.name === 'front_matter';
  const prevFirstBody =
    prev.doc.childCount > 0
      ? prev.doc.child(0).type.name === 'front_matter'
        ? prev.doc.childCount > 1
          ? prev.doc.child(1)
          : null
        : prev.doc.child(0)
      : null;

  let normCursor = 0;
  let pmCursor = 0;
  let lastWritten = doc.childCount - 1;
  while (lastWritten > 0 && isEmptyParagraph(doc.child(lastWritten))) lastWritten--;

  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    const origin = prev.origins.get(child);
    let sepBefore = '';
    let raw = '';
    let syntheticEmpty = false;

    if (i === 0 && hasFrontMatter) {
      sepBefore = '';
      raw = origin ? origin.raw : String(child.attrs.raw || '');
    } else {
      const bodyIdx = hasFrontMatter ? i - 1 : i;
      if (origin) {
        raw = origin.raw;
        syntheticEmpty = !!origin.syntheticEmpty;
        if (bodyIdx === 0) {
          if (hasFrontMatter) {
            sepBefore = origin.sepBefore.length > 0 || syntheticEmpty ? origin.sepBefore : '\n\n';
          } else {
            sepBefore = prevFirstBody === child ? origin.sepBefore : '';
          }
        } else {
          sepBefore = !syntheticEmpty && origin.sepBefore === '' ? '\n\n' : origin.sepBefore;
        }
      } else {
        raw = serializeBlock(child);
        if (bodyIdx === 0 && !hasFrontMatter) {
          sepBefore = '';
        } else {
          sepBefore = '\n\n';
        }
      }
    }

    // only a top-level div can reach past its own block: a quote or list item ends what is open inside it
    const followed = i < lastWritten && child.type.name === 'fenced_div';
    const known = origin && selfContained.has(origin);
    if (followed && !known) raw = closeDivs(raw);

    parts.push(sepBefore, raw);
    newSeps.push(sepBefore);
    const mdNormFrom = normCursor + sepBefore.length;
    const mdNormTo = mdNormFrom + raw.length;
    normCursor = mdNormTo;

    const written = { raw, sepBefore, ...(syntheticEmpty ? { syntheticEmpty: true } : {}) };
    if (followed || known) selfContained.add(written);
    newOrigins.set(child, written);
    newEntries.push({
      node: child,
      pmFrom: pmCursor,
      pmTo: pmCursor + child.nodeSize,
      mdNormFrom,
      mdNormTo,
      raw,
    });
    pmCursor += child.nodeSize;
  }

  const trailingSep = prev.trailingSep;
  parts.push(trailingSep);

  const norm = parts.join('');
  const body = eol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
  const markdown = hasBom ? '\uFEFF' + body : body;
  const lineIndex = new LineIndex(markdown, norm, hasBom, eol);

  const blockChanges = computeBlockChanges(prev, prev.norm, norm, newEntries, newSeps, trailingSep, eol);

  let cachedSourceMap: SourceMap | undefined;
  return {
    doc,
    markdown,
    norm,
    origins: newOrigins,
    blockEntries: newEntries,
    trailingSep,
    lineIndex,
    hasBom,
    eol,
    blockChanges,
    get sourceMap(): SourceMap {
      if (!cachedSourceMap) {
        cachedSourceMap = new SourceMap(newEntries, lineIndex);
      }
      return cachedSourceMap;
    },
  };
}
