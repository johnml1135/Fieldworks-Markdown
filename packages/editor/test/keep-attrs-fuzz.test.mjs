/** Random sequences of structural edits, checking after each what became of language, ids and classes. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { baseKeymap, chainCommands } from 'prosemirror-commands';
import { sinkListItem, splitListItem, liftListItem } from 'prosemirror-schema-list';
import { TextSelection } from 'prosemirror-state';
import { findWrapping, liftTarget } from 'prosemirror-transform';

import { languageOf } from '../dist/attrs.js';
import { markedBlocks } from '../dist/line-attrs.js';
import {
  createFwmdEditorState,
  fwmdSchema,
  setHeading,
  setParagraph,
  toggleBold,
  toggleBulletList,
  toggleItalic,
  toggleOrderedList,
} from '../dist/index.js';
import { keepPastedAttrs } from '../dist/plugins/keep-attrs.js';
import { parse } from './_fwmd-html.mjs';

// mulberry32: a run is repeated by its seed.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A document in which every letter is different, so each can be followed. */
function generate(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  let letter = 0x4e00;
  let ids = 0;
  const word = () => String.fromCharCode(letter++, letter++, letter++);
  const attrs = (chance = 0.4) => {
    if (rnd() > chance) return '';
    const parts = [
      rnd() < 0.3 ? `#i${ids++}` : '',
      rnd() < 0.3 ? `.k${ids++}` : '',
      rnd() < 0.7 ? pick(['lang=ar', 'lang=he', 'lang=fr', '.v']) : '',
    ].filter(Boolean);
    return parts.length > 0 ? `{${parts.join(' ')}}` : '';
  };
  const inline = () => {
    const a = attrs(1);
    return pick([word(), word(), a && `[${word()} ${word()}]${a}`, `**${word()} ${word()}**${attrs()}`, `[${word()}](u)${attrs()}`]) || word();
  };
  const line = () => `${Array.from({ length: 1 + Math.floor(rnd() * 3) }, inline).join(' ')} ${attrs()}`.trim();
  const list = () => {
    const items = [`- ${line()}`, `- ${line()}`, ...(rnd() < 0.5 ? [`  - ${line()}`] : []), `- ${line()}`].join('\n');
    const own = attrs();
    return own ? `${items}\n\n${own}` : items;
  };
  const block = () =>
    pick([line, line, () => `## ${line()}`, list, () => `::: {lang=${pick(['ar', 'de'])}}\n\n${line()}\n\n${line()}\n\n:::`])();
  return `${Array.from({ length: 4 }, block).join('\n\n')}\n`;
}

/** What each letter is, by the letters that occur once: its language, and the ids and classes on it. */
function letters(doc) {
  const out = new Map();
  const twice = new Set();
  // A `{...}` line above a list or paragraph says the language of its text too.
  const lined = new Map(markedBlocks(doc).map((m) => [m.pos, m.attrs]));
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const $pos = doc.resolve(pos);
    const chain = [];
    for (let d = $pos.depth; d > 0; d--) chain.push($pos.node(d).attrs);
    const marks = [...node.marks].reverse().sort((a, b) => (b.attrs.nest ?? 0) - (a.attrs.nest ?? 0));
    const marked = marks.map((m) => languageOf(m.attrs)).find(Boolean);
    let around = null;
    for (let d = $pos.depth; d > 0 && !around; d--) {
      around = languageOf($pos.node(d).attrs) ?? languageOf(lined.get($pos.before(d)) ?? {});
    }
    const lang = marked ?? around;
    // Set on the text or its block, as against inherited from a list or section.
    const written = !!(marked ?? languageOf($pos.parent.attrs) ?? languageOf(lined.get($pos.before()) ?? {}));
    const namesOf = (all) =>
      all
        .flatMap((a) => [a.id ? `#${a.id}` : '', ...(a.classes ?? []).map((c) => `.${c}`)])
        .filter(Boolean)
        .sort()
        .join(' ');
    const names = namesOf([...marks.map((m) => m.attrs), ...chain]);
    // Those on the text and its block: a list's or section's stay with it.
    // (`.v` and `.a` are language, which is checked as such.)
    const own = namesOf([...marks.map((m) => m.attrs), $pos.parent.attrs]).replace(/(^| )\.[va](?= |$)/g, '').trim();
    [...node.text].forEach((char, i) => {
      if (char === ' ') return;
      if (out.has(char)) twice.add(char);
      out.set(char, { lang: lang && `${lang.lang ?? lang.via}`, names, own, written, at: pos + i });
    });
    return false;
  });
  for (const char of twice) out.delete(char);
  return out;
}

