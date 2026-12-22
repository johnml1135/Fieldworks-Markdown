/**
 * Patches a container block inside: a table by row and cell line, a list by item, a quote or div by
 * the blocks in it. Only the rows and children that changed are rewritten, so the others keep their
 * bytes whatever their size or padding, and the cost does not grow with them.
 */
import { Fragment, type Node as PmNode } from 'prosemirror-model';
import { type BlockOrigin, parseFwmd, type References } from './parse.js';
import { mergeEdit } from './patch.js';

export interface Patched {
  raw: string;
  /** Set when some text inside had to be written canonically, losing how the author wrote it. */
  rewritten: boolean;
}

export interface ContainerTools {
  references: References;
  serialize(node: PmNode): string;
  /** Writes the blocks `next` over the blocks `old`, whose text is `origins` then `trailing`. */
  splice(
    old: readonly PmNode[],
    origins: readonly BlockOrigin[],
    next: readonly PmNode[],
    trailing: string,
  ): { blocks: readonly BlockOrigin[]; trailing: string; rewritten: boolean };
}

/** Blocks whose text is kept as it is, so a `:::` line can stand in it. */
const VERBATIM = /^(code_block|gloss_block|raw_html_block|note_def)$/;

/**
 * The fence a div needs: its own, or one longer than every `:::` line inside, which would close it even from
 * inside a code block. In a quote such a line has its `>` before it, so it closes nothing.
 */
export function divFence(div: PmNode, fence: string): string {
  let need = fence.length;
  div.descendants((node) => {
    if (node.type.name === 'blockquote') return false;
    if (!VERBATIM.test(node.type.name)) return true;
    // indented code is written four columns in, where it closes nothing
    const { fence, info, id, classes, lang, dir, extraAttrs } = node.attrs;
    if (node.type.name === 'code_block' && !(fence || info || id || classes.length || lang || dir || extraAttrs.length)) return false;
    const text = node.isTextblock ? node.textContent : String(node.attrs.raw);
    for (const m of text.matchAll(/^ {0,3}(:{3,})[ \t]*$/gm)) need = Math.max(need, m[1].length + 1);
    return false;
  });
  return ':'.repeat(need);
}

const childrenOf = (node: PmNode): PmNode[] => {
  const out: PmNode[] = [];
  node.forEach((child) => out.push(child));
  return out;
};

/** For each of `next`, the index in `old` it was made from, or -1 when it is new. */
function pair(old: readonly PmNode[], next: readonly PmNode[]): number[] {
  const at = new Map(old.map((n, i) => [n, i]));
  const out = next.map(() => -1);
  let done = 0;
  let pending: number[] = [];
  const close = (end: number) => {
    // Between two untouched children, changed ones pair up in order.
    pending.forEach((j, k) => {
      if (done + k < end) out[j] = done + k;
    });
    pending = [];
  };
  next.forEach((node, j) => {
    const i = at.get(node);
    if (i !== undefined && i >= done) {
      close(i);
      out[j] = i;
      done = i + 1;
    } else {
      pending.push(j);
    }
  });
  close(old.length);
  return out;
}

/** The blocks of `node` patched into `inner`, their text, or null when `inner` is not read as them. */
function patchBlocks(node: PmNode, inner: string, next: PmNode, tools: ContainerTools): Patched | null {
  const parsed = parseFwmd(`\n${inner}`, tools.references);
  if (!parsed.ok) return null;
  const entries = parsed.blockEntries.filter((e) => !parsed.origins.get(e.node)?.syntheticEmpty);
  const old = childrenOf(node);
  let k = 0;
  const origins = old.map((child): BlockOrigin => {
    if (tools.serialize(child) === '') return { raw: '', sepBefore: '' };
    const entry = entries[k++];
    if (!entry) return { raw: '', sepBefore: '' };
    const origin = parsed.origins.get(entry.node)!;
    return k === 1 ? { raw: origin.raw, sepBefore: origin.sepBefore.slice(1) } : origin;
  });
  if (k !== entries.length) return null;
  const trailing = entries.length ? parsed.trailingSep : inner;
  const result = tools.splice(old, origins, childrenOf(next), trailing);
  let raw = result.blocks.map((b) => b.sepBefore + b.raw).join('') + result.trailing;
  // Emptying the last block must not leave its separator behind.
  if (!result.trailing.trim()) raw = raw.replace(/\n+$/, '') + (/\n*$/.exec(inner)?.[0] ?? '');
  return { raw, rewritten: result.rewritten };
}

