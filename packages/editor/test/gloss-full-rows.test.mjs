// Slice 2 tests for FWMD #266: full @fwmd/editor support for \lc, \wg, \wc, \ap, \wa, \am, \ms.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { AllSelection } from 'prosemirror-state';

import {
  deleteMorpheme,
  deleteWord,
  editMorphCell,
  editWordCell,
  insertMorpheme,
  insertWord,
  parseFwmd,
  parseGlossTiers,
  serializeGlossTiers,
  setMorphSense,
  splitMorphCell,
  writeGlossTiers,
} from '@fwmd/editor';
import { collectDeclaredFonts } from '../dist/plugins/font-notice.js';
import {
  carryGlossMarks,
  cellPieces,
  cellToModelMorph,
  glossBody,
  glossSpans,
  isMorphemeCellKind,
  isWordCellKind,
  markedSpans,
  standsFor,
} from '../dist/gloss-cells.js';
import { mountTestEditor } from './_dom-harness.mjs';
import { open } from './_operate.mjs';

const WA1 = '9017f047-017e-5f49-aca5-a2d1eb6e0847';
const WA2 = 'b407dfb9-56a3-5957-9247-a63117cb1ed1';
const AM1 = 'bc1d6abb-8a1e-5cf2-890c-09f7c1eec59a';
const AM2 = 'ac6587b8-2743-5051-9d87-a41063112da0';
const AM3 = '930e464c-7b29-5005-ad4e-33bd7a907184';
const MS1 = '065d6c71-9322-5a2b-aa90-d66c71f9ddb0';
const MS2 = '93654a27-3a1f-58f6-b236-b0ba59e81b27';
const MS3 = 'cd4dacf4-1517-5608-9bd5-1901b42e5ba2';
const SN1 = '8ef5e2b7-0f92-516b-9ab1-544faa2d7bb0';
const SN2 = 'c0682c6f-b2a8-5f3f-8d4b-f29c85dd498d';
const SN3 = '14d6d17a-e7a1-5d61-b5a5-6dcd94b7bef0';
const SN_NEW = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';

const FULL_RAW = [
  '\\tx  Juma  ,  Watoto        wanasoma',
  '\\mb  ?     *  wa-    toto   soma',
  '\\lc  ?     *  wa-    toto   soma-1',
  '\\ge  ?     *  2-     child  read',
  '\\ps  ?     *  n:Any- n      v',
  '\\wg  ?     *  children      reads',
  '\\wc  ?     *  n             v',
  '\\ap  none  *  approved      parser',
  "\\ft  'Juma, the children read.'",
  "\\lt  'Juma, child read.'",
  '\\nt  Note.',
  `\\wa  * * ${WA1} ${WA2}`,
  `\\am  * * ${AM1} ${AM2} ${AM3}`,
  `\\ms  * * ${MS1} ${MS2} ${MS3}`,
  `\\sn  * * ${SN1} ${SN2} ${SN3}`,
].join('\n');

const FULL_DOC = `---\nfwmd: 1\nvernacular: sw\nanalysis: en\n---\n\n\`\`\`{.gloss}\n${FULL_RAW}\n\`\`\`\n`;

const ALL_APPROVED_RAW = [
  '\\tx  Watoto        soma',
  '\\mb  wa-    toto   soma',
  '\\lc  wa-    toto   soma',
  '\\ge  2-     child  read',
  '\\ps  n:Any- n      v',
  '\\wg  children      read',
  '\\wc  n             v',
  '\\ap  approved      approved',
  "\\ft  'Children read.'",
  `\\wa  ${WA1} ${WA2}`,
  `\\am  ${AM1} ${AM2} ${AM3}`,
  `\\ms  ${MS1} ${MS2} ${MS3}`,
  `\\sn  ${SN1} ${SN2} ${SN3}`,
].join('\n');

const DEFAULTS = { vernacular: 'sw', analysis: 'en' };
const markerOf = (line) => line.match(/^\\([a-z]+)/)?.[1];
const parseFull = (raw = FULL_RAW) => {
  const m = parseGlossTiers(raw, DEFAULTS);
  assert.equal(m.ok, true);
  return m;
};