/** How many times each id is in the document; a mark over several pieces of text is once. */
function idCounts(doc) {
  const counts = new Map();
  const add = (id) => counts.set(id, (counts.get(id) ?? 0) + 1);
  doc.descendants((node) => {
    if (node.attrs.id) add(node.attrs.id);
    if (!node.isTextblock) return true;
    let open = new Set();
    node.forEach((child) => {
      // an id kept in a `{...}` that marks only a space
      for (const [, id] of String(child.attrs.raw ?? '').matchAll(/#([\w-]+)/g)) add(id);
      const here = new Set(child.marks.map((m) => m.attrs.id).filter(Boolean));
      for (const id of here) if (!open.has(id)) add(id);
      open = here;
    });
    return false;
  });
  return counts;
}

/** The textblocks of the document before a transaction that its steps reach. */
function reached(tr) {
  const ranges = [];
  tr.steps.forEach((step, i) => {
    const back = tr.mapping.slice(0, i).invert();
    const add = (from, to) => ranges.push([back.map(from, -1), back.map(to, 1)]);
    if (step.from === undefined) return;
    // A join of two lists or sections reaches all of the second one.
    const $to = tr.docs[i].resolve(step.to);
    add(step.from, $to.depth > 0 && !$to.parent.isTextblock ? $to.end() : step.to);
  });
  const blocks = [];
  for (const [from, to] of ranges) {
    tr.before.nodesBetween(Math.max(0, from - 1), Math.min(tr.before.content.size, to + 1), (node, pos) => {
      if (node.isTextblock) blocks.push([pos, pos + node.nodeSize]);
      return !node.isTextblock;
    });
  }
  return blocks;
}

const enter = chainCommands(splitListItem(fwmdSchema.nodes.list_item), baseKeymap.Enter);
const press = (key) => (s, d) => baseKeymap[key](s, d, { endOfTextblock: () => true });

/** Applies one random edit; returns the transaction, or null when it does not apply. */
function step(state, rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const blocks = [];
  state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.content.size > 0) blocks.push({ node, pos });
    return true;
  });
  if (blocks.length === 0) return null;
  const inside = ({ node, pos }) => pos + 1 + Math.floor(rnd() * (node.content.size + 1));
  const block = pick(blocks);
  const kind = pick(['split', 'joinBack', 'delete', 'sink', 'lift', 'bullet', 'ordered', 'heading', 'paragraph', 'bold', 'italic', 'quote', 'unquote', 'copy', 'move']);
  let from = inside(block);
  let to = from;
  if (kind === 'joinBack') from = to = block.pos + 1;
  if (['delete', 'bold', 'italic', 'copy', 'heading', 'paragraph'].includes(kind)) {
    const other = inside(rnd() < 0.6 ? block : pick(blocks));
    [from, to] = [Math.min(from, other), Math.max(from, other)];
  }
  const at = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  let out = null;
  // The letters of a block that was cut or copied and pasted: nothing links them to where they were.
  let carried = '';
  const run = (command) => command(at, (tr) => (out ??= tr));
  if (kind === 'split') run(enter);
  else if (kind === 'joinBack') run(press('Backspace'));
  else if (kind === 'delete' && from < to) out = at.tr.deleteSelection();
  else if (kind === 'sink') run(sinkListItem(fwmdSchema.nodes.list_item));
  else if (kind === 'lift') run(liftListItem(fwmdSchema.nodes.list_item));
  else if (kind === 'bullet') run(toggleBulletList());
  else if (kind === 'ordered') run(toggleOrderedList());
  else if (kind === 'heading') run(setHeading(pick([1, 2, 3])));
  else if (kind === 'paragraph') run(setParagraph());
  else if (kind === 'bold') run(toggleBold());
  else if (kind === 'italic') run(toggleItalic());
  else if (kind === 'quote' || kind === 'unquote') {
    const range = at.selection.$from.blockRange(at.selection.$to);
    if (range && kind === 'quote') {
      const wrapping = findWrapping(range, fwmdSchema.nodes.blockquote);
      if (wrapping) out = at.tr.wrap(range, wrapping);
    } else if (range) {
      const target = liftTarget(range);
      if (target !== null) out = at.tr.lift(range, target);
    }
  } else if ((kind === 'copy' || kind === 'move') && blocks.length > 1) {
    // A whole block, pasted at the start or end of the document.
    const node = block.node;
    carried = node.textContent;
    const slice = at.doc.slice(block.pos, block.pos + node.nodeSize);
    const tr = at.tr;
    if (kind === 'move') tr.delete(block.pos, block.pos + node.nodeSize);
    const target = rnd() < 0.5 ? 0 : tr.doc.content.size;
    // The paste handler sees the document with the caret where the block goes.
    const holding = kind === 'move' ? at.apply(tr) : at;
    // cutting a marked block takes its line too
    const caret = TextSelection.near(holding.doc.resolve(Math.min(target, holding.doc.content.size)));
    const pasted = keepPastedAttrs(slice, holding.apply(holding.tr.setSelection(TextSelection.create(holding.doc, caret.from))));
    if (pasted.openStart === 0) out = tr.insert(target, pasted.content);
  }
  // An edit that takes a `{...}` line away and leaves the block below as it was, as Backspace after the
  // line does, takes its language away on purpose.
  const lineAlone = ['joinBack', 'delete'].includes(kind) && out?.doc.content.content;
  if (
    lineAlone &&
    at.doc.content.content.some(
      (n, i, all) => n.type.name === 'attr_line' && !lineAlone.includes(n) && lineAlone.includes(all[i + 1]),
    )
  )
    return null;
  // A paragraph emptied a character at a time keeps its line, which the file then gives to the block below.
  const emptied = (n, i, all) => n.type.name === 'attr_line' && all[i + 1]?.type.name === 'paragraph' && !all[i + 1].content.size;
  if (out?.doc.content.content.some(emptied)) return null;
  return out && out.docChanged ? { at, tr: out, kind, carried } : null;
}

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);

