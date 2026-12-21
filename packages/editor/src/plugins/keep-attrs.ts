/**
 * Keeps a construct's `{...}` attributes with its text through structural edits: splitting,
 * joining, lifting out of a list or section, changing the block type, removing bold (or
 * italic, strikethrough, code, a link), and pasting. Ordinary typing changes nothing here.
 */
import { Fragment, Slice, type Mark, type Node as PmNode } from 'prosemirror-model';
import { isHistoryTransaction } from 'prosemirror-history';
import { type EditorState, Plugin, type Transaction } from 'prosemirror-state';
import { Mapping, RemoveMarkStep, ReplaceStep } from 'prosemirror-transform';
import {
  type ElementAttrs,
  elementAttrs,
  hasElementAttrs,
  mergeElementAttrs,
  pickElementAttrs,
} from '../attrs.js';
import { fwmdSchema } from '../schema.js';

/** Set on a transaction that changes attributes on purpose, such as choosing a writing system. */
export const attrsChangedOnPurpose = 'fwmd-attrs-on-purpose';

const NONE: ElementAttrs = elementAttrs([]);
const CARRIED_MARKS = new Set(['em', 'strong', 'strike', 'code', 'link']);

const same = (a: ElementAttrs, b: ElementAttrs): boolean => JSON.stringify(a) === JSON.stringify(b);

function intersect(a: ElementAttrs, b: ElementAttrs): ElementAttrs {
  return {
    id: a.id === b.id ? a.id : null,
    classes: a.classes.filter((c) => b.classes.includes(c)),
    lang: a.lang === b.lang ? a.lang : null,
    dir: a.dir === b.dir ? a.dir : null,
    extraAttrs: a.extraAttrs.filter(([k, v]) => b.extraAttrs.some(([k2, v2]) => k === k2 && v === v2)),
  };
}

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

function languageOnly(a: ElementAttrs): ElementAttrs {
  return { ...NONE, lang: a.lang, dir: a.dir, classes: a.classes.filter((c) => c === 'v' || c === 'a') };
}

interface Holder {
  node: PmNode;
  pos: number;
}

interface Block {
  node: PmNode;
  pos: number;
  /** The textblock and, for the first block of a list item or table cell, that item or cell. */
  holders: Holder[];
  own: ElementAttrs;
  /** Language inherited from the containers around it. */
  env: { holder: Holder; attrs: ElementAttrs }[];
}

function blocks(doc: PmNode): Block[] {
  const out: Block[] = [];
  const walk = (node: PmNode, pos: number, above: { node: PmNode; pos: number; index: number }[]): void => {
    if (node.isTextblock) {
      const holders: Holder[] = [{ node, pos }];
      let own = pickElementAttrs(node.attrs);
      let depth = above.length - 1;
      const item = above[depth];
      if (item && above[depth].index === 0 && /^(list_item|table_cell|table_header)$/.test(item.node.type.name)) {
        holders.push(item);
        own = mergeElementAttrs(pickElementAttrs(item.node.attrs), own);
        depth--;
      }
      const env: Block['env'] = [];
      for (let d = depth; d >= 0; d--) {
        if (above[d].node.type.name === 'doc') continue;
        const attrs = languageOnly(pickElementAttrs(above[d].node.attrs));
        if (hasElementAttrs(attrs)) env.push({ holder: above[d], attrs });
      }
      out.push({ node, pos, holders, own, env });
      return;
    }
    node.forEach((child, offset, index) => {
      walk(child, pos + 1 + offset, [...above, { node, pos, index }]);
    });
  };
  walk(doc, -1, []);
  return out;
}

const envAttrs = (b: Block): ElementAttrs => b.env.reduce((all, e) => mergeElementAttrs(e.attrs, all), NONE);