describe('gloss-model full rows & canonical serialization', () => {
  test('fixtures/l2-gloss-full-rows round-trips byte-exact through serializeGlossTiers', () => {
    const md = readFileSync(new URL('../../../fixtures/l2-gloss-full-rows/input.md', import.meta.url), 'utf8');
    const raw = md.split('```{.gloss #ex-juma guid=6205c1f7-5653-5671-b9dd-8356d14aa10f}\n')[1].split('\n```')[0];
    const parsed = parseGlossTiers(raw, DEFAULTS);
    assert.equal(parsed.ok, true);
    assert.equal(serializeGlossTiers(parsed), raw);
    const wr = writeGlossTiers(parsed, DEFAULTS);
    assert.equal(wr.ok, true);
    assert.equal(wr.raw, raw);
  });

  test('non-canonical file order is normalized to ADR 0004 canonical order with IDs last and unpadded', () => {
    const shuffled = [
      `\\sn  ${SN1} ${SN2} ${SN3}`,
      `\\ms  ${MS1} ${MS2} ${MS3}`,
      `\\am  ${AM1} ${AM2} ${AM3}`,
      `\\wa  ${WA1}   ${WA2}`,
      '\\nt  Note.',
      "\\ft  'Free.'",
      '\\ap  approved  approved',
      '\\wc  n  v',
      '\\wg  children  read',
      '\\ps  n:Any- n  v',
      '\\ge  2- child  read',
      '\\lc  wa- toto  soma-1',
      '\\mb  wa- toto  soma',
      '\\tx  Watoto  soma',
    ].join('\n');
    const m = parseFull(shuffled);
    const out = serializeGlossTiers(m);
    const lines = out.split('\n');
    assert.deepEqual(lines.map(markerOf), [
      'tx', 'mb', 'lc', 'ge', 'ps', 'wg', 'wc', 'ap', 'nt', 'ft', 'wa', 'am', 'ms', 'sn',
    ]);
    assert.equal(lines[10], `\\wa  ${WA1} ${WA2}`);
    assert.equal(lines[11], `\\am  ${AM1} ${AM2} ${AM3}`);
    assert.equal(lines[12], `\\ms  ${MS1} ${MS2} ${MS3}`);
    assert.equal(lines[13], `\\sn  ${SN1} ${SN2} ${SN3}`);
    // lc keeps its internal hyphen intact (never split or modified).
    assert.equal(parseFull(out).words[1].morphs[0].lc, 'soma-1');
  });

  test('word-only gloss with wg/wc/ap/wa pads word widths and keeps wa unpadded', () => {
    const raw = [
      '\\tx  a   b',
      '\\wg  very.long.gloss  x',
      '\\wc  n  v',
      '\\ap  approved  unapproved',
      `\\wa  ${WA1}    ${WA2}`,
    ].join('\n');
    const out = serializeGlossTiers(parseFull(raw));
    const lines = out.split('\n');
    assert.deepEqual(lines, [
      '\\tx  a                b',
      '\\wg  very.long.gloss  x',
      '\\wc  n                v',
      '\\ap  approved         unapproved',
      `\\wa  ${WA1} ${WA2}`,
    ]);
  });

  test('writeGlossTiers refuses invalid approval or GUID values', () => {
    const m1 = parseFull();
    m1.words[2].ap = 'bogus';
    assert.equal(writeGlossTiers(m1, DEFAULTS).ok, false);

    const m2 = parseFull();
    m2.words[2].wa = 'not-a-guid';
    assert.equal(writeGlossTiers(m2, DEFAULTS).ok, false);

    const m3 = parseFull();
    m3.words[2].morphs[0].am = 'not-a-guid';
    assert.equal(writeGlossTiers(m3, DEFAULTS).ok, false);

    const m4 = parseFull();
    m4.words[2].morphs[0].ms = 'not-a-guid';
    assert.equal(writeGlossTiers(m4, DEFAULTS).ok, false);
  });
});

