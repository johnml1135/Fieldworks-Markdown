// Unit tests for packages/editor/src/gloss-cells.ts — the single owner for gloss cell identity,
// offset -> cell, cell -> source range, diagnostic -> marked cells (before and after edits),
// and the DOM-attribute-free cell registry.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  carryGlossMarks,
  cellSourceRange,
  cellToModelMorph,
  clearGlossCells,
  findGlossCellElement,
  findGlossCellElementForSpan,
  getGlossDivision,
  glossBody,
  glossCellAtOffset,
  glossCellFromElement,
  glossMarkAt,
  glossMarkRange,
  glossSpans,
  glossSpansInNormRange,
  glossStarts,
  isCellMarked,
  markedSpans,
  registerGlossCells,
  setGlossDivision,
  spansForCell,
  spansOfCell,
  standsFor,
} from '../dist/gloss-cells.js';
import { parseFwmd } from '../dist/index.js';
import { mountTestEditor } from './_dom-harness.mjs';

function parseSingleGloss(md) {
  const res = parseFwmd(md);
  assert.equal(res.ok, true);
  let pos = -1;
  let raw = '';
  res.doc.forEach((node, offset) => {
    if (pos < 0 && node.type.name === 'gloss_block') {
      pos = offset;
      raw = String(node.attrs.raw || '');
    } else if (pos < 0 && !node.isLeaf) {
      node.descendants((child, rel) => {
        if (pos < 0 && child.type.name === 'gloss_block') {
          pos = offset + 1 + rel;
          raw = String(child.attrs.raw || '');
          return false;
        }
        return true;
      });
    }
  });
  assert.ok(pos >= 0, 'expected gloss_block');
  return { sourceMap: res.sourceMap, pos, raw, body: glossBody(raw) };
}

