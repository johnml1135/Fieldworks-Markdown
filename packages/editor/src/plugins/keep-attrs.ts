/**
 * Keeps attributes through structural edits. It looks only at what an edit touched, and acts in
 * four cases: text that moved keeps its language; a list item or cell that is taken apart leaves
 * its attributes on the block that held its text; an id that was copied stays on one part; and
 * removing bold (or italic, strikethrough, code, a link) leaves its attributes on a span.
 * A list, table or rule that arrives with attributes, as from the clipboard, gets them on a `{...}` line
 * above it, which is where the file says them. Such a line follows its block (`follow-lines.ts`).
 */
import { Fragment, Slice, type Mark, type Node as PmNode } from 'prosemirror-model';
import { isHistoryTransaction } from 'prosemirror-history';
import { type EditorState, Plugin, Selection, type Transaction } from 'prosemirror-state';
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, type Step } from 'prosemirror-transform';
import {
  type ElementAttrs,
  elementAttrs,
  hasElementAttrs,
  languageOf,
  mergeElementAttrs,
  pickElementAttrs,
  formatAttrBlock,
} from '../attrs.js';
import { SourceStep } from '../history-source.js';
import { APPLY_EDITS_META } from '../meta.js';
import { lineAttrs } from '../line-attrs.js';
import { keyOf, labelEnd } from '../notes.js';
import { getParser } from '../parse.js';
import { fwmdSchema } from '../schema.js';
import { copyWithLines, followLines, linesOutOfCells, languageAt, languageAround, placePastedLine } from './follow-lines.js';
import { transformPastedHTML } from '../paste-html.js';

/** Set on a transaction that changes attributes on purpose, such as choosing a writing system. */
export const attrsChangedOnPurpose = 'fwmd-attrs-on-purpose';

const NONE: ElementAttrs = elementAttrs([]);
const DELIMITED = new Set(['em', 'strong', 'strike']);
const CARRIED_MARKS = new Set([...DELIMITED, 'code', 'link']);
const HOLDERS = /^(list_item|table_cell|table_header)$/;
const LINED = /^(bullet_list|ordered_list|table|horizontal_rule)$/;

const same = (a: ElementAttrs, b: ElementAttrs): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What `a` says that `b` does not. */
function without(a: ElementAttrs, b: ElementAttrs): ElementAttrs {
  return {
    id: a.id === b.id ? null : a.id,
    classes: a.classes.filter((c) => !b.classes.includes(c)),
    lang: a.lang === b.lang ? null : a.lang,
    dir: a.dir === b.dir ? null : a.dir,
    extraAttrs: a.extraAttrs.filter(([k, v]) => !b.extraAttrs.some(([k2, v2]) => k === k2 && v === v2)),
  };
}

/**
 * Puts the attributes on a span around the text: outside any span already there, or, given the
 * depth of a removed mark, inside the spans that were outside that mark.
 */
export function addSpan(tr: Transaction, from: number, to: number, attrs: ElementAttrs, depth = -1): void {
  const ws = fwmdSchema.marks.ws;
  const via = attrs.lang ? null : (attrs.classes.find((c) => c === 'v' || c === 'a') ?? null);
  const mark = ws.create({ ...attrs, via, classes: attrs.classes.filter((c) => c !== via), nest: Math.max(0, depth) });
  const pieces: { from: number; to: number; marks: readonly Mark[] }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isInline || !parent?.type.allowsMarkType(ws)) return true;
    pieces.push({ from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize), marks: node.marks });
    return false;
  });
  const beyond = (mark: Mark): boolean =>
    !!tr.doc.resolve(from).nodeBefore?.marks.some((m) => m.eq(mark)) ||
    !!tr.doc.resolve(to).nodeAfter?.marks.some((m) => m.eq(mark));
  // Text whose own span already says its language stays as it is: a span around it would merge
  // with that one, or end up inside a longer one and override it.
  const settled = (marks: readonly Mark[]): boolean =>
    depth < 0 &&
    marks.some(
      (m) =>
        m.type === ws &&
        !!languageOf(m.attrs) &&
        (JSON.stringify(languageOf(m.attrs)) === JSON.stringify(languageOf(mark.attrs)) || beyond(m)),
    );
  for (const p of pieces.filter((piece) => !settled(piece.marks))) {
    const spans = p.marks.filter((m) => m.type === ws);
    const outer = spans.filter((m) => (m.attrs.nest ?? 0) <= depth);
    tr.removeMark(p.from, p.to, ws);
    for (const m of [...outer, mark, ...spans.filter((m) => !outer.includes(m))]) tr.addMark(p.from, p.to, m);
  }
}