describe('ADR 0004 stale-ID & approval reset table', () => {
  test('editing an analysed tx word resets wa/am/ms/sn to * and ap to unapproved', () => {
    const m = parseFull();
    editWordCell(m, 2, 'tx', 'Watotu');
    assert.equal(m.words[2].wa, '*');
    assert.equal(m.words[2].ap, 'unapproved');
    assert.deepEqual(m.words[2].morphs.map((x) => [x.am, x.ms, x.sn]), [
      ['*', '*', '*'],
      ['*', '*', '*'],
    ]);
    // Unedited word is untouched.
    assert.equal(m.words[3].wa, WA2);
    assert.equal(m.words[3].ap, 'parser');
    assert.equal(m.words[3].morphs[0].am, AM3);
  });

  test('editing an unanalysed tx word keeps ap as none and resets IDs to *', () => {
    const m = parseFull();
    editWordCell(m, 0, 'tx', 'Ali');
    assert.equal(m.words[0].tx, 'Ali');
    assert.equal(m.words[0].wa, '*');
    assert.equal(m.words[0].ap, 'none');
    assert.equal(m.words[0].morphs[0].am, '*');
  });

  test('editing tx on tx+ap+wa or mb:? with populated wg/wc sets ap to unapproved, not none', () => {
    const txApWa = parseFull(`\\tx  w\n\\ap  approved\n\\wa  ${WA1}`);
    editWordCell(txApWa, 0, 'tx', 'w2');
    assert.equal(txApWa.words[0].wa, '*');
    assert.equal(txApWa.words[0].ap, 'unapproved');

    const wgPopulated = parseFull([
      '\\tx  w',
      '\\mb  ?',
      '\\ge  ?',
      '\\wg  word',
      '\\wc  n',
      '\\ap  approved',
      `\\wa  ${WA1}`,
    ].join('\n'));
    editWordCell(wgPopulated, 0, 'tx', 'w2');
    assert.equal(wgPopulated.words[0].wa, '*');
    assert.equal(wgPopulated.words[0].ap, 'unapproved');
  });

  test('editing mb resets morpheme am/ms/sn to *, lc to ?, and word wa to *, ap to unapproved', () => {
    const m = parseFull();
    editMorphCell(m, 2, 0, 'mb', 'vi-');
    assert.equal(m.words[2].morphs[0].lc, '?');
    assert.equal(m.words[2].morphs[0].am, '*');
    assert.equal(m.words[2].morphs[0].ms, '*');
    assert.equal(m.words[2].morphs[0].sn, '*');
    // Sibling morpheme keeps its own IDs & lc.
    assert.equal(m.words[2].morphs[1].lc, 'toto');
    assert.equal(m.words[2].morphs[1].am, AM2);
    assert.equal(m.words[2].morphs[1].ms, MS2);
    assert.equal(m.words[2].morphs[1].sn, SN2);
    // Word-level ID & approval reset.
    assert.equal(m.words[2].wa, '*');
    assert.equal(m.words[2].ap, 'unapproved');
  });

  test('editing ge or ps resets morpheme am/ms/sn to *, keeps lc, resets word wa/ap', () => {
    for (const [field, val] of [['ge', 'kids'], ['ps', 'noun']]) {
      const m = parseFull();
      editMorphCell(m, 2, 1, field, val);
      assert.equal(m.words[2].morphs[1].lc, 'toto', field);
      assert.equal(m.words[2].morphs[1].am, '*', field);
      assert.equal(m.words[2].morphs[1].ms, '*', field);
      assert.equal(m.words[2].morphs[1].sn, '*', field);
      assert.equal(m.words[2].morphs[0].am, AM1, field);
      assert.equal(m.words[2].wa, '*', field);
      assert.equal(m.words[2].ap, 'unapproved', field);
    }
  });

  test('editing wg sets ap to unapproved and keeps ALL IDs', () => {
    const m = parseFull();
    editWordCell(m, 2, 'wg', 'kids');
    assert.equal(m.words[2].wg, 'kids');
    assert.equal(m.words[2].ap, 'unapproved');
    assert.equal(m.words[2].wa, WA1);
    assert.equal(m.words[2].morphs[0].am, AM1);
    assert.equal(m.words[2].morphs[0].ms, MS1);
    assert.equal(m.words[2].morphs[0].sn, SN1);
  });

  test('editing wc resets wa to * and ap to unapproved, keeping morpheme IDs', () => {
    const m = parseFull();
    editWordCell(m, 2, 'wc', 'np');
    assert.equal(m.words[2].wc, 'np');
    assert.equal(m.words[2].wa, '*');
    assert.equal(m.words[2].ap, 'unapproved');
    assert.equal(m.words[2].morphs[0].am, AM1);
    assert.equal(m.words[2].morphs[0].ms, MS1);
    assert.equal(m.words[2].morphs[0].sn, SN1);
  });

  test('no-op edits leave all IDs, lc, and approval intact', () => {
    const m = parseFull();
    editWordCell(m, 2, 'tx', 'Watoto');
    editWordCell(m, 2, 'wg', 'children');
    editWordCell(m, 2, 'wc', 'n');
    editMorphCell(m, 2, 0, 'mb', 'wa-');
    editMorphCell(m, 2, 0, 'ge', '2-');
    editMorphCell(m, 2, 0, 'ps', 'n:Any-');
    assert.equal(m.words[2].wa, WA1);
    assert.equal(m.words[2].ap, 'approved');
    assert.equal(m.words[2].morphs[0].lc, 'wa-');
    assert.equal(m.words[2].morphs[0].am, AM1);
    assert.equal(m.words[2].morphs[0].ms, MS1);
    assert.equal(m.words[2].morphs[0].sn, SN1);
  });

  test('splitting a morpheme resets original & new slots and word wa/ap', () => {
    const m = parseFull();
    splitMorphCell(m, 3, 0, 'som-a');
    assert.equal(m.words[3].morphs.length, 2);
    assert.deepEqual(m.words[3].morphs, [
      { mb: 'som-', lc: '?', ge: 'read', ps: 'v', am: '*', ms: '*', sn: '*' },
      { mb: 'a', lc: '?', ge: '?', ps: '?', am: '*', ms: '*', sn: '*' },
    ]);
    assert.equal(m.words[3].wa, '*');
    assert.equal(m.words[3].ap, 'unapproved');
    assert.equal(writeGlossTiers(m, DEFAULTS).ok, true);
  });

  test('insertWord, deleteWord, insertMorpheme, deleteMorpheme initialize new slots and reset word wa/ap', () => {
    const m = parseFull();
    insertWord(m, 2, 'na');
    assert.equal(m.words.length, 5);
    assert.deepEqual(m.words[2], {
      tx: 'na',
      wg: '?',
      wc: '?',
      ap: 'none',
      wa: '*',
      morphs: [{ mb: '?', lc: '?', ge: '?', ps: '?', am: '*', ms: '*', sn: '*' }],
    });
    deleteWord(m, 2);
    assert.equal(m.words.length, 4);

    insertMorpheme(m, 3, 0, 'a-');
    assert.equal(m.words[3].morphs.length, 2);
    assert.deepEqual(m.words[3].morphs[0], { mb: 'a-', lc: '?', ge: '?', ps: '?', am: '*', ms: '*', sn: '*' });
    assert.equal(m.words[3].wa, '*');
    assert.equal(m.words[3].ap, 'unapproved');
    assert.equal(writeGlossTiers(m, DEFAULTS).ok, true);

    deleteMorpheme(m, 3, 0);
    assert.equal(m.words[3].morphs.length, 1);
    assert.equal(writeGlossTiers(m, DEFAULTS).ok, true);

    // Deleting the sole word or sole morpheme is a no-op.
    const one = parseFull('\\tx a\n\\mb a\n\\ge x');
    deleteWord(one, 0);
    deleteMorpheme(one, 0, 0);
    assert.equal(one.words.length, 1);
    assert.equal(one.words[0].morphs.length, 1);
  });

  test('setMorphSense sets sn and resets am/ms to *', () => {
    const m = parseFull();
    setMorphSense(m, 2, 0, SN_NEW);
    assert.equal(m.words[2].morphs[0].sn, SN_NEW);
    assert.equal(m.words[2].morphs[0].am, '*');
    assert.equal(m.words[2].morphs[0].ms, '*');
    // Other morpheme stays intact.
    assert.equal(m.words[2].morphs[1].am, AM2);
    assert.equal(m.words[2].morphs[1].ms, MS2);
  });

  test('editing ft/lt/nt changes no IDs or approval', () => {
    const m = parseFull();
    m.freeTiers.forEach((ft) => { ft.text = 'changed'; });
    assert.equal(m.words[2].wa, WA1);
    assert.equal(m.words[2].ap, 'approved');
    assert.equal(m.words[2].morphs[0].am, AM1);
    assert.equal(m.words[2].morphs[0].ms, MS1);
    assert.equal(m.words[2].morphs[0].sn, SN1);
  });
});