test(`${SEEDS} sequences of structural edits keep language, ids and classes where they belong`, () => {
  let edits = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rnd = random(seed);
    const source = generate(rnd);
    let state = createFwmdEditorState(parse(source).doc);
    const startIds = idCounts(state.doc);
    const history = [];
    for (let i = 0; i < 25; i++) {
      const next = step(state, rnd);
      if (!next) continue;
      const { at, tr, kind, carried } = next;
      history.push(kind);
      const before = letters(at.doc);
      state = at.apply(tr);
      const after = letters(state.doc);
      const where = () => `seed ${seed} after ${history.join(' ')}\n${source}`;
      const blocks = reached(tr);
      for (const [char, old] of before) {
        const now = after.get(char);
        if (!now || carried.includes(char)) continue;
        if (!blocks.some(([a, b]) => old.at >= a && old.at < b)) {
          // A list or section split in two keeps its id on one part, which may not be this one.
          const ids = idCounts(state.doc);
          const has = now.own.split(' ');
          const moved = old.own.split(' ').filter((n) => n.startsWith('#') && !has.includes(n));
          assert.ok(moved.every((n) => ids.has(n.slice(1))), `id gone from untouched ${char}: ${where()}`);
          const kept = old.own.split(' ').filter((n) => !moved.includes(n));
          assert.deepEqual(has.filter(Boolean), kept.filter(Boolean), `untouched ${char}: ${where()}`);
          // Text without a language that joins a list or section with one inherits it.
          if (old.lang || now.written) assert.equal(now.lang, old.lang, `untouched ${char}: ${where()}`);
        } else if (old.lang) {
          assert.equal(now.lang, old.lang, `language of ${char}: ${where()}`);
        }
      }
      for (const [id, count] of idCounts(state.doc)) {
        assert.ok(count <= (startIds.get(id) ?? 0), `#${id} ${count} times: ${where()}`);
      }
      edits++;
    }
  }
  assert.ok(edits > 10 * SEEDS, `${edits} edits`);
});