function setAttrs(tr: Transaction, pos: number, attrs: ElementAttrs): void {
  const node = tr.doc.nodeAt(pos);
  if (!node || same(pickElementAttrs(node.attrs), attrs)) return;
  const next: Record<string, unknown> = { ...node.attrs };
  for (const [k, v] of Object.entries(attrs)) {
    if (k in node.type.spec.attrs!) next[k] = v;
  }
  tr.setNodeMarkup(pos, undefined, next);
}

type Range = [number, number];

/** A change of a node's type or attributes: its content stays where it is. */
const markupOnly = (step: Step): boolean =>
  step instanceof ReplaceAroundStep &&
  step.gapFrom === step.from + 1 &&
  step.gapTo === step.to - 1 &&
  step.insert === 1 &&
  step.slice.size === 2 &&
  step.slice.openStart === 0 &&
  step.slice.openEnd === 0;

/** Typing moves no text between blocks. */
function withinOneBlock(step: Step, doc: PmNode): boolean {
  if (!(step instanceof ReplaceStep)) return false;
  let inline = true;
  step.slice.content.forEach((n) => (inline &&= n.isInline));
  const $from = doc.resolve(step.from);
  return inline && $from.parent.isTextblock && $from.sameParent(doc.resolve(step.to));
}

function merged(ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * Where what a step reaches ends: a join, or a list or section taken apart, takes everything
 * left in the second node with it, not only what borders the step.
 */
function reach(doc: PmNode, from: number, to: number): number {
  const $to = doc.resolve(to);
  const shared = $to.sharedDepth(from);
  return to > from && $to.depth > shared ? $to.end(shared + 1) : to;
}

interface Ranges {
  old: Range[];
  now: Range[];
}

/**
 * The stretches the steps moved text in, in the document before them and in the one after; and
 * the same with those a mark was taken from, which can leave an id's mark in two parts.
 */
function changedRanges(trs: readonly Transaction[]): { moved: Ranges; split: Ranges } {
  const steps = trs.flatMap((t) => t.steps.map((step, i) => ({ step, doc: t.docs[i] })));
  const maps = new Mapping(steps.map((s) => s.step.getMap()));
  const old: Range[] = [];
  const now: Range[] = [];
  const unmarked: Ranges = { old: [], now: [] };
  steps.forEach(({ step, doc }, i) => {
    if (step instanceof SourceStep || markupOnly(step) || withinOneBlock(step, doc)) return;
    const back = maps.slice(0, i).invert();
    const forth = maps.slice(i + 1);
    const add = (oldFrom: number, oldTo: number, newFrom: number, newTo: number) => {
      old.push([back.map(oldFrom, -1), back.map(oldTo, 1)]);
      now.push([forth.map(newFrom, -1), forth.map(newTo, 1)]);
    };
    if (step instanceof RemoveMarkStep) {
      unmarked.old.push([back.map(step.from, -1), back.map(step.to, 1)]);
      unmarked.now.push([forth.map(step.from, -1), forth.map(step.to, 1)]);
    } else if (step instanceof ReplaceAroundStep) {
      // What is between the ends stays, but its surroundings change.
      const map = step.getMap();
      const end = reach(doc, step.from, step.to);
      add(step.from, end, map.map(step.from, -1), map.map(step.to, 1) + end - step.to);
    } else {
      step.getMap().forEach((oldFrom, oldTo, newFrom, newTo) => {
        const end = reach(doc, oldFrom, oldTo);
        add(oldFrom, end, newFrom, newTo + end - oldTo);
      });
    }
  });
  const moved = { old: merged(old), now: merged(now) };
  return { moved, split: { old: merged([...old, ...unmarked.old]), now: merged([...now, ...unmarked.now]) } };
}

/** The nodes that overlap or border the ranges, by position. */
function touched(doc: PmNode, ranges: readonly Range[]): Map<number, PmNode> {
  const out = new Map<number, PmNode>();
  for (const [from, to] of ranges) {
    doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos) => {
      if (node.isBlock) out.set(pos, node);
      return !node.isTextblock;
    });
  }
  return out;
}

