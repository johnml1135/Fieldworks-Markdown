import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { history, undo } from 'prosemirror-history';
import { EditorState } from 'prosemirror-state';
import { fwmdSchema } from '../dist/core.js';
import { SourceStep } from '../dist/history-source.js';
import { APPLY_EDITS_META } from '../dist/meta.js';
import {
  changedOldRanges,
  changedRanges,
  changedStepRanges,
  isFullReload,
  mapSteps,
  mergeRanges,
  skipInvariantTransactions,
  stepReach,
} from '../dist/plugins/changed-ranges.js';

const p = (text) => fwmdSchema.nodes.paragraph.create(null, text ? [fwmdSchema.text(text)] : []);
const doc = (...blocks) => fwmdSchema.nodes.doc.create(null, blocks);
const stateOf = (...blocks) => EditorState.create({ doc: doc(...blocks), plugins: [history()] });

describe('skipInvariantTransactions', () => {
  test('skips empty and selection-only transactions', () => {
    const s = stateOf(p('hello'));
    assert.equal(skipInvariantTransactions([]), true);
    assert.equal(skipInvariantTransactions([s.tr]), true);
  });

  test('allows normal doc-changing transactions', () => {
    const s = stateOf(p('hello'));
    const tr = s.tr.insertText('!', 6);
    assert.equal(skipInvariantTransactions([tr]), false);
    assert.equal(skipInvariantTransactions([tr], { ignoreSourceOnly: true }), false);
  });

  test('skips transactions with APPLY_EDITS_META', () => {
    const s = stateOf(p('hello'));
    const tr = s.tr.insertText('!', 6).setMeta(APPLY_EDITS_META, true);
    assert.equal(skipInvariantTransactions([tr]), true);
  });

  test('skips history undo transactions', () => {
    let s = stateOf(p('hello'));
    s = s.apply(s.tr.insertText('!', 6));
    let historyTr = null;
    assert.equal(
      undo(s, (tr) => {
        historyTr = tr;
      }),
      true,
    );
    assert.equal(skipInvariantTransactions([historyTr]), true);
    // Even if paired with a non-history transaction in the same batch.
    const normal = s.tr.insertText('?', 1);
    assert.equal(skipInvariantTransactions([normal, historyTr]), true);
  });

  test('handles SourceStep-only transactions only when ignoreSourceOnly is set', () => {
    const s = stateOf(p('hello'));
    const prev = { text: 'hello\n', blocks: [{ raw: 'hello\n', sepBefore: '' }], trailingSep: '' };
    const next = { text: 'hello\n', blocks: [{ raw: 'hello', sepBefore: '' }], trailingSep: '\n' };
    const step = SourceStep.between(prev, next);
    assert.ok(step);
    const tr = s.tr.step(step);
    assert.equal(skipInvariantTransactions([tr]), false);
    assert.equal(skipInvariantTransactions([tr], { ignoreSourceOnly: true }), true);
    // Selection-only alongside a doc-changing transaction triggers the existing empty-steps guard when enabled.
    const edit = s.tr.insertText('x', 1);
    const selOnly = s.apply(edit).tr;
    assert.equal(skipInvariantTransactions([edit, selOnly]), false);
    assert.equal(skipInvariantTransactions([edit, selOnly], { ignoreSourceOnly: true }), true);
  });
});

describe('isFullReload', () => {
  test('detects single-step replacement of the entire document', () => {
    const s = stateOf(p('hello'));
    const reload = s.tr.replaceWith(0, s.doc.content.size, p('world'));
    const partial = s.tr.replaceWith(1, 3, fwmdSchema.text('XX'));
    assert.equal(isFullReload([reload]), true);
    assert.equal(isFullReload([partial]), false);
  });
});

describe('mergeRanges', () => {
  test('sorts and merges overlapping and adjacent ranges without mutating input', () => {
    const input = [
      [10, 12],
      [2, 5],
      [5, 7],
      [6, 9],
    ];
    assert.deepEqual(mergeRanges(input), [
      [2, 9],
      [10, 12],
    ]);
    assert.deepEqual(input[0], [10, 12]);
  });
});