describe('gloss-cells explicit tier-level classification', () => {
  test('word-level tiers never enter morpheme division math; lc is flat morpheme-level', () => {
    for (const k of ['tx', 'wg', 'wc', 'ap', 'wa']) {
      assert.equal(isWordCellKind(k), true, k);
      assert.equal(isMorphemeCellKind(k), false, k);
    }
    for (const k of ['mb', 'lc', 'ge', 'ps', 'am', 'ms', 'sn']) {
      assert.equal(isMorphemeCellKind(k), true, k);
      assert.equal(isWordCellKind(k), false, k);
    }
    const div = { word: 2, morph: 0, added: 1 };
    assert.equal(cellToModelMorph({ kind: 'wg', word: 2, morph: -1, free: -1 }, div), -1);
    assert.equal(cellToModelMorph({ kind: 'wc', word: 2, morph: -1, free: -1 }, div), -1);
    assert.equal(cellToModelMorph({ kind: 'ap', word: 2, morph: -1, free: -1 }, div), -1);
    assert.equal(cellToModelMorph({ kind: 'wa', word: 2, morph: -1, free: -1 }, div), -1);
    assert.equal(cellPieces({ kind: 'wg', word: 2, morph: 0, free: -1 }, div), 1);
    assert.equal(cellToModelMorph({ kind: 'lc', word: 2, morph: 1, free: -1 }, div), 2);
    assert.equal(cellPieces({ kind: 'lc', word: 2, morph: 0, free: -1 }, div), 2);

    const spans = glossSpans(FULL_RAW);
    assert.equal(spans.some((s) => ['wa', 'am', 'ms', 'sn'].includes(s.kind)), false);
    const lines = FULL_RAW.split('\n');
    const slice = (s) => lines[s.line].slice(s.from, s.to);
    assert.deepEqual(
      spans.filter((s) => s.kind === 'lc').map((s) => [s.word, s.morph, slice(s)]),
      [[0, 0, '?'], [1, 0, '*'], [2, 0, 'wa-'], [2, 1, 'toto'], [3, 0, 'soma-1']],
    );
    assert.deepEqual(
      spans.filter((s) => s.kind === 'wg').map((s) => [s.word, slice(s)]),
      [[0, '?'], [1, '*'], [2, 'children'], [3, 'reads']],
    );
    const wgSpan = spans.find((s) => s.kind === 'wg' && s.word === 2);
    assert.equal(standsFor(wgSpan, { kind: 'wg', word: 2, morph: -1, free: -1 }, div), true);
  });

  test('carryGlossMarks keeps lc hyphen spacing distinct from mb', () => {
    const raw = '\\tx a\n\\mb wa-toto\n\\lc wa- toto\n\\ge 2-child';
    const from = raw.indexOf('toto', raw.indexOf('\\lc'));
    const mark = { origin: { raw, from, to: from + 4 }, raw, at: { from, to: from + 4 } };
    const repadded = '\\tx a\n\\mb wa-toto\n\\lc wa-   toto\n\\ge 2-child';
    const [next] = carryGlossMarks([mark], repadded);
    assert.ok(next.at);
    assert.equal(markedSpans(glossBody(repadded), next.at)[0]?.kind, 'lc');
  });
});