/** The list item or cell whose attributes the file writes with this block, if there is one. */
function holderOf(doc: PmNode, pos: number): { node: PmNode; pos: number } | null {
  const $pos = doc.resolve(pos);
  if ($pos.depth === 0 || $pos.index() !== 0 || !HOLDERS.test($pos.parent.type.name)) return null;
  return { node: $pos.parent, pos: $pos.before() };
}

/** A block's language attributes replaced by these. */
function withLanguage(attrs: ElementAttrs, lang: NonNullable<ReturnType<typeof languageOf>>): ElementAttrs {
  const classes = attrs.classes.filter((c) => c !== 'v' && c !== 'a');
  if (lang.via) classes.push(lang.via);
  return { ...attrs, lang: lang.lang, dir: lang.dir, classes };
}

interface Piece {
  old: number;
  from: number;
  to: number;
}

/** Text that moved to another block keeps its language; a dissolved item or cell is not lost. */
function keepMovedText(trs: readonly Transaction[], before: EditorState, tr: Transaction, ranges: Range[]): void {
  const mapping = new Mapping();
  for (const t of trs) mapping.appendMapping(t.mapping);
  const after = tr.doc;
  const targets = new Map<number, Piece[]>();
  const survivors = new Set<number>();
  const sources = [...touched(before.doc, ranges)].filter(([, node]) => node.isTextblock);
  const destinations = new Map<number, Set<number>>();
  for (const [pos, node] of sources) {
    survivors.add(mapping.map(pos, 1));
    const from = mapping.map(pos + 1, 1);
    const to = mapping.map(pos + node.nodeSize - 1, -1);
    if (from >= to) continue;
    after.nodesBetween(from, to, (target, at) => {
      if (!target.isTextblock) return true;
      const piece = { old: pos, from: Math.max(from, at + 1), to: Math.min(to, at + target.nodeSize - 1) };
      if (piece.from < piece.to) {
        targets.set(at, [...(targets.get(at) ?? []), piece]);
        destinations.set(pos, (destinations.get(pos) ?? new Set()).add(at));
      }
      return false;
    });
  }

  for (const [at, pieces] of targets) {
    const target = tr.doc.nodeAt(at)!;
    const alone = pieces.every((p) => p.old === pieces[0].old) && destinations.get(pieces[0].old)!.size === 1;
    // An item or cell that no longer surrounds its text leaves its attributes on the block.
    const holder = alone ? holderOf(before.doc, pieces[0].old) : null;
    if (holder) {
      const pos = mapping.map(holder.pos, 1);
      const node = after.nodeAt(pos);
      const encloses = !!node && node.type === holder.node.type && pos < at && at < pos + node.nodeSize;
      if (!encloses) {
        setAttrs(tr, at, mergeElementAttrs(pickElementAttrs(holder.node.attrs), pickElementAttrs(target.attrs)));
      }
    }

    const now = JSON.stringify(languageAt(tr.doc, at));
    const lost = pieces.flatMap((p) => {
      const lang = languageAt(before.doc, p.old);
      return lang && JSON.stringify(lang) !== now ? [{ ...p, lang }] : [];
    });
    if (lost.length === 0) continue;
    // A block made of nothing but this text takes the language itself; a joined one keeps its own.
    const whole =
      lost.length === pieces.length &&
      lost.every((p) => JSON.stringify(p.lang) === JSON.stringify(lost[0].lang)) &&
      lost.reduce((n, p) => n + p.to - p.from, 0) === target.content.size &&
      lost.every((p) => mapping.map(p.old, 1) === at || !survivors.has(at)) &&
      'lang' in target.attrs;
    if (whole) {
      setAttrs(tr, at, withLanguage(pickElementAttrs(tr.doc.nodeAt(at)!.attrs), lost[0].lang));
    } else {
      for (const p of lost) addSpan(tr, p.from, p.to, withLanguage(NONE, p.lang));
    }
  }
}

/**
 * Enter at the start of a block leaves an empty one with a copy of its attributes before it:
 * the attributes belong to the text.
 */
