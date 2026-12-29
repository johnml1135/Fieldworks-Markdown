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

test('first edit on a clean doc applies immediately, while subsequent dirty edits coalesce', () =>
  twoSides(T, async (s) => {
    assert.equal(s.doc.isDirty, false);
    s.type('x', 'two');
    await s.host();
    assert.equal(s.applies.length, 1, 'clean doc applies without waiting DEBOUNCE_MS');
    await s.settleApply();
    assert.equal(s.doc.isDirty, true);
    assert.equal(s.doc.text, typed(1));

    // Once dirty, edits coalesce under the 250 ms quiet debounce.
    s.type('x', 'twox');
    await s.host();
    assert.equal(s.applies.length, 0, 'dirty doc waits for debounce');
    await s.advance(249);
    assert.equal(s.applies.length, 0, 'still waiting before 250 ms');
    await s.advance(1);
    assert.equal(s.applies.length, 1, 'applies after 250 ms quiet');
    await s.settleApply();
    assert.equal(s.doc.text, typed(2));
  }));

test('a key pressed while an apply is in flight goes out as soon as that apply ends', () =>
  twoSides(T, async (s) => {
    s.type('x', 'two');
    await s.host();
    assert.equal(s.applies.length, 1, 'first clean edit starts apply right away');
    // Re-entrancy: doc is still clean until applyEdit settles, yet a second key must not start a parallel apply.
    assert.equal(s.doc.isDirty, false);
    s.type('x', 'twox');
    await s.host(s.toHost.length);
    assert.equal(s.applies.length, 1, 'does not start concurrent apply while isApplying');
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
    assert.equal(s.doc.isDirty, true, 'dirty after first edit');
    s.type('x', 'twox');
    await s.host(s.toHost.length);
    assert.equal(s.applies.length, 0, 'waiting on debounce before tab switch');
    s.panel.setState({ active: false });
    await settle(s);
    assert.equal(s.doc.text, typed(2), 'tab switch');
    s.type('x', 'twoxx');
    await s.host(s.toHost.length);
    assert.equal(s.applies.length, 0, 'waiting on debounce before close');
    s.panel.close();
    await settle(s);
    assert.equal(s.doc.text, typed(3), 'close');
  }));
