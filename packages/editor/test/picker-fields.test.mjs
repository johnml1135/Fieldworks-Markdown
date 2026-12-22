import assert from 'node:assert/strict';
import test from 'node:test';

import { parseGlossTiers } from '@fwmd/editor';
import { mountTestEditor } from './_dom-harness.mjs';

const SENSE = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
const OTHER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const doc = (...tiers) =>
  ['---', 'fwmd: 1', 'vernacular: seh', 'analysis: en', '---', '', '```{.gloss}', ...tiers, '```'].join('\n');
const DOC = doc('\\tx      ab  cd', '\\mb      a-b c', '\\ge-pt   x-y z', `\\sn      ${SENSE} * *`);

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

/** An editor whose picker answers when the test says so. */
function open(text = DOC, host = {}) {
  const requests = [];
  const notices = [];
  let answer;
  const h = mountTestEditor(text, {
    openPicker: (req) => {
      requests.push(req);
      return new Promise((resolve) => (answer = resolve));
    },
    onPickNotApplied: (message) => notices.push(message),
    ...host,
  });
  const block = () => h.pmEl().querySelector('.fwmd-gloss');
  const cells = (tier) => block().querySelectorAll(`.fwmd-flex-${tier}`);
  const click = (tier, i) => h.clickButton(cells(tier)[i].querySelector('.fwmd-flex-picker-btn'));
  const answerWith = async (result) => {
    answer(result);
    await flush();
  };
  const read = () => parseGlossTiers(h.editor.getText().split('```{.gloss}\n')[1].split('\n```')[0]);
  const type = (tier, i, value) => {
    const cell = cells(tier)[i].querySelector('.fwmd-flex-cell-input');
    cell.textContent = value;
    cell.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  };
  return { h, block, cells, click, answerWith, read, type, requests, notices };
}

test('a request names the recorded sense and the language of the example', async () => {
  const t = open();
  try {
    t.click('ge', 0);
    t.click('mb', 1);
    assert.deepEqual(t.requests, [
      { kind: 'gloss', word: 'ab', morpheme: 'a-', lang: 'pt', exampleLang: 'seh', currentGuid: SENSE },
      { kind: 'morpheme', word: 'ab', morpheme: 'b', lang: 'seh', exampleLang: 'seh' },
    ]);
  } finally {
    t.h.destroy();
  }
});

test('exampleLang is that of the \\mb line, and of \\tx where the \\mb tag is no language', () => {
  for (const [mb, tx, expected] of [
    ['\\mb-nya', '\\tx-seh', 'nya'],
    ['\\mb-123', '\\tx-nya', 'nya'],
  ]) {
    const t = open(doc(`${tx}  a`, `${mb}  a`, '\\ge  x'));
    try {
      t.click('ge', 0);
      assert.equal(t.requests[0].exampleLang, expected);
      assert.equal('currentGuid' in t.requests[0], false);
    } finally {
      t.h.destroy();
    }
  }
});

test('the button shows only for a kind with a picker, also one registered later', () => {
  const t = open(DOC, { pickerKinds: [] });
  const hidden = (tier) => t.cells(tier)[0].querySelector('.fwmd-flex-picker-btn').hidden;
  try {
    assert.deepEqual([hidden('mb'), hidden('ge')], [true, true]);
    t.h.editor.setPickerKinds(['gloss']);
    assert.deepEqual([hidden('mb'), hidden('ge')], [true, false]);
    t.h.editor.setPickerKinds(['gloss', 'morpheme']);
    assert.deepEqual([hidden('mb'), hidden('ge')], [false, false]);
    t.h.editor.setPickerKinds([]);
    assert.deepEqual([hidden('mb'), hidden('ge')], [true, true]);
  } finally {
    t.h.destroy();
  }
});

test('a late pick is written when the morpheme is still there, whatever else was typed', async () => {
  const t = open();
  try {
    t.click('ge', 1);
    t.type('ge', 2, 'other');
    await t.answerWith({ gloss: 'picked', guid: OTHER });
    assert.deepEqual(t.read().words[0].morphs.map((m) => m.ge), ['x-', 'picked']);
    assert.equal(t.read().words[1].morphs[0].ge, 'other');
    assert.equal(t.read().words[0].morphs[1].sn, OTHER);
    assert.deepEqual(t.notices, []);
  } finally {
    t.h.destroy();
  }
});

test('a late pick changes nothing and says so when its morpheme changed or moved', async () => {
  const changes = {
    'the gloss was typed over': (t) => t.type('ge', 1, 'mine'),
    'an earlier morpheme was divided': (t) => t.type('mb', 0, 'a-d'),
    'the example was replaced': (t) => t.h.editor.setText(doc('\\tx  zz', '\\mb  q-r', '\\ge  s-t')),
    'the example was removed': (t) => t.h.editor.setText('nothing here\n'),
    'the editor became read-only': (t) => t.h.editor.setEditable(false),
    'the document is open as source': (t) => t.h.editor.setMode('source'),
  };
  for (const [name, change] of Object.entries(changes)) {
    const t = open();
    try {
      t.click('ge', 1);
      change(t);
      const before = t.h.editor.getText();
      await t.answerWith({ gloss: 'picked', guid: OTHER });
      assert.equal(t.h.editor.getText(), before, name);
      assert.equal(t.notices.length, 1, name);
      assert.deepEqual(t.h.uncaughtErrors, [], name);
    } finally {
      t.h.destroy();
    }
  }
});

test('a pick on a column that is not drawn yet, or made while the block shows source, follows its morpheme', async () => {
  const t = open();
  try {
    // `a-d` is typed: the grid still shows two columns, the text has three.
    t.type('mb', 0, 'a-d');
    t.click('ge', 1);
    assert.equal(t.requests[0].morpheme, 'b');
    await t.answerWith({ gloss: 'picked' });
    assert.deepEqual(t.read().words[0].morphs.map((m) => m.ge), ['x-', '?-', 'picked']);
    assert.equal(t.cells('mb').length, 4);

    t.click('ge', 0);
    t.h.clickButton(t.block().querySelector('.fwmd-gloss-raw-toggle'));
    await t.answerWith({ gloss: 'first' });
    assert.equal(t.read().words[0].morphs[0].ge, 'first-');
    assert.match(t.block().querySelector('.fwmd-gloss-raw').value, /first-/);
    assert.deepEqual(t.notices, []);
  } finally {
    t.h.destroy();
  }
});