function clearEmptyCopies(tr: Transaction, ranges: Range[]): void {
  for (const [pos, node] of touched(tr.doc, ranges)) {
    if (!node.isTextblock || node.content.size > 0) continue;
    const holder = holderOf(tr.doc, pos);
    const outer = holder ?? { node, pos };
    const next = tr.doc.nodeAt(outer.pos + outer.node.nodeSize);
    if (!next || next.type !== outer.node.type || next.textContent === '') continue;
    if (same(pickElementAttrs(next.attrs), pickElementAttrs(outer.node.attrs))) setAttrs(tr, outer.pos, NONE);
  }
}

interface Holding {
  from: number;
  to: number;
  empty: boolean;
  mark: Mark | null;
}

/** The mark without its id, or null for a span that had nothing else, which is no span. */
function withoutId(mark: Mark): Mark | null {
  const bare = mark.type.create({ ...mark.attrs, id: null });
  return mark.type.name !== 'ws' || hasElementAttrs(pickElementAttrs(bare.attrs)) ? bare : null;
}

/** Where each id is, among the blocks and the text of the nodes an edit touched. */
function idsIn(nodes: Map<number, PmNode>): Map<string, Holding[]> {
  const ids = new Map<string, Holding[]>();
  const add = (id: string, holding: Holding) => ids.set(id, [...(ids.get(id) ?? []), holding]);
  for (const [pos, node] of nodes) {
    const id = node.attrs.id as string | null | undefined;
    if (id) add(id, { from: pos, to: pos + node.nodeSize, empty: node.textContent === '' && !node.isAtom, mark: null });
    if (!node.isTextblock) continue;
    node.forEach((child, offset) => {
      const from = pos + 1 + offset;
      const to = from + child.nodeSize;
      for (const mark of child.marks) {
        const markId = mark.attrs.id as string | null | undefined;
        if (!markId) continue;
        const run = ids.get(markId)?.find((h) => h.mark?.eq(mark) && h.to === from);
        if (run) run.to = to;
        else add(markId, { from, to, empty: false, mark });
      }
      const own = child.attrs.id as string | null | undefined;
      if (own) add(own, { from, to, empty: false, mark: null });
    });
  }
  return ids;
}

/** An id that an edit copied stays on the first part that has text. */
function dropCopiedIds(before: PmNode, tr: Transaction, ranges: Ranges): void {
  const old = idsIn(touched(before, ranges.old));
  for (const [id, list] of idsIn(touched(tr.doc, ranges.now))) {
    if (list.length < 2 || (old.get(id)?.length ?? 0) > 1) continue;
    const keep = list.find((h) => !h.empty) ?? list[0];
    for (const h of list) {
      if (h === keep) continue;
      if (h.mark) {
        tr.removeMark(h.from, h.to, h.mark);
        const bare = withoutId(h.mark);
        if (bare) tr.addMark(h.from, h.to, bare);
      } else {
        const node = tr.doc.nodeAt(h.from)!;
        setAttrs(tr, h.from, { ...pickElementAttrs(node.attrs), id: null });
      }
    }
  }
}

/**
 * Bold, italic or strikethrough typed or set again around some that has attributes takes its place and says
 * nothing: what the old one said goes on a span.
 */
function keepReplacedAttrs(trs: readonly Transaction[], tr: Transaction): void {
  const all = new Mapping();
  for (const t of trs) all.appendMapping(t.mapping);
  let offset = 0;
  for (const t of trs) {
    t.steps.forEach((step, i) => {
      if (!(step instanceof AddMarkStep) || !DELIMITED.has(step.mark.type.name) || t.getMeta(attrsChangedOnPurpose)) return;
      if (hasElementAttrs(pickElementAttrs(step.mark.attrs))) return;
      const rest = all.slice(offset + i + 1);
      t.docs[i].nodesBetween(step.from, step.to, (node, pos) => {
        const old = node.isInline ? step.mark.type.isInSet(node.marks) : undefined;
        if (!old || !hasElementAttrs(pickElementAttrs(old.attrs))) return !node.isInline;
        const from = rest.map(Math.max(step.from, pos), 1);
        const to = rest.map(Math.min(step.to, pos + node.nodeSize), -1);
        if (from < to) addSpan(tr, from, to, pickElementAttrs(old.attrs), old.attrs.nest ?? 0);
        return false;
      });
    });
    offset += t.steps.length;
  }
}