/**
 * Puts the prefixes, such as `> ` or an indent, back on the lines of `inner`: the author's own line
 * where it is unchanged, the prefix of the line it replaces otherwise, and `usual` for a new line.
 */
function reprefix(
  authorLines: readonly string[],
  oldInner: readonly string[],
  inner: readonly string[],
  usual: string,
): string[] {
  let head = 0;
  while (head < oldInner.length && head < inner.length && oldInner[head] === inner[head]) head++;
  let tail = 0;
  while (
    tail < oldInner.length - head &&
    tail < inner.length - head &&
    oldInner[oldInner.length - 1 - tail] === inner[inner.length - 1 - tail]
  ) {
    tail++;
  }
  const prefixOf = (i: number) => authorLines[i]?.slice(0, authorLines[i].length - oldInner[i].length);
  const middle = inner.slice(head, inner.length - tail).map((line, n) => {
    const i = head + n;
    const own = i < oldInner.length - tail ? prefixOf(i) : undefined;
    const prefix = own ?? usual;
    return line ? prefix + line : prefix.trimEnd();
  });
  return [...authorLines.slice(0, head), ...middle, ...authorLines.slice(authorLines.length - tail)];
}

function patchQuote(node: PmNode, raw: string, next: PmNode, tools: ContainerTools): Patched | null {
  const lines = raw.split('\n');
  const inner = lines.map((l) => l.replace(/^ {0,3}>[ \t]?/, ''));
  const patched = patchBlocks(node, inner.join('\n'), next, tools);
  const usual = lines.map((l, i) => l.slice(0, l.length - inner[i].length)).find((p) => p) ?? '> ';
  return patched && { ...patched, raw: reprefix(lines, inner, patched.raw.split('\n'), usual).join('\n') };
}

function patchDiv(node: PmNode, raw: string, next: PmNode, tools: ContainerTools): Patched | null {
  const lines = raw.split('\n');
  if (!/^ {0,3}:{3,}/.test(lines[0])) return null;
  const closed = lines.length > 1 && /^ {0,3}:{3,}[ \t]*$/.test(lines[lines.length - 1]);
  const inner = lines.slice(1, closed ? -1 : undefined).join('\n');
  const patched = patchBlocks(node, inner, next, tools);
  if (!patched) return null;
  // Both ends grow together when the new text needs a longer fence.
  const had = /:{3,}/.exec(lines[0])![0];
  const fence = divFence(next, had);
  const grown = (line: string) => (fence === had ? line : line.replace(/:{3,}/, fence));
  const body = [grown(lines[0]), ...(patched.raw === '' ? [] : [patched.raw]), ...(closed ? [grown(lines[lines.length - 1])] : [])];
  return { ...patched, raw: body.join('\n') };
}

const MARKER = /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]{1,4}|$)/;

interface Item {
  marker: string;
  lines: string[];
  /** The blank lines that follow it. */
  gap: string[];
}

/** The text of a list cut into its items. */
function splitItems(lines: readonly string[]): Item[] | null {
  const items: Item[] = [];
  let width = 0;
  for (const line of lines) {
    const match = MARKER.exec(line);
    const item = items[items.length - 1];
    if (match && (!item || match[1].length < width)) {
      items.push({ marker: match[0], lines: [line], gap: [] });
      width = match[0].length;
    } else if (!item) {
      return null;
    } else if (line.trim() === '') {
      item.gap.push(line);
    } else {
      item.lines.push(...item.gap.splice(0), line);
    }
  }
  return items;
}

const unindent = (line: string, width: number): string =>
  line.slice(Math.min(width, line.length - line.replace(/^[ \t]+/, '').length));

/** The marker and content lines of `item` written on its own, as a list of one. */
function canonicalItem(list: PmNode, item: PmNode, tools: ContainerTools): { width: number; lines: string[] } {
  const lines = tools.serialize(list.type.create({ ...list.attrs, id: null, classes: [], lang: null, dir: null, extraAttrs: [] }, Fragment.from(item))).split('\n');
  const width = MARKER.exec(lines[0])?.[0].length ?? 2;
  return { width, lines: lines.map((l, i) => (i === 0 ? l.slice(width) : unindent(l, width))) };
}

const withMarker = (marker: string, content: readonly string[]): string[] => {
  const indent = ' '.repeat(marker.length);
  const lead = /[ \t]$/.test(marker) ? marker : `${marker} `;
  return content.map((l, i) => (i === 0 ? (l ? lead + l : marker.trimEnd()) : l ? indent + l : ''));
};