describe('gloss-cells single owner', () => {
  test('glossSpans parses valid tiers via markdown-it-fwmd including empty free tiers and CRLF', () => {
    const raw = [
      '\\tx  adamuona   mbuzi  adamuona',
      '\\mb  a- da- muon -a  mbuzi  a-da-muon-a',
      '\\ge  3S- PST- see -FV goat  3S-PST-see-FV',
      '\\sn * * * * * * * * *',
      '\\lt',
      "\\ft   'He saw a goat.'  ",
    ].join('\r\n');
    const spans = glossSpans(raw);
    const lines = raw.split('\r\n');
    const slice = (s) => lines[s.line].slice(s.from, s.to);

    const txs = spans.filter((s) => s.kind === 'tx');
    assert.deepEqual(txs.map((s) => [s.word, slice(s)]), [
      [0, 'adamuona'],
      [1, 'mbuzi'],
      [2, 'adamuona'],
    ]);

    const mbs = spans.filter((s) => s.kind === 'mb');
    assert.deepEqual(mbs.map((s) => [s.word, s.morph, slice(s)]), [
      [0, 0, 'a-'],
      [0, 1, 'da-'],
      [0, 2, 'muon'],
      [0, 3, '-a'],
      [1, 0, 'mbuzi'],
      [2, 0, 'a-'],
      [2, 1, 'da-'],
      [2, 2, 'muon-'],
      [2, 3, 'a'],
    ]);

    // \sn is skipped; empty \lt keeps free index 0 so \ft is free index 1.
    const frees = spans.filter((s) => s.kind === 'free');
    assert.deepEqual(frees.map((s) => [s.free, slice(s)]), [
      [0, ''],
      [1, "'He saw a goat.'"],
    ]);
  });

  test('glossSpans handles consecutive separators and separate separator-only token', () => {
    const raw = '\\tx word\n\\mb a--- -\n\\ge p-q';
    const spans = glossSpans(raw);
    const lines = raw.split('\n');
    const mbs = spans.filter((s) => s.kind === 'mb');
    assert.deepEqual(
      mbs.map((s) => [s.word, s.morph, lines[s.line].slice(s.from, s.to), s.from, s.to]),
      [
        [0, 0, 'a-', 4, 6],
        [0, 1, '-', 9, 10],
      ],
    );
  });

  test('glossSpans falls back to markdown-it-fwmd/runs on invalid glosses without re-parsing tiers', () => {
    const invalid = '\\tx alpha beta\n\\bad line\n\\ft note with ``` ticks';
    const spans = glossSpans(invalid);
    const lines = invalid.split('\n');
    const slice = (s) => lines[s.line].slice(s.from, s.to);
    assert.deepEqual(
      spans.map((s) => [s.kind, s.word, s.free, slice(s)]),
      [
        ['tx', 0, -1, 'alpha'],
        ['tx', 1, -1, 'beta'],
        ['free', -1, 0, 'note with ``` ticks'],
      ],
    );
    // Malformed marker with no space gives no span (matches gloss-tiers.ts).
    assert.deepEqual(glossSpans('\\tx-seh'), []);
  });

  test('offset -> cell works for LF, CRLF, blockquote, and list examples', () => {
    const base = 'Before.\n\n```{.gloss}\n\\tx wrod  dos\n\\mb wr-od dos\n\\ge a-b   c\n\\ft free text\n```\n';
    const variants = [
      base,
      base.replace(/\n/g, '\r\n'),
      base.replace(/^(```|\\)/gm, '> $1'),
      base.replace(/^```\{/m, '- ```{').replace(/^(\\|```$)/gm, '  $1'),
    ];
    for (const md of variants) {
      const { sourceMap, pos, body } = parseSingleGloss(md);
      const od = md.indexOf('od', md.indexOf('\\mb'));
      const cell = glossCellAtOffset(sourceMap, pos, body, od, od + 2);
      assert.ok(cell, md);
      assert.equal(cell.kind, 'mb');
      assert.equal(cell.word, 0);
      assert.equal(cell.morph, 1);

      const outside = md.indexOf('\\tx ');
      assert.equal(glossCellAtOffset(sourceMap, pos, body, outside, outside + 3), null);

      const crossTier = md.indexOf('dos');
      assert.equal(glossCellAtOffset(sourceMap, pos, body, crossTier, md.indexOf('wr-od') + 2), null);

      const starts = glossStarts(sourceMap, pos, body.raw);
      const normFrom = sourceMap.lineIndex.origToNorm(md.indexOf('wrod'));
      const normTo = sourceMap.lineIndex.origToNorm(md.indexOf('dos') + 3);
      const hit = glossSpansInNormRange(body, starts, normFrom, normTo);
      assert.equal(hit.containing, null);
      assert.deepEqual(
        hit.overlapping.map((s) => [s.kind, s.word]),
        [
          ['tx', 0],
          ['tx', 1],
        ],
      );
    }
  });

  test('cell -> source range handles single cells, divided cells, and CRLF', () => {
    const md = 'Before.\r\n\r\n```{.gloss}\r\n\\tx ab cd\r\n\\mb a-b-c d\r\n\\ge x-y-z w\r\n\\ft hello\r\n```\r\n';
    const { sourceMap, pos, body } = parseSingleGloss(md);

    const single = cellSourceRange(sourceMap, pos, body, { kind: 'mb', word: 1, morph: 0, free: -1 });
    assert.equal(md.slice(single.from, single.to), 'd');

    const free = cellSourceRange(sourceMap, pos, body, { kind: 'free', word: -1, morph: -1, free: 0 });
    assert.equal(md.slice(free.from, free.to), 'hello');

    // When (word 0, morph 0) is divided into 2 pieces, it covers a- and b-; morph 1 shifts to c.
    const division = { word: 0, morph: 0, added: 1 };
    const dividedRange = cellSourceRange(
      sourceMap,
      pos,
      body,
      { kind: 'mb', word: 0, morph: 0, free: -1 },
      division,
    );
    assert.equal(md.slice(dividedRange.from, dividedRange.to), 'a-b-');

    const shiftedRange = cellSourceRange(
      sourceMap,
      pos,
      body,
      { kind: 'mb', word: 0, morph: 1, free: -1 },
      division,
    );
    assert.equal(md.slice(shiftedRange.from, shiftedRange.to), 'c');

    assert.equal(cellToModelMorph({ kind: 'mb', word: 0, morph: 1, free: -1 }, division), 2);
    assert.equal(cellToModelMorph({ kind: 'tx', word: 0, morph: -1, free: -1 }, division), -1);
    assert.equal(cellToModelMorph({ kind: 'free', word: -1, morph: -1, free: 0 }, division), -1);
  });

  test('diagnostic -> marked cells works before edits, after padding/insert/split, lost edits, and undo', () => {
    const md = '```{.gloss}\n\\tx aa bb cc\n\\mb aa bb cc\n\\ge a  b  c\n```\n';
    const { sourceMap, pos, raw, body } = parseSingleGloss(md);
    const starts = glossStarts(sourceMap, pos, raw);
    const bbStart = md.indexOf('bb', md.indexOf('\\mb'));
    const mark = glossMarkAt(sourceMap, pos, body, starts, bbStart, bbStart + 2);
    assert.ok(mark);

    const mbKey = (word, morph = 0) => ({ kind: 'mb', word, morph, free: -1 });
    assert.equal(isCellMarked(markedSpans(body, mark.at), mbKey(1, 0)), true);
    assert.equal(isCellMarked(markedSpans(body, mark.at), mbKey(0, 0)), false);

    // Repadding + inserting a word before (one edit) shifts the mark to word 2.
    const inserted = '\\tx aa  bb  cc\n\\mb zz  aa  bb  cc\n\\ge a   b   c';
    const [afterInsert] = carryGlossMarks([mark], inserted);
    assert.ok(afterInsert.at);
    const bodyIns = glossBody(inserted);
    assert.equal(isCellMarked(markedSpans(bodyIns, afterInsert.at), mbKey(2, 0)), true);
    assert.equal(isCellMarked(markedSpans(bodyIns, afterInsert.at), mbKey(1, 0)), false);

    // Dividing word 0 (aa -> a-a) shifts word 1's mark visually only by word index; model morph stays 0.
    const split = '\\tx aa  bb cc\n\\mb a-a bb cc\n\\ge a  b  c';
    const [afterSplit] = carryGlossMarks([mark], split);
    assert.ok(afterSplit.at);
    assert.equal(isCellMarked(markedSpans(glossBody(split), afterSplit.at), mbKey(1, 0)), true);

    // Editing all three tiers at once is not a single minimal edit, so the mark is dropped rather than guessed.
    const multiTier = '\\tx zz  aa  bb  cc\n\\mb zz  aa  bb  cc\n\\ge z   a   b   c';
    const [afterMultiTier] = carryGlossMarks([mark], multiTier);
    assert.equal(afterMultiTier.at, null);

    // Deleting the target word loses the mark rather than moving it to a neighbor.
    const deleted = '\\tx aa bb cc\n\\mb aa cc\n\\ge a  b  c';
    const [afterDelete] = carryGlossMarks([mark], deleted);
    assert.equal(afterDelete.at, null);

    // Undo back to origin restores the mark exactly.
    const [afterUndo] = carryGlossMarks([afterDelete], raw);
    assert.deepEqual(afterUndo.at, { from: mark.origin.from, to: mark.origin.to });
    assert.equal(glossMarkRange(sourceMap, pos, afterUndo).from, bbStart);
  });

  test('cell registry tracks cells and division without stale lookups or DOM data-pieces', () => {
    const t = mountTestEditor('```{.gloss}\n\\tx ab cd\n\\mb a-b cd\n\\ge x-y z\n```\n', {
      toolbar: 'none',
    });
    try {
      const gloss = t.document.querySelector('[data-fwmd-gloss]');
      const mb0 = t.document.querySelector('[data-fwmd-cell="mb"][data-word="0"][data-morph="0"]');
      const mb1 = t.document.querySelector('[data-fwmd-cell="mb"][data-word="0"][data-morph="1"]');
      assert.ok(gloss && mb0 && mb1);

      const hit = glossCellFromElement(mb1, t.document.body);
      assert.deepEqual(hit?.key, { kind: 'mb', word: 0, morph: 1, free: -1 });
      assert.equal(findGlossCellElement(gloss, hit.key), mb1);

      // Dividing mb0 updates the registry and never writes data-pieces to the DOM.
      mb0.tabIndex = 0;
      mb0.focus();
      mb0.textContent = 'a-x';
      mb0.dispatchEvent(new t.window.Event('input', { bubbles: true }));
      assert.equal(gloss.querySelector('[data-pieces]'), null);
      const div = getGlossDivision(gloss);
      assert.deepEqual(div, { word: 0, morph: 0, added: 1 });

      const raw = t.editor.getText().split('\n').slice(1, -2).join('\n');
      const body = glossBody(raw);
      // The divided column covers both source morphemes 0 and 1.
      assert.equal(spansForCell(gloss, { kind: 'mb', word: 0, morph: 0, free: -1 }, body).length, 2);
      assert.equal(
        findGlossCellElementForSpan(gloss, body.spans.find((s) => s.kind === 'mb' && s.word === 0 && s.morph === 1)),
        mb0,
      );
      assert.equal(
        standsFor(
          body.spans.find((s) => s.kind === 'mb' && s.word === 0 && s.morph === 2),
          { kind: 'mb', word: 0, morph: 1, free: -1 },
          div,
        ),
        true,
      );
      assert.equal(spansOfCell(body.spans, { kind: 'mb', word: 0, morph: 1, free: -1 }, div).length, 1);

      // Synthetic register / update / clear lifecycle prevents stale lookups.
      const fakeGloss = t.document.createElement('div');
      const oldCell = t.document.createElement('span');
      const newCell = t.document.createElement('span');
      const key = { kind: 'tx', word: 0, morph: -1, free: -1 };
      registerGlossCells(fakeGloss, [{ el: oldCell, key }]);
      assert.equal(glossCellFromElement(oldCell)?.el, oldCell);
      setGlossDivision(fakeGloss, { word: 0, morph: 0, added: 1 });
      assert.deepEqual(getGlossDivision(fakeGloss), { word: 0, morph: 0, added: 1 });
      registerGlossCells(fakeGloss, [{ el: newCell, key }]);
      assert.equal(glossCellFromElement(oldCell), null, 'replaced cell is no longer registered');
      assert.equal(glossCellFromElement(newCell)?.el, newCell);
      clearGlossCells(fakeGloss);
      assert.equal(glossCellFromElement(newCell), null, 'cleared gloss returns null');
    } finally {
      t.destroy();
    }
  });
});
