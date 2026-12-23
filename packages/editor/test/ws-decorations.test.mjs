// The language markings after an edit are those a fresh read of the same document gives, #78.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createFwmdEditorState, fwmdSchema, parseFwmd, wsDecorationsPluginKey } from '../dist/index.js';
import { rng } from './_random.mjs';

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);
const LANGS = ['seh', 'fr', 'ar'];
const TEXT = [
  '---\nfwmd: 1\nvernacular: seh\n---',
  'mbira nyunga kuti',
  'a [nyunga]{lang=fr} and [mbira]{.v} here',
  '- one two\n- [three]{lang=ar} four',
  '# Title word',
  '::: {lang=seh}\n\ninside [the]{lang=fr} div\n\n:::',
  '{lang=de}\n> quoted words',
  '| a b | c |\n|---|---|\n| d | e |',
  '![cap word](a.png){lang=fr}',
];

const marked = (state) =>
  wsDecorationsPluginKey
    .getState(state)
    .decorations.find()
    .map((d) => JSON.stringify([d.from, d.to, d.type.attrs]))
    .sort();

function places(doc) {
  const texts = [];
  const nodes = [];
  doc.descendants((node, pos) => {
    if (node.isText) texts.push([pos, pos + node.nodeSize]);
    if ('lang' in node.attrs) nodes.push([pos, node]);
  });
  return { texts, nodes };
}

/** One edit of the kind the editor makes: mostly ones that change marks or attributes and no text. */
function edit(r, state) {
  const { texts, nodes } = places(state.doc);
  const tr = state.tr;
  const kind = r.int(5);
  if (texts.length === 0) return tr;
  const [start, end] = r.pick(texts);
  const from = start + r.int(end - start);
  const to = r.next() < 0.3 ? Math.max(from + 1, r.pick(texts)[1]) : from + 1 + r.int(end - from);
  const [lo, hi] = from < to ? [from, to] : [to, from + 1];
  const ws = fwmdSchema.marks.ws;
  const lang = r.pick(LANGS);
  if (kind === 0) tr.addMark(lo, hi, ws.create({ lang }));
  else if (kind === 1) tr.removeMark(lo, hi, ws);
  else if (kind === 2 && nodes.length) {
    const [pos] = r.pick(nodes);
    tr.setNodeAttribute(pos, 'lang', r.next() < 0.3 ? null : lang);
  } else if (kind === 3) tr.insertText('zu', from);
  else tr.delete(from, from + 1);
  return tr;
}

test('markings after random edits, with mark changes, match a full rebuild', () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = rng(seed);
    const source = Array.from({ length: 2 + r.int(5) }, () => r.pick(TEXT)).join('\n\n');
    const parsed = parseFwmd(source);
    assert.ok(parsed.ok);
    let state = createFwmdEditorState(parsed.doc);
    for (let step = 0; step < 6; step++) {
      const tr = edit(r, state);
      if (r.next() < 0.3) {
        // Two changes in one transaction, far apart.
        const more = edit(r, { doc: tr.doc, tr });
        assert.equal(more, tr);
      }
      state = state.applyTransaction(tr).state;
      assert.deepEqual(marked(state), marked(createFwmdEditorState(state.doc)), `seed ${seed} step ${step}: ${JSON.stringify(source)}`);
    }
  }
});