/** Removing bold, italic, strikethrough, code or a link leaves its attributes on a span. */
function keepMarkAttrs(trs: readonly Transaction[], tr: Transaction): void {
  const all = new Mapping();
  for (const t of trs) all.appendMapping(t.mapping);
  let offset = 0;
  for (const t of trs) {
    t.steps.forEach((step, i) => {
      if (!(step instanceof RemoveMarkStep) || !CARRIED_MARKS.has(step.mark.type.name)) return;
      const attrs = pickElementAttrs({ ...step.mark.attrs, guid: null });
      if (!hasElementAttrs(attrs) || t.getMeta(attrsChangedOnPurpose)) return;
      const rest = all.slice(offset + i + 1);
      const from = rest.map(step.from, 1);
      const to = rest.map(step.to, -1);
      if (from >= to) return;
      const gone: [number, number][] = [];
      tr.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isInline) return true;
        // Another mark of the type, as when a link's target changes, carries its own attributes.
        if (!node.marks.some((m) => m.type === step.mark.type)) {
          gone.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize)]);
        }
        return false;
      });
      // Where the mark stays on part of its run, so does its id.
      let kept = false;
      const $from = tr.doc.resolve(from);
      if (attrs.id && $from.parent.isTextblock) {
        $from.parent.forEach((n) => (kept ||= n.marks.some((m) => m.type === step.mark.type && m.attrs.id === attrs.id)));
      }
      const left = kept ? { ...attrs, id: null } : attrs;
      if (hasElementAttrs(left)) for (const [a, b] of gone) addSpan(tr, a, b, left, step.mark.attrs.nest ?? 0);
    });
    offset += t.steps.length;
  }
}