describe('node view, clipboard, and font-notice for full interlinear rows', () => {
  test('renders wg/wc editable, lc read-only, ap conditional, and hides all ID rows', () => {
    const h = mountTestEditor(FULL_DOC, { toolbar: 'none' });
    try {
      const gloss = h.pmEl().querySelector('.fwmd-gloss');
      assert.equal(gloss.classList.contains('is-invalid'), false);
      assert.equal(gloss.querySelector('.fwmd-gloss-raw'), null);

      // No ID GUID ever appears in the rendered DOM.
      for (const guid of [WA1, WA2, AM1, AM2, AM3, MS1, MS2, MS3, SN1, SN2, SN3]) {
        assert.equal(gloss.textContent.includes(guid), false, guid);
      }

      // lc is read-only with vernacular language.
      const lcEls = [...gloss.querySelectorAll('.fwmd-flex-lc')];
      assert.deepEqual(lcEls.map((el) => el.textContent), ['?', '*', 'wa-', 'toto', 'soma-1']);
      assert.equal(lcEls[0].contentEditable, 'false');
      assert.equal(lcEls[0].getAttribute('lang'), 'sw');

      // wg and wc are editable with analysis language.
      const wg2 = gloss.querySelector('[data-fwmd-cell="wg"][data-word="2"]');
      const wc2 = gloss.querySelector('[data-fwmd-cell="wc"][data-word="2"]');
      assert.equal(wg2.contentEditable, 'true');
      assert.equal(wg2.getAttribute('lang'), 'en');
      assert.equal(wc2.contentEditable, 'true');
      assert.equal(wc2.getAttribute('lang'), 'en');

      // ap blanks approved/* and shows none/parser.
      const apEls = [...gloss.querySelectorAll('.fwmd-flex-ap')];
      assert.deepEqual(apEls.map((el) => el.textContent), ['none', '', '', 'parser']);
      assert.equal(apEls.every((el) => el.hidden === false), true);
      assert.equal(apEls[0].hasAttribute('lang'), false);

      // Editing wg updates wg, sets ap to unapproved live, keeps IDs.
      wg2.textContent = 'kids';
      wg2.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      assert.equal(apEls[2].textContent, 'unapproved');
      let m = parseFull(h.editor.getText().split('```{.gloss}\n')[1].split('\n```')[0]);
      assert.equal(m.words[2].wa, WA1);
      assert.equal(m.words[2].ap, 'unapproved');

      // Editing wc resets wa to * and keeps morpheme IDs.
      wc2.textContent = 'np';
      wc2.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      m = parseFull(h.editor.getText().split('```{.gloss}\n')[1].split('\n```')[0]);
      assert.equal(m.words[2].wa, '*');
      assert.equal(m.words[2].morphs[0].am, AM1);

      // Editing mb resets lc display live to '?'.
      const mb3 = gloss.querySelector('[data-fwmd-cell="mb"][data-word="3"][data-morph="0"]');
      mb3.textContent = 'som';
      mb3.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      assert.equal(lcEls[4].textContent, '?');

      // No "undefined" labels anywhere.
      assert.equal(gloss.textContent.includes('undefined'), false);
    } finally {
      h.destroy();
    }
  });

  test('clearing a divided mb cell refreshes read-only lc and ap DOM back to base', () => {
    const h = mountTestEditor(FULL_DOC, { toolbar: 'none' });
    try {
      const gloss = h.pmEl().querySelector('.fwmd-gloss');
      const lc4 = [...gloss.querySelectorAll('.fwmd-flex-lc')][4];
      const ap3 = [...gloss.querySelectorAll('.fwmd-flex-ap')][3];
      const mb3 = gloss.querySelector('[data-fwmd-cell="mb"][data-word="3"][data-morph="0"]');
      assert.equal(lc4.textContent, 'soma-1');
      assert.equal(ap3.textContent, 'parser');

      mb3.textContent = 'som-a';
      mb3.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      assert.equal(lc4.textContent, '?');
      assert.equal(ap3.textContent, 'unapproved');

      mb3.textContent = '';
      mb3.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      assert.equal(lc4.textContent, 'soma-1');
      assert.equal(ap3.textContent, 'parser');
    } finally {
      h.destroy();
    }
  });

  test('ap row is hidden when all words are approved and appears live when a word is edited', () => {
    const doc = `---\nfwmd: 1\nvernacular: sw\nanalysis: en\n---\n\n\`\`\`{.gloss}\n${ALL_APPROVED_RAW}\n\`\`\`\n`;
    const h = mountTestEditor(doc, { toolbar: 'none' });
    try {
      const gloss = h.pmEl().querySelector('.fwmd-gloss');
      const apLabel = gloss.querySelector('.fwmd-flex-lbl.ap');
      const apEls = [...gloss.querySelectorAll('.fwmd-flex-ap')];
      assert.equal(apLabel.hidden, true);
      assert.equal(apEls.every((el) => el.hidden), true);

      const tx0 = gloss.querySelector('[data-fwmd-cell="tx"][data-word="0"]');
      tx0.textContent = 'Watotu';
      tx0.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      assert.equal(apLabel.hidden, false);
      assert.equal(apEls[0].textContent, 'unapproved');
      assert.equal(apEls[1].textContent, '');
    } finally {
      h.destroy();
    }
  });

  test('untouched full-rows gloss round-trips verbatim through parseFwmd/getText', () => {
    const h = mountTestEditor(FULL_DOC, { toolbar: 'none' });
    try {
      assert.equal(h.editor.getText(), FULL_DOC);
    } finally {
      h.destroy();
    }
  });

  test('clipboard HTML and plain text render new rows cleanly without IDs or undefined labels', () => {
    const h = open(FULL_DOC);
    try {
      h.view.dispatch(h.view.state.tr.setSelection(new AllSelection(h.view.state.doc)));
      const { dom, text } = h.view.serializeForClipboard(h.view.state.selection.content());
      const table = dom.querySelector('table');
      assert.ok(table);
      const htmlRows = [...table.querySelectorAll('tr')].map((tr) => [...tr.children].map((td) => td.textContent));
      assert.deepEqual(htmlRows, [
        ['(1)', 'Juma', ',', 'Watoto', 'wanasoma'],
        ['?', '', 'wa-', 'toto', 'soma'],
        ['?', '', 'wa-', 'toto', 'soma-1'],
        ['?', '', '2-', 'child', 'read'],
        ['?', '', 'n:Any-', 'n', 'v'],
        ['?', '', 'children', 'reads'],
        ['?', '', 'n', 'v'],
        ['none', '', '', 'parser'],
        ["'Juma, the children read.'"],
        ["Lit: 'Juma, child read.'"],
        ['Note: Note.'],
      ]);
      for (const guid of [WA1, WA2, AM1, MS1, SN1]) {
        assert.equal(table.textContent.includes(guid), false);
        assert.equal(text.includes(guid), false);
      }
      assert.equal(table.textContent.includes('undefined'), false);
      assert.equal(text.includes('undefined'), false);
      // Plain text omits \ap and ID rows.
      assert.equal(text.includes('unapproved'), false);
      assert.equal(text.includes('parser'), false);
      assert.equal(text.includes('soma-1'), true);
      assert.equal(text.includes('children'), true);
      assert.equal(text.includes('wa- toto'), true);
    } finally {
      h.destroy();
    }
  });

  test('font-notice attributes lc to vernacular, wg/wc to analysis, and ignores ap and ID rows', () => {
    const doc = [
      '---',
      'fwmd: 1',
      'vernacular: sw',
      'analysis: en',
      'writing-systems:',
      '  qaa-x-lc:',
      '    name: LcFont',
      '    font: FakeLcFont',
      '  qaa-x-wg:',
      '    name: WgFont',
      '    font: FakeWgFont',
      '  qaa-x-wc:',
      '    name: WcFont',
      '    font: FakeWcFont',
      '---',
      '',
      '```{.gloss}',
      '\\tx-sw  w',
      '\\mb-sw  w',
      '\\lc-qaa-x-lc  headword',
      '\\ge-en  g',
      '\\wg-qaa-x-wg  wordgloss',
      '\\wc-qaa-x-wc  wordcat',
      '\\ap  parser',
      `\\wa  ${WA1}`,
      `\\am  ${AM1}`,
      `\\ms  ${MS1}`,
      `\\sn  ${SN1}`,
      '```',
      '',
    ].join('\n');
    const parsed = parseFwmd(doc);
    assert.equal(parsed.ok, true);
    const declared = collectDeclaredFonts(parsed.doc, parsed.meta);
    const byFont = new Map(declared.map((d) => [d.font, d]));
    assert.equal(byFont.get('FakeLcFont')?.sample, 'headword');
    assert.equal(byFont.get('FakeWgFont')?.sample, 'wordgloss');
    assert.equal(byFont.get('FakeWcFont')?.sample, 'wordcat');
    assert.equal(declared.some((d) => d.sample.includes(WA1) || d.sample.includes('parser')), false);
  });
});