function patchList(node: PmNode, raw: string, next: PmNode, tools: ContainerTools): Patched | null {
  const lines = raw.split('\n');
  const items = splitItems(lines);
  const old = childrenOf(node);
  if (!items || items.length !== old.length) return null;
  const now = childrenOf(next);
  const from = pair(old, now);
  const gap = items.length > 1 ? items[0].gap : node.attrs.tight === false ? [''] : [];
  const ordered = /\d/.test(items[0].marker);
  const sameNumber = items.length > 1 && items[0].marker.trim() === items[1].marker.trim();

  let rewritten = false;
  let marker = items[0].marker;
  const out: string[] = [];
  now.forEach((child, j) => {
    const i = from[j];
    let written: string[];
    if (i >= 0 && old[i] === child) {
      written = items[i].lines;
      marker = items[i].marker;
    } else {
      if (i >= 0) {
        marker = items[i].marker;
      } else if (ordered && j > 0 && !sameNumber) {
        marker = marker.replace(/\d+/, (n) => String(Number(n) + 1));
      }
      let content: string[] | null = null;
      written = [];
      if (i >= 0 && JSON.stringify(old[i].attrs) === JSON.stringify(child.attrs)) {
        const width = items[i].marker.length;
        const inner = items[i].lines.map((l, n) => (n === 0 ? l.slice(width) : unindent(l, width)));
        const patched = patchBlocks(old[i], inner.join('\n'), child, tools);
        if (patched) {
          content = patched.raw.split('\n');
          written = reprefix(items[i].lines, inner, content, ' '.repeat(width));
          rewritten ||= patched.rewritten;
        }
      }
      if (!content) {
        content = canonicalItem(next, child, tools).lines;
        written = withMarker(marker, content);
        rewritten ||= i >= 0 && canonicalItem(node, old[i], tools).lines.join('\n') !== items[i].lines.map((l, n) => (n === 0 ? l.slice(items[i].marker.length) : unindent(l, items[i].marker.length))).join('\n');
      }
    }
    if (j > 0) out.push(...(i > 0 ? items[i - 1].gap : gap));
    out.push(...written);
  });
  return { raw: out.join('\n'), rewritten };
}

/** One line of text changed as the canonical line did. */
function patchLine(was: string, author: string, now: string): Patched {
  if (was === now) return { raw: author, rewritten: false };
  const merged = mergeEdit(was, author, now, 'before');
  return merged === null ? { raw: now, rewritten: author !== was } : { raw: merged, rewritten: false };
}

function patchTable(node: PmNode, raw: string, next: PmNode, tools: ContainerTools): Patched | null {
  const lines = raw.split('\n');
  const was = tools.serialize(node).split('\n');
  const now = tools.serialize(next).split('\n');
  const old = childrenOf(node);
  const rows = childrenOf(next);
  if (lines.length < old.length + 1) return null;
  // Line 1 is the delimiter row, which is not a row of the node.
  const lineOf = (row: number) => (row === 0 ? 0 : row + 1);
  const from = pair(old, rows);
  let rewritten = false;
  const write = (before: number, author: string, after: number): string => {
    const line = patchLine(was[before], author, now[after]);
    rewritten ||= line.rewritten;
    return line.raw;
  };
  const out: string[] = [];
  rows.forEach((row, j) => {
    const i = from[j];
    if (i >= 0 && old[i] === row) out.push(lines[lineOf(i)]);
    else if (i >= 0) out.push(write(lineOf(i), lines[lineOf(i)], lineOf(j)));
    else out.push(now[lineOf(j)]);
    if (j === 0) out.push(write(1, lines[1], 1));
  });
  return { raw: out.join('\n'), rewritten };
}

const PATCHERS: Record<string, typeof patchQuote> = {
  blockquote: patchQuote,
  fenced_div: patchDiv,
  bullet_list: patchList,
  ordered_list: patchList,
  table: patchTable,
};

/** `raw`, the text of `node`, changed into `next` by rewriting only what differs inside, or null. */
export function patchContainer(node: PmNode, raw: string, next: PmNode, tools: ContainerTools): Patched | null {
  if (node.type !== next.type || JSON.stringify(node.attrs) !== JSON.stringify(next.attrs)) return null;
  return PATCHERS[node.type.name]?.(node, raw, next, tools) ?? null;
}
