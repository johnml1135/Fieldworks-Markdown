// Typing without a pause still reaches the file (#254).
import assert from 'node:assert/strict';
import test from 'node:test';
import { twoSides } from './_two-sides.mjs';

const T = '---\nfwmd: 1\n---\n\nAlpha one.\n\nBravo two.\n';
const outsideEdit = (t) => t.replace('Alpha one.', 'Outside. Alpha one.');
const typed = (n) => T.replace('two', `two${'x'.repeat(n)}`);

/** Delivers every message and lets every apply through, without letting time pass. */
async function settle(s) {
  do {
    await s.host();
    await s.web();
    await s.settleApply();
    await new Promise(setImmediate); // a queued apply starts
  } while (s.toHost.length || s.toWeb.length || s.applies.length);
}

/** One key every 100 ms, the `from`th after the ones before it. */
async function typeKeys(s, count, from = 0) {
  for (let i = from; i < from + count; i++) {
    s.type('x', `two${'x'.repeat(i)}`);
    await settle(s);
    await s.advance(100);
    await settle(s);
  }
}

test('after three seconds of typing without a pause, an outside edit costs at most the last half second', () =>
  twoSides(T, async (s) => {
    await typeKeys(s, 33);
    const before = s.doc.text;
    const inFile = before.match(/x/g)?.length ?? 0;
    assert.ok(inFile >= 33 - 5, `${inFile} of 33 keys are in the file`);
    assert.equal(before, typed(inFile));
    await s.outside(outsideEdit);
    await s.drain();
    assert.equal(s.doc.text, outsideEdit(before));
    assert.equal(s.editor.getText(), s.doc.text);
  }));

test('a key pressed while an apply is in flight goes out as soon as that apply ends', () =>
  twoSides(T, async (s) => {
    s.type('x', 'two');
    await s.host();
    await s.advance(250);
    assert.equal(s.applies.length, 1);
    s.type('x', 'twox');
    await s.host(s.toHost.length);
    await s.settleApply();
    assert.equal(s.applies.length, 1, 'no further wait');
    await s.settleApply();
    assert.equal(s.doc.text, typed(2));
  }));

test('typing that is still waiting goes out on save, on a tab switch and when the editor closes', () =>
  twoSides(T, async (s) => {
    s.type('x', 'two');
    const saved = s.save();
    await settle(s);
    await saved;
    assert.equal(s.doc.text, typed(1), 'save');
    s.type('x', 'twox');
    await s.host(s.toHost.length);
    s.panel.setState({ active: false });
    await settle(s);
    assert.equal(s.doc.text, typed(2), 'tab switch');
    s.type('x', 'twoxx');
    await s.host(s.toHost.length);
    s.panel.close();
    await settle(s);
    assert.equal(s.doc.text, typed(3), 'close');
  }));