describe('gloss-model & editor \\wt and \\wq support', () => {
  const WT_WQ_RAW = [
    '\\tx  Juma  ,  Watoto        wanasoma',
    '\\mb  ?     *  wa-    toto   soma',
    '\\lc  ?     *  wa-    toto   soma-1',
    '\\ge  ?     *  2-     child  read',
    '\\ps  ?     *  n:Any- n      v',
    '\\wg  ?     *  children      reads',
    '\\wc  ?     *  n             v',
    '\\wt  Juma  *  the.children  they.read|read',
    '\\ap  none  *  approved      parser',
    "\\ft  'Juma, the children read.'",
    "\\lt  'Juma, child read.'",
    '\\nt  Note.',
    `\\wa  * * ${WA1} ${WA2}`,
    `\\am  * * ${AM1} ${AM2} ${AM3}`,
    `\\ms  * * ${MS1} ${MS2} ${MS3}`,
    `\\sn  * * ${SN1} ${SN2} ${SN3}`,
    '\\wq  lex * llm:doubt;left=1;partial dict',
  ].join('\n');

  test('canonical writer order puts wt after wc (before ap) and wq last after sn', () => {
    const parsed = parseGlossTiers(WT_WQ_RAW, DEFAULTS);
    assert.equal(parsed.ok, true);
    const out = serializeGlossTiers(parsed);
    assert.deepEqual(
      out.split('\n').map(markerOf),
      ['tx', 'mb', 'lc', 'ge', 'ps', 'wg', 'wc', 'wt', 'ap', 'ft', 'lt', 'nt', 'wa', 'am', 'ms', 'sn', 'wq'],
    );
    const wr = writeGlossTiers(parsed, DEFAULTS);
    assert.equal(wr.ok, true);
    assert.equal(wr.raw, out);
  });

  test('editing tx, mb, ge, or wt clears that word wq to *; wg, wc, ps leave wq intact', () => {
    for (const [fn, expected] of [
      [(m) => editWordCell(m, 2, 'tx', 'Watoto2'), '*'],
      [(m) => editMorphCell(m, 2, 0, 'mb', 'mi-'), '*'],
      [(m) => editMorphCell(m, 2, 1, 'ge', 'kid'), '*'],
      [(m) => editWordCell(m, 2, 'wt', 'kids'), '*'],
      [(m) => splitMorphCell(m, 2, 1, 'to-to'), '*'],
      [(m) => editWordCell(m, 2, 'wg', 'kids'), 'llm:doubt;left=1;partial'],
      [(m) => editWordCell(m, 2, 'wc', 'pn'), 'llm:doubt;left=1;partial'],
      [(m) => editMorphCell(m, 2, 1, 'ps', 'n:Com'), 'llm:doubt;left=1;partial'],
    ]) {
      const m = parseFull(WT_WQ_RAW);
      fn(m);
      assert.equal(m.words[2].wq, expected);
      assert.equal(m.words[3].wq, 'dict');
    }
  });

  test('insertWord and deleteWord keep wt and wq aligned with tx', () => {
    const m = parseFull(WT_WQ_RAW);
    insertWord(m, 2, 'sana');
    assert.equal(m.words[2].wt, '?');
    assert.equal(m.words[2].wq, '*');
    assert.equal(m.words[3].wt, 'the.children');
    assert.equal(m.words[3].wq, 'llm:doubt;left=1;partial');
    deleteWord(m, 2);
    assert.equal(m.words[2].wt, 'the.children');
    assert.equal(m.words[2].wq, 'llm:doubt;left=1;partial');
  });

  test('insertMorpheme and deleteMorpheme reset word wq to * alongside wa and ap', () => {
    const m1 = parseFull(WT_WQ_RAW);
    insertMorpheme(m1, 2, 0, 'ka-');
    assert.equal(m1.words[2].wq, '*');
    assert.equal(m1.words[2].wa, '*');
    assert.equal(m1.words[2].ap, 'unapproved');
    assert.equal(m1.words[3].wq, 'dict');

    const m2 = parseFull(WT_WQ_RAW);
    deleteMorpheme(m2, 2, 0);
    assert.equal(m2.words[2].wq, '*');
    assert.equal(m2.words[2].wa, '*');
    assert.equal(m2.words[2].ap, 'unapproved');
    assert.equal(m2.words[3].wq, 'dict');
  });

  test('glossSpans emits wt spans and omits hidden wq spans', () => {
    const spans = glossSpans(WT_WQ_RAW);
    assert.equal(spans.some((s) => s.kind === 'wt'), true);
    assert.equal(spans.some((s) => s.kind === 'wq'), false);
  });

  test('DOM renders editable wt cells and hides wq; clipboard and font-notice include wt and omit wq', () => {
    const doc = [
      '---',
      'fwmd: 1',
      'vernacular: sw',
      'analysis: en',
      'writing-systems:',
      '  qaa-x-wt:',
      '    name: WtFont',
      '    font: FakeWtFont',
      '---',
      '',
      '```{.gloss}',
      '\\tx-sw  Watoto  wanasoma',
      '\\mb-sw  wa- toto  soma',
      '\\ge-en  2- child  read',
      '\\wt-qaa-x-wt  children  they.read',
      '\\wq  lex  llm:doubt;left=1',
      '```',
      '',
    ].join('\n');
    const parsed = parseFwmd(doc);
    assert.equal(parsed.ok, true);
    const declared = collectDeclaredFonts(parsed.doc, parsed.meta);
    const wtFont = declared.find((d) => d.font === 'FakeWtFont');
    assert.equal(wtFont?.sample, 'childrenthey.read');
    assert.equal(declared.some((d) => d.sample.includes('llm:doubt')), false);

    const h = open(doc);
    try {
      const wtCells = [...h.view.dom.querySelectorAll('[data-fwmd-cell="wt"]')];
      assert.deepEqual(wtCells.map((el) => el.textContent), ['children', 'they.read']);
      assert.equal(h.view.dom.textContent.includes('llm:doubt'), false);
      assert.equal(h.view.dom.querySelectorAll('[data-fwmd-cell="wq"]').length, 0);

      // Copy clipboard HTML and plain text
      const { view } = h;
      view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
      const { dom, text } = view.serializeForClipboard(view.state.selection.content());
      assert.equal(dom.textContent.includes('they.read'), true);
      assert.equal(text.includes('they.read'), true);
      assert.equal(dom.textContent.includes('llm:doubt'), false);
      assert.equal(text.includes('llm:doubt'), false);
    } finally {
      h.destroy();
    }
  });
});