describe('changedRanges and changedStepRanges', () => {
  test('maps multi-step edits across multiple transactions forward into the final document', () => {
    const s0 = stateOf(p('abcdef'));
    // Step 1: insert "12" at pos 2 -> "a12bcdef" (new range [2, 4])
    const tr1 = s0.tr.insertText('12', 2);
    const s1 = s0.apply(tr1);
    // Step 2: insert "XY" at pos 1 -> "XYa12bcdef" (shifts step 1 to [4, 6])
    // Step 3: insert "Z" at pos 8 -> "XYa12bcZdef"
    const tr2 = s1.tr.insertText('XY', 1).insertText('Z', 8);
    const s2 = s1.apply(tr2);

    assert.equal(s2.doc.textContent, 'XYa12bcZdef');
    assert.deepEqual(changedStepRanges([tr1, tr2], s2), [
      { from: 4, to: 6, added: true, removed: false },
      { from: 1, to: 3, added: true, removed: false },
      { from: 8, to: 9, added: true, removed: false },
    ]);
    assert.deepEqual(changedRanges([tr1, tr2], s2), [
      [1, 3],
      [4, 6],
      [8, 9],
    ]);
  });

  test('merges overlapping and adjacent edits', () => {
    const s0 = stateOf(p('abcdef'));
    const tr = s0.tr.insertText('1', 2).insertText('2', 3).insertText('3', 2);
    const s1 = s0.apply(tr);
    assert.deepEqual(changedRanges([tr], s1), [[2, 5]]);
  });

  test('tracks deletions and clamps to document bounds', () => {
    const s0 = stateOf(p('abcdef'));
    const tr = s0.tr.delete(2, 5);
    const s1 = s0.apply(tr);
    assert.deepEqual(changedStepRanges([tr], s1), [{ from: 2, to: 2, added: false, removed: true }]);
    assert.deepEqual(changedRanges([tr], s1), [[2, 2]]);

    // Deleting beyond a smaller state's content size verifies clamping to doc.content.size (2).
    const trLate = s0.tr.delete(4, 6);
    const tiny = stateOf(p(''));
    assert.deepEqual(changedStepRanges([trLate], tiny), [{ from: 2, to: 2, added: false, removed: true }]);
  });

  test('marks replacements as removed (not added)', () => {
    const s0 = stateOf(p('abcdef'));
    const tr = s0.tr.insertText('ZZ', 2, 4);
    const s1 = s0.apply(tr);
    assert.deepEqual(changedStepRanges([tr], s1), [{ from: 2, to: 4, added: false, removed: true }]);
  });

  test('expands cross-block edits with stepReach and changedOldRanges', () => {
    const s0 = stateOf(p('first'), p('second'), p('third'));
    // Join end of "first" (pos 6) into start of "second" (pos 8).
    const tr = s0.tr.delete(6, 8);
    assert.equal(stepReach(s0.doc, 6, 8), 14);
    assert.deepEqual(changedOldRanges([tr]), [[6, 14]]);
  });

  test('mapSteps provides consistent back and forth mappings across transactions', () => {
    const s0 = stateOf(p('hello world'));
    const tr1 = s0.tr.insertText('AA', 1);
    const s1 = s0.apply(tr1);
    const tr2 = s1.tr.delete(4, 7);
    const s2 = s1.apply(tr2);

    const entries = mapSteps([tr1, tr2]);
    assert.equal(entries.length, 2);
    // Position 4 in s1 (just after "AA") maps back to 2 in s0.
    assert.equal(entries[1].back.map(4, -1), 2);
    // Position 1 in s0 (after tr1 inserted "AA", ending at 3) maps forward to 3 in s2.
    assert.equal(entries[0].forth.map(3, 1), 3);
    // Document after both transactions is valid at all mapped positions.
    assert.ok(entries[0].forth.map(3, 1) <= s2.doc.content.size);
  });
});