/** Moves the attributes of each list, table and rule among `nodes` to a `{...}` line above it. */
function linesAbove(tr: Transaction, nodes: Map<number, PmNode>): void {
  const found = [...nodes].filter(([, node]) => LINED.test(node.type.name) && hasElementAttrs(pickElementAttrs(node.attrs)));
  // From the end, so the positions before stay good.
  for (const [pos, node] of found.sort((a, b) => b[0] - a[0])) {
    const raw = formatAttrBlock(pickElementAttrs(node.attrs));
    setAttrs(tr, pos, NONE);
    tr.insert(pos, fwmdSchema.nodes.attr_line.create({ raw }));
  }
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The `{...}` text without the id and without braces that said nothing else; `''` when no braces are left. */
function rawWithoutId(raw: string, id: string): string {
  const token = `(?:#|\\bid="?)${escapeRegExp(id)}"?(?=[\\s}])`;
  const out = raw
    .replace(new RegExp(`\\{\\s*${token}\\s*\\}\\s*`), '')
    .replace(new RegExp(`(\\{)\\s*${token}\\s*|\\s+${token}`), '$1')
    .trimEnd();
  return out.includes('{') ? out : '';
}

/** A pasted copy does not take an id the document keeps outside `replaced`. */
function withoutTakenIds(slice: Slice, state: EditorState, replaced: { from: number; to: number }): Slice {
  // a `{...}` kept as written, on its own line or after a space, holds its id in its text
  const rawId = (node: PmNode): string | null =>
    node.type.name === 'attr_space' || node.type.name === 'attr_line'
      ? (lineAttrs(String(node.attrs.raw).trim())?.id ?? null)
      : null;
  const idsOf = (node: PmNode): string[] =>
    [...[node, ...node.marks].flatMap((x) => (x.attrs.id ? [String(x.attrs.id)] : [])), ...[rawId(node) ?? []].flat()];
  let any = false;
  slice.content.descendants((node) => {
    any ||= idsOf(node).length > 0;
    return !any;
  });
  if (!any) return slice;
  const { from, to } = replaced;
  const taken = new Set<string>();
  state.doc.descendants((node, pos) => {
    // What the paste replaces gives its ids up.
    if (!(pos >= from && pos + node.nodeSize <= to)) for (const id of idsOf(node)) taken.add(id);
  });
  const clean = (node: PmNode): PmNode | null => {
    const marks = node.marks.flatMap((m) => (taken.has(m.attrs.id) ? (withoutId(m) ?? []) : m));
    if (node.isText) return node.mark(marks);
    const children: PmNode[] = [];
    node.forEach((child) => children.push(...[clean(child) ?? []].flat()));
    const id = rawId(node);
    let attrs = taken.has(node.attrs.id) ? { ...node.attrs, id: null } : node.attrs;
    if (id && taken.has(id)) {
      const raw = rawWithoutId(String(node.attrs.raw), id);
      if (!raw) return null;
      attrs = { raw };
    }
    return node.type.create(attrs, children, marks);
  };
  const content: PmNode[] = [];
  slice.content.forEach((node) => content.push(...[clean(node) ?? []].flat()));
  return new Slice(Fragment.from(content), slice.openStart, slice.openEnd);
}

/** The `[^label]` name of a `note_def` text or `note_ref` raw string, or null. */
function noteLabel(text: string, requireColon: boolean): { label: string; close: number } | null {
  const close = labelEnd(text, 0, text.length);
  if (close < 0) return null;
  if (requireColon && text[close + 1] !== ':') return null;
  return { label: text.slice(2, close), close };
}

/** Next unused label for a colliding footnote definition (integer for numeric labels, else `label-2`, `label-3`, ...). */
function nextFreeNoteLabel(md: ReturnType<typeof getParser>, label: string, used: Set<string>): string {
  const trimmed = label.trim();
  if (/^\d+$/.test(trimmed)) {
    let n = Number(trimmed) + 1;
    if (!Number.isSafeInteger(n) || n < 1) n = 1;
    while (used.has(keyOf(md, String(n)))) n++;
    return String(n);
  }
  let n = 2;
  while (used.has(keyOf(md, `${trimmed}-${n}`))) n++;
  return `${trimmed}-${n}`;
}

/**
 * Ensures pasted `note_def` nodes never overwrite or collide with existing labels in `state.doc`
 * (outside `replaced`) or with earlier definitions in the same slice. Matching `note_ref` nodes in
 * the same slice are renamed alongside their definition. Slices without `note_def` keep labels as-is.
 */
function renameCollidingNotes(slice: Slice, state: EditorState, replaced: { from: number; to: number }): Slice {
  const md = getParser();
  const sliceDefKeys = new Set<string>();
  const sliceRefKeys = new Set<string>();
  const sliceDefs: { label: string; key: string }[] = [];
  slice.content.descendants((node) => {
    if (node.type === fwmdSchema.nodes.note_def) {
      const parsed = noteLabel(node.textContent, true);
      if (parsed) {
        const key = keyOf(md, parsed.label);
        sliceDefKeys.add(key);
        sliceDefs.push({ label: parsed.label, key });
      }
      return false;
    }
    if (node.type === fwmdSchema.nodes.note_ref) {
      const parsed = noteLabel(String(node.attrs.raw ?? ''), false);
      if (parsed) sliceRefKeys.add(keyOf(md, parsed.label));
      return false;
    }
    return true;
  });
  if (sliceDefs.length === 0) return slice;

  const { from, to } = replaced;
  const targetUsed = new Set<string>();
  state.doc.descendants((node, pos) => {
    if (pos >= from && pos + node.nodeSize <= to) return false;
    if (node.type === fwmdSchema.nodes.note_def) {
      const parsed = noteLabel(node.textContent, true);
      if (parsed) targetUsed.add(keyOf(md, parsed.label));
      return false;
    }
    if (node.type === fwmdSchema.nodes.note_ref) {
      const parsed = noteLabel(String(node.attrs.raw ?? ''), false);
      if (parsed) targetUsed.add(keyOf(md, parsed.label));
      return false;
    }
    return true;
  });

  // Reserve target labels plus all slice def and orphan ref labels so a renamed def never steals one.
  const reserved = new Set<string>([...targetUsed, ...sliceDefKeys, ...sliceRefKeys]);
  const assigned = new Set<string>();
  const seenFirst = new Set<string>();
  const refRename = new Map<string, string>();
  const defRenames: (string | null)[] = [];
  let changed = false;

  for (const { label, key } of sliceDefs) {
    if (!targetUsed.has(key) && !assigned.has(key)) {
      assigned.add(key);
      seenFirst.add(key);
      defRenames.push(null);
      continue;
    }
    const next = nextFreeNoteLabel(md, label, reserved);
    const nextKey = keyOf(md, next);
    reserved.add(nextKey);
    assigned.add(nextKey);
    defRenames.push(next);
    changed = true;
    if (!seenFirst.has(key)) {
      seenFirst.add(key);
      refRename.set(key, next);
    }
  }
  if (!changed) return slice;

  let defIndex = 0;
  const rewrite = (node: PmNode): PmNode => {
    if (node.type === fwmdSchema.nodes.note_def) {
      const parsed = noteLabel(node.textContent, true);
      if (parsed) {
        const next = defRenames[defIndex++];
        if (next !== null) {
          const updated = `[^${next}]${node.textContent.slice(parsed.close + 1)}`;
          return node.type.create(node.attrs, [node.type.schema.text(updated)], node.marks);
        }
      }
      return node;
    }
    if (node.type === fwmdSchema.nodes.note_ref) {
      const raw = String(node.attrs.raw ?? '');
      const parsed = noteLabel(raw, false);
      if (parsed) {
        const next = refRename.get(keyOf(md, parsed.label));
        if (next !== undefined) {
          const updated = `[^${next}]${raw.slice(parsed.close + 1)}`;
          return node.type.create({ ...node.attrs, raw: updated }, null, node.marks);
        }
      }
      return node;
    }
    if (node.isLeaf) return node;
    const children: PmNode[] = [];
    node.forEach((child) => children.push(rewrite(child)));
    return node.type.create(node.attrs, children, node.marks);
  };

  const content: PmNode[] = [];
  slice.content.forEach((node) => content.push(rewrite(node)));
  return new Slice(Fragment.from(content), slice.openStart, slice.openEnd);
}

/**
 * The open sides of a pasted slice merge into the block they land in, which would drop their
 * attributes; put them on a span first. Into an empty block the whole pasted block goes instead.
 */
export function keepPastedAttrs(pasted: Slice, state: EditorState, drag?: 'move' | 'copy'): Slice {
  // A drag does not say where it will drop, so only a copy's ids and footnote labels can be settled now.
  if (drag) {
    return drag === 'move'
      ? pasted
      : renameCollidingNotes(withoutTakenIds(pasted, state, { from: 0, to: 0 }), state, { from: 0, to: 0 });
  }
  const { $from, $to } = state.selection;
  const slice = renameCollidingNotes(withoutTakenIds(pasted, state, state.selection), state, state.selection);
  if (!$from.parent.isTextblock || (slice.openStart === 0 && slice.openEnd === 0)) return slice;
  const empty = $from.sameParent($to) && $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;
  if (empty && slice.content.childCount === 1 && slice.content.firstChild!.isTextblock) {
    return hasElementAttrs(pickElementAttrs(slice.content.firstChild!.attrs)) ? new Slice(slice.content, 0, 0) : slice;
  }
  const here = pickElementAttrs($from.parent.attrs);
  const push = (node: PmNode, depth: number, side: 'first' | 'last', above: ElementAttrs): PmNode => {
    const attrs = mergeElementAttrs(above, pickElementAttrs(node.attrs));
    const bare = node.type.spec.attrs && hasElementAttrs(pickElementAttrs(node.attrs));
    const attrsOf = bare ? { ...node.attrs, ...NONE, ...(node.attrs.via !== undefined ? { via: null } : {}) } : node.attrs;
    if (node.isTextblock) {
      const rest = { ...without(attrs, here), id: null };
      let content = node.content;
      if (hasElementAttrs(rest) && node.type.allowsMarkType(fwmdSchema.marks.ws)) {
        const via = rest.lang ? null : (rest.classes.find((c) => c === 'v' || c === 'a') ?? null);
        const mark = fwmdSchema.marks.ws.create({ ...rest, via, classes: rest.classes.filter((c) => c !== via) });
        const nodes: PmNode[] = [];
        content.forEach((n) => {
          const inner = n.marks.filter((m) => m.type === mark.type);
          let marks = mark.type.removeFromSet(n.marks);
          for (const m of [mark, ...inner]) marks = m.addToSet(marks);
          nodes.push(n.mark(marks));
        });
        content = Fragment.from(nodes);
      }
      return node.type.create(attrsOf, content, node.marks);
    }
    if (depth <= 1 || node.childCount === 0) return node;
    const index = side === 'first' ? 0 : node.childCount - 1;
    const child = push(node.child(index), depth - 1, side, attrs);
    return node.type.create(attrsOf, node.content.replaceChild(index, child), node.marks);
  };
  let content = slice.content;
  for (const [side, depth] of [['first', slice.openStart], ['last', slice.openEnd]] as const) {
    if (depth === 0 || content.childCount === 0) continue;
    const index = side === 'first' ? 0 : content.childCount - 1;
    content = content.replaceChild(index, push(content.child(index), depth, side, NONE));
  }
  return new Slice(content, slice.openStart, slice.openEnd);
}

export function keepAttrsPlugin(): Plugin {
  // Ctrl (Alt on a Mac) may go down after the drag starts, so the drop event has the last word.
  let copyDrop: boolean | null = null;
  // Only the drop event says where, and the pasted slice is read before ProseMirror puts it there.
  let dropAt: number | null = null;
  return new Plugin({
    appendTransaction(trs, before, after) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t))) return null;
      // A document loaded from source already says where every attribute is, and the history's own
      // record of the text changes no content.
      if (trs.some((t) => t.getMeta(APPLY_EDITS_META) || t.steps.every((s) => s instanceof SourceStep))) return null;
      const reload = trs.some((t) =>
        t.steps.some((s, i) => s instanceof ReplaceStep && s.from === 0 && s.to === t.docs[i].content.size),
      );
      const tr = after.tr;
      if (reload) {
        linesAbove(tr, touched(tr.doc, [[0, tr.doc.content.size]]));
        return tr.docChanged ? tr : null;
      }
      const { moved, split } = changedRanges(trs);
      if (moved.now.length > 0) {
        keepMovedText(trs, before, tr, moved.old);
        clearEmptyCopies(tr, moved.now);
      }
      keepMarkAttrs(trs, tr);
      keepReplacedAttrs(trs, tr);
      if (split.now.length > 0) dropCopiedIds(before.doc, tr, split);
      const start = tr.mapping.maps.length;
      if (!trs.some((t) => t.getMeta(attrsChangedOnPurpose))) {
        followLines(trs, before.doc, tr, (t, from, to, attrs) => addSpan(t, from, to, withLanguage(NONE, languageOf({ ...attrs })!)));
      }
      if (moved.now.length > 0) {
        const now = moved.now.map(([a, b]): Range => [tr.mapping.slice(start).map(a, -1), tr.mapping.slice(start).map(b, 1)]);
        linesAbove(tr, touched(tr.doc, now));
        linesOutOfCells(tr, now, addSpan);
      }
      return tr.docChanged ? tr : null;
    },
    props: {
      handleDOMEvents: {
        drop: (view, event) => {
          copyDrop = event[/Mac/.test(globalThis.navigator?.platform ?? '') ? 'altKey' : 'ctrlKey'];
          dropAt = view.posAtCoords?.({ left: event.clientX, top: event.clientY })?.pos ?? null;
          return false;
        },
        paste: () => {
          dropAt = null;
          return false;
        },
      },
      transformCopied: (slice, view) => copyWithLines(slice, view.state),
      transformPastedHTML,
      transformPasted: (slice, view) => {
        const copy = copyDrop ?? !view.dragging?.move;
        const at = dropAt;
        copyDrop = null;
        dropAt = null;
        const { doc, selection } = view.state;
        if (view.dragging) {
          let dragged = slice;
          let joined: EditorState | null = null;
          // the selection is what is dragged, unless a whole node is dragged without being selected
          if (at !== null && copyWithLines(selection.content(), view.state).content.eq(slice.content)) {
            const $at = doc.resolve(at);
            // a cell holds one paragraph, so even an empty one is joined
            const joins = $at.parent.isTextblock && ($at.parent.content.size > 0 || HOLDERS.test($at.node(-1).type.name));
            dragged = copyWithLines(selection.content(), view.state, { language: languageAround($at), joins });
            if (joins) joined = { doc, selection: Selection.near($at) } as EditorState;
          }
          const kept = keepPastedAttrs(dragged, view.state, copy ? 'copy' : 'move');
          return joined ? placePastedLine(kept, joined) : kept;
        }
        // dropped from another window: it lands there, not at the caret
        const there = at === null ? view.state : ({ doc, selection: Selection.near(doc.resolve(at)) } as EditorState);
        return placePastedLine(keepPastedAttrs(slice, there), there);
      },
    },
  });
}