/** Puts the attributes on a span around the text, outside any span already there. */
function addSpan(tr: Transaction, from: number, to: number, attrs: ElementAttrs): void {
  const ws = fwmdSchema.marks.ws;
  const via = attrs.lang ? null : (attrs.classes.find((c) => c === 'v' || c === 'a') ?? null);
  const mark = ws.create({ ...attrs, via, classes: attrs.classes.filter((c) => c !== via) });
  const pieces: { from: number; to: number; marks: readonly Mark[] }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isInline || !parent?.type.allowsMarkType(ws)) return true;
    pieces.push({ from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize), marks: node.marks });
    return false;
  });
  for (const p of pieces) {
    const inner = p.marks.filter((m) => m.type === ws);
    tr.removeMark(p.from, p.to, ws);
    for (const m of [mark, ...inner]) tr.addMark(p.from, p.to, m);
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

/** Typing and formatting inside one block move no text between blocks. */
function structural(trs: readonly Transaction[]): boolean {
  return trs.some((tr) =>
    tr.steps.some((step, i) => {
      if (!(step instanceof ReplaceStep)) return !/mark/i.test(step.constructor.name);
      const doc = tr.docs[i];
      const $from = doc.resolve(step.from);
      let inline = true;
      step.slice.content.forEach((n) => (inline &&= n.isInline));
      return !(inline && $from.parent.isTextblock && $from.sameParent(doc.resolve(step.to)));
    }),
  );
}

function keepBlockAttrs(trs: readonly Transaction[], before: EditorState, tr: Transaction): void {
  const mapping = new Mapping();
  for (const t of trs) mapping.appendMapping(t.mapping);
  const after = tr.doc;
  const targets = blocks(after).map((block) => ({ block, parts: [] as { old: Block; from: number; to: number }[] }));
  const olds = blocks(before.doc);
  for (const old of olds) {
    if (old.node.content.size === 0) continue;
    const from = mapping.map(old.pos + 1, 1);
    const to = mapping.map(old.pos + 1 + old.node.content.size, -1);
    if (from >= to) continue;
    // Blocks are in document order: find the first that ends after `from`.
    let low = 0;
    let high = targets.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const { block } = targets[mid];
      if (block.pos + block.node.nodeSize <= from) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < targets.length && targets[i].block.pos < to; i++) {
      const { block, parts } = targets[i];
      const start = Math.max(from, block.pos + 1);
      const end = Math.min(to, block.pos + 1 + block.node.content.size);
      if (start < end) parts.push({ old, from: start, to: end });
    }
  }

  const spans: { from: number; to: number; attrs: ElementAttrs }[] = [];
  const cleared: number[] = [];
  for (const { block, parts } of targets) {
    const identity = (old: Block): boolean =>
      mapping.map(old.pos, 1) === block.pos && old.node.type === block.node.type;
    if (parts.length === 0) {
      // A block whose text all moved elsewhere, as when Enter is pressed at its start.
      if (block.node.content.size === 0 && hasElementAttrs(block.own)) {
        const moved = olds.some(
          (old) => old.node.content.size > 0 && identity(old) && mapping.map(old.pos + 1, 1) > block.pos + 1,
        );
        if (moved) cleared.push(...block.holders.map((h) => h.pos));
      }
      continue;
    }
    const encloses = (h: Holder): boolean => {
      const pos = mapping.map(h.pos, 1);
      const node = after.nodeAt(pos);
      return !!node && node.type === h.node.type && pos <= block.pos && block.pos < pos + node.nodeSize;
    };
    const lostLanguage = (old: Block): ElementAttrs =>
      without(
        old.env.filter((e) => !encloses(e.holder)).reduce((all, e) => mergeElementAttrs(e.attrs, all), NONE),
        envAttrs(block),
      );
    const stayed = parts.length === 1 && identity(parts[0].old);
    const wants = parts.map((p) => {
      if (!stayed) return mergeElementAttrs(lostLanguage(p.old), p.old.own);
      let want = block.own;
      for (const h of p.old.holders.slice(1)) {
        if (!encloses(h)) want = mergeElementAttrs(pickElementAttrs(h.node.attrs), want);
      }
      return mergeElementAttrs(lostLanguage(p.old), want);
    });
    const common = wants.reduce(intersect);
    // A list item or cell keeps only what the whole block still shares; the block takes the rest.
    let held = NONE;
    for (const h of block.holders.slice(1)) {
      const kept = stayed ? pickElementAttrs(h.node.attrs) : intersect(pickElementAttrs(h.node.attrs), common);
      setAttrs(tr, h.pos, kept);
      held = mergeElementAttrs(held, kept);
    }
    setAttrs(tr, block.pos, without(common, held));
    parts.forEach((p, i) => {
      const rest = without(wants[i], common);
      if (hasElementAttrs(rest)) spans.push({ from: p.from, to: p.to, attrs: rest });
    });
  }
  for (const pos of cleared) setAttrs(tr, pos, NONE);
  for (const s of spans) addSpan(tr, s.from, s.to, s.attrs);
}

/** An id split onto two blocks stays with the first one that has text. */
function dropCopiedIds(before: PmNode, tr: Transaction): void {
  const holders = (doc: PmNode): Map<string, { pos: number; empty: boolean }[]> => {
    const ids = new Map<string, { pos: number; empty: boolean }[]>();
    doc.descendants((node, pos) => {
      const id = node.isBlock ? (node.attrs.id as string | null | undefined) : null;
      if (id) ids.set(id, [...(ids.get(id) ?? []), { pos, empty: node.textContent === '' && !node.isAtom }]);
      return true;
    });
    return ids;
  };
  const old = holders(before);
  for (const [id, list] of holders(tr.doc)) {
    if (list.length < 2 || (old.get(id)?.length ?? 0) > 1) continue;
    const keep = list.find((h) => !h.empty) ?? list[0];
    for (const h of list) {
      if (h !== keep) setAttrs(tr, h.pos, { ...pickElementAttrs(tr.doc.nodeAt(h.pos)!.attrs), id: null });
    }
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
      for (const [a, b] of gone) addSpan(tr, a, b, attrs);
    });
    offset += t.steps.length;
  }
}

/**
 * The open sides of a pasted slice merge into the block they land in, which would drop their
 * attributes; put them on a span first. Into an empty block the whole pasted block goes instead.
 */
export function keepPastedAttrs(slice: Slice, state: EditorState): Slice {
  const { $from, $to } = state.selection;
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
  return new Plugin({
    appendTransaction(trs, before, after) {
      if (!trs.some((t) => t.docChanged) || trs.some((t) => isHistoryTransaction(t))) return null;
      // A whole document loaded from source already says where every attribute is.
      const reload = trs.some((t) =>
        t.steps.some((s, i) => s instanceof ReplaceStep && s.from === 0 && s.to === t.docs[i].content.size),
      );
      if (reload) return null;
      const tr = after.tr;
      if (structural(trs)) {
        keepBlockAttrs(trs, before, tr);
        dropCopiedIds(before.doc, tr);
      }
      keepMarkAttrs(trs, tr);
      return tr.docChanged ? tr : null;
    },
    props: {
      transformPasted: (slice, view) => keepPastedAttrs(slice, view.state),
    },
  });
}
