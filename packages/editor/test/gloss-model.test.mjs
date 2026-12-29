import assert from 'node:assert/strict';
import test from 'node:test';

import {
  editMorphCell,
  isValidBcp47Tag,
  morphsOfToken,
  parseGlossTiers,
  serializeGlossTiers,
  setMorphSense,
  wordsOfLine,
} from '@fwmd/editor';
import { check } from 'markdown-it-fwmd';
import {
  morphsOfToken as fwmdMorphsOfToken,
  validTag as fwmdValidTag,
  wordsOfLine as fwmdWordsOfLine,
} from 'markdown-it-fwmd/gloss';

test('parseGlossTiers & serializeGlossTiers: tx-only gloss', () => {
  const raw = [
    '\\tx-seh  ndapalita bukhu',
    "\\ft-en   'I bought a book.'",
  ].join('\n');

  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.hasMorphemes, false);
  assert.equal(parsed.hasPs, false);
  assert.equal(parsed.words.length, 2);
  assert.deepEqual(parsed.words.map((w) => w.tx), ['ndapalita', 'bukhu']);
  assert.equal(parsed.freeTiers.length, 1);
  assert.equal(parsed.freeTiers[0].marker, 'ft');

  const ser = serializeGlossTiers(parsed);
  const reparsed = parseGlossTiers(ser);
  assert.equal(reparsed.ok, true);
  if (!reparsed.ok) return;
  assert.deepEqual(reparsed.words, parsed.words);
  assert.deepEqual(reparsed.freeTiers, parsed.freeTiers);
});

test('parseGlossTiers & serializeGlossTiers: tx + mb + ge with Leipzig rule 2 joined tokens', () => {
  const raw = [
    '\\tx-seh  ndapalita mwana',
    '\\mb-seh  nda- pa- lit -a mw=ana',
    '\\ge-en   1SG- PST- buy -FV CL1=child',
    "\\ft-en   'I bought a child.'",
  ].join('\n');

  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.hasMorphemes, true);
  assert.equal(parsed.hasPs, false);
  assert.equal(parsed.words.length, 2);
  assert.deepEqual(parsed.words[0], {
    tx: 'ndapalita',
    morphs: [
      { mb: 'nda-', ge: '1SG-' },
      { mb: 'pa-', ge: 'PST-' },
      { mb: 'lit', ge: 'buy' },
      { mb: '-a', ge: '-FV' },
    ],
  });
  assert.deepEqual(parsed.words[1], {
    tx: 'mwana',
    morphs: [
      { mb: 'mw=', ge: 'CL1=' },
      { mb: 'ana', ge: 'child' },
    ],
  });

  const ser = serializeGlossTiers(parsed);
  // Verify space-padded column alignment in serialized plain text
  const lines = ser.split('\n');
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.equal(line.endsWith(' '), false, `Line should not have trailing spaces: ${JSON.stringify(line)}`);
  }
  assert.ok(lines[0].startsWith('\\tx-seh  ndapalita'));
  assert.ok(lines[1].startsWith('\\mb-seh  nda- pa-  lit -a'));
  assert.ok(lines[2].startsWith('\\ge-en   1SG- PST- buy -FV'));

  const reparsed = parseGlossTiers(ser);
  assert.equal(reparsed.ok, true);
  if (!reparsed.ok) return;
  assert.deepEqual(reparsed.words, parsed.words);
  assert.deepEqual(reparsed.freeTiers, parsed.freeTiers);
});

test('parseGlossTiers & serializeGlossTiers: tx + mb + ge + ps and repeatable ft/lt/nt tags', () => {
  const raw = [
    '\\tx-seh  ndapalita bukhu izolo',
    '\\mb-seh  nda-pa-lit-a bukhu izolo',
    '\\ge-en   1SG-PST-buy-FV book yesterday',
    '\\ps-en   pro-tns-v-sfx n adv',
    "\\lt-en   'I-PST-buy-FV book yesterday'",
    "\\ft-en   'I bought a book yesterday.'",
    "\\ft-pt   'Comprei um livro ontem.'",
    "\\nt-en   'Checked with speaker'",
    "\\nt-pt   'Verificado com falante'",
  ].join('\n');

  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.hasMorphemes, true);
  assert.equal(parsed.hasPs, true);
  assert.equal(parsed.words.length, 3);
  assert.equal(parsed.words[0].morphs.length, 4);
  assert.equal(parsed.freeTiers.length, 5);
  assert.deepEqual(
    parsed.freeTiers.map((f) => `${f.marker}-${f.tag}`),
    ['lt-en', 'ft-en', 'ft-pt', 'nt-en', 'nt-pt'],
  );

  // Simulate editing a ps morpheme without trailing hyphen; serializer must preserve joinability
  parsed.words[0].morphs[0].ps = 'PRO';
  const ser = serializeGlossTiers(parsed);
  const reparsed = parseGlossTiers(ser);
  assert.equal(reparsed.ok, true);
  if (!reparsed.ok) return;
  assert.equal(reparsed.words[0].morphs.length, 4);
  assert.equal(reparsed.words[0].morphs[0].ps, 'PRO-');
  assert.deepEqual(reparsed.freeTiers, parsed.freeTiers);
});

test('parseGlossTiers & serializeGlossTiers: RTL Arabic gloss round-trips cleanly', () => {
  const raw = [
    '\\tx-ar   قَرَأْتُ كِتَابًا',
    '\\mb-ar   قرأ-ت كتاب-ا',
    '\\ge-en   read-PST.1SG book-ACC',
    "\\ft-en   'I read a book.'",
  ].join('\n');

  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.txTag, 'ar');
  assert.equal(parsed.words.length, 2);
  assert.equal(parsed.words[0].morphs.length, 2);

  const ser = serializeGlossTiers(parsed);
  const reparsed = parseGlossTiers(ser);
  assert.equal(reparsed.ok, true);
  if (!reparsed.ok) return;
  assert.deepEqual(reparsed.words, parsed.words);
  assert.deepEqual(reparsed.freeTiers, parsed.freeTiers);
});

test('parseGlossTiers: invalid glosses return structured errors', () => {
  const cases = [
    ['missing-tx', '\\mb-seh  a\n\\ge-en   b'],
    ['missing-tier', '\\tx-seh  a\n\\mb-seh  a'],
    ['missing-tier', '\\tx-seh  a\n\\ps-en   n'],
    ['misaligned', '\\tx-seh  a b\n\\mb-seh  a\n\\ge-en   x'],
    ['misaligned', '\\tx-seh  a\n\\mb-seh  a-b\n\\ge-en   x'],
    ['misaligned', '\\tx-seh  a\n\\mb-seh  a-b\n\\ge-en   x-y\n\\ps-en   n'],
    ['bad-line', 'not a tier line'],
    ['unknown-tier', '\\tx-seh  a\n\\zz-en   b'],
    ['duplicate-tier', '\\tx-seh  a\n\\tx-seh  b'],
    ['duplicate-tier', '\\tx-seh  a\n\\ft   one\n\\ft-en two'],
  ];

  for (const [expectedReason, raw] of cases) {
    const res = parseGlossTiers(raw, { vernacular: 'seh', analysis: 'en' });
    assert.equal(res.ok, false, `Expected failure (${expectedReason}) for:\n${raw}`);
    if (!res.ok) {
      assert.equal(res.reason, expectedReason);
    }
  }
});

test('gloss-model shares validTag, morphsOfToken, and wordsOfLine with markdown-it-fwmd/gloss', () => {
  assert.equal(isValidBcp47Tag, fwmdValidTag);
  assert.equal(morphsOfToken, fwmdMorphsOfToken);
  assert.equal(wordsOfLine, fwmdWordsOfLine);

  assert.deepEqual(morphsOfToken('---'), ['---']);
  assert.deepEqual(morphsOfToken('='), ['=']);
  assert.deepEqual(wordsOfLine('a =b c- d'), [['a', '=b'], ['c-', 'd']]);
});

test('parseGlossTiers preserves invalidTag flags, tierOrder, and separator-only morphemes', () => {
  const raw = [
    '\\ge-not_bcp  1SG- PST-',
    '\\mb-123      nda- pa-',
    '\\tx-seh      ndapa',
    '\\ft-bad_tag  Note',
  ].join('\n');

  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.deepEqual(parsed.tierOrder, ['ge', 'mb', 'tx']);
  assert.equal(parsed.txInvalidTag, undefined);
  assert.equal(parsed.mbInvalidTag, true);
  assert.equal(parsed.geInvalidTag, true);
  assert.equal(parsed.freeTiers[0].invalidTag, true);

  const sepOnly = parseGlossTiers('\\tx-seh foobar\n\\mb-seh --- =\n\\ge-en  --- =');
  assert.equal(sepOnly.ok, true);
  if (!sepOnly.ok) return;
  assert.deepEqual(sepOnly.words, [{ tx: 'foobar', morphs: [{ mb: '---', ge: '---' }, { mb: '=', ge: '=' }] }]);
});

const SN_A = '3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31';
const SN_B = '7c4d9a02-1b6e-4f38-8d5a-2e1f0c9b6a47';

test('\\sn tier aligns to the morphemes and serializes last (ADR 0004)', () => {
  const raw = [
    '\\tx-seh  ndapalita           bukhu',
    '\\mb-seh  nda- pa-  lit -a    bukhu',
    '\\ge-en   1SG- PST- buy -FV   book',
    '\\ps-en   PRO- TAM- V   -SFX  N',
    `\\sn      ${SN_A} * ${SN_B} * ${SN_A}`,
    "\\ft-en   'I bought a book.'",
  ].join('\n');
  const expected = [
    '\\tx-seh  ndapalita           bukhu',
    '\\mb-seh  nda- pa-  lit -a    bukhu',
    '\\ge-en   1SG- PST- buy -FV   book',
    '\\ps-en   PRO- TAM- V   -SFX  N',
    "\\ft-en   'I bought a book.'",
    `\\sn      ${SN_A} * ${SN_B} * ${SN_A}`,
  ].join('\n');
  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.hasSn, true);
  assert.deepEqual(parsed.words.flatMap((w) => w.morphs.map((m) => m.sn)), [SN_A, '*', SN_B, '*', SN_A]);
  assert.equal(serializeGlossTiers(parsed), expected);
});

test('\\sn survives editing a gloss, mb or ps cell and keeps its alignment', () => {
  const raw = [
    '\\tx-seh  ndapalita',
    '\\mb-seh  nda- pa- lit -a',
    '\\ge-en   1SG- PST- buy -FV',
    `\\sn      ${SN_A} * ${SN_B} *`,
  ].join('\n');
  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  parsed.words[0].morphs[2].ge = 'purchase';
  parsed.words[0].morphs[0].mb = 'ndi-';
  const ser = serializeGlossTiers(parsed);
  const again = parseGlossTiers(ser);
  assert.equal(again.ok, true);
  if (!again.ok) return;
  assert.deepEqual(again.words[0].morphs.map((m) => m.sn), [SN_A, '*', SN_B, '*']);
  assert.equal(again.words[0].morphs[2].ge, 'purchase');
  assert.match(ser, new RegExp(`\\\\sn {6}${SN_A} \\* ${SN_B} \\*$`, 'm'));
});

test('\\wt and \\wq parse, preserve tags/metadata, and serialize in ADR 0004 order', () => {
  const raw = [
    '\\wq  lex *',
    '\\wt-en  children  book',
    '\\tx-sw  Watoto  kitabu',
  ].join('\n');
  const parsed = parseGlossTiers(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.hasWt, true);
  assert.equal(parsed.hasWq, true);
  assert.equal(parsed.wtTag, 'en');
  assert.deepEqual(parsed.words.map((w) => [w.wt, w.wq]), [['children', 'lex'], ['book', '*']]);
  assert.deepEqual(
    serializeGlossTiers(parsed).split('\n').map((l) => l.match(/^\\([a-z]+)/)?.[1]),
    ['tx', 'wt', 'wq'],
  );
});

test('\\sn misalignment, bad GUID and a language suffix are rejected', () => {
  const base = ['\\tx-seh  ab', '\\mb-seh  a-b', '\\ge-en   x-y'];
  const bad = (sn) => parseGlossTiers([...base, sn].join('\n'));
  assert.equal(bad(`\\sn      ${SN_A}`).reason, 'misaligned');
  assert.equal(bad(`\\sn      ${SN_A} not-a-guid`).reason, 'bad-guid');
  assert.equal(bad(`\\sn-en   ${SN_A} *`).reason, 'bad-line');
  assert.equal(parseGlossTiers(['\\tx-seh  ab', `\\sn      ${SN_A}`].join('\n')).reason, 'missing-tier');
});

function snModel() {
  const parsed = parseGlossTiers(
    [
      '\\tx-seh  ndapalita',
      '\\mb-seh  nda- pa- lit -a',
      '\\ge-en   1SG- PST- buy -FV',
      '\\ps-en   PRO- TAM- V   -SFX',
      `\\sn      ${SN_A} ${SN_B} ${SN_A} ${SN_B}`,
      "\\ft-en   'I bought.'",
    ].join('\n'),
  );
  assert.equal(parsed.ok, true);
  return parsed;
}
const sns = (m) => m.words[0].morphs.map((x) => x.sn);

test('editing mb, ge or ps sets that morpheme sn to *; ft leaves sn alone (ADR 0004)', () => {
  let m = snModel();
  editMorphCell(m, 0, 2, 'ge', 'purchase');
  assert.deepEqual(sns(m), [SN_A, SN_B, '*', SN_B]);
  m = snModel();
  editMorphCell(m, 0, 0, 'mb', 'ndi-');
  assert.deepEqual(sns(m), ['*', SN_B, SN_A, SN_B]);
  m = snModel();
  editMorphCell(m, 0, 1, 'ps', 'TNS-');
  assert.deepEqual(sns(m), [SN_A, '*', SN_A, SN_B]);
  m = snModel();
  m.freeTiers[0].text = 'changed';
  assert.deepEqual(sns(m), [SN_A, SN_B, SN_A, SN_B]);
  assert.equal(parseGlossTiers(serializeGlossTiers(m)).ok, true);
});

test('an edit that leaves the cell value unchanged keeps sn', () => {
  const m = snModel();
  editMorphCell(m, 0, 1, 'ge', 'PST-');
  editMorphCell(m, 0, 0, 'mb', 'nda-');
  assert.deepEqual(sns(m), [SN_A, SN_B, SN_A, SN_B]);
});

// --- picked sense (#12, R-L2-12) ---
const G1 = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
const G2 = 'AAAAAAAA-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const pickRaw = [
  '\\tx-seh  ndapalita bukhu',
  '\\mb-seh  nda-pa-lit-a bukhu',
  '\\ge-en   1SG-PST-buy-FV book',
  "\\ft-en   'I bought a book.'",
].join('\n');
const diags = (raw) => check('```{.gloss}\n' + raw + '\n```\n').filter((d) => d.severity !== 'info');
const snLine = (raw) => raw.split('\n').find((l) => l.startsWith('\\sn'));

test('pick with guid creates an aligned \\sn tier, * elsewhere, and check() is clean', () => {
  const m = parseGlossTiers(pickRaw);
  assert.equal(m.ok, true);
  editMorphCell(m, 1, 0, 'ge', 'volume');
  setMorphSense(m, 1, 0, G1);
  const out = serializeGlossTiers(m);
  assert.deepEqual(snLine(out).split(/\s+/).slice(1), ['*', '*', '*', '*', G1]);
  assert.deepEqual(diags(out), []);
  const re = parseGlossTiers(out);
  assert.equal(re.ok, true);
  assert.deepEqual(re.words, m.words);
});

test('pick with guid replaces only that token of an existing \\sn', () => {
  const raw = pickRaw.replace('\\ft', `\\sn ${G2} * * * ${G2}\n\\ft`);
  const m = parseGlossTiers(raw);
  editMorphCell(m, 0, 2, 'ge', 'buy2');
  setMorphSense(m, 0, 2, G1);
  const out = serializeGlossTiers(m);
  assert.deepEqual(snLine(out).split(/\s+/).slice(1), [G2, '*', G1, '*', G2]);
  assert.deepEqual(diags(out), []);
});

test('pick without guid or with a malformed guid writes *', () => {
  for (const bad of [undefined, '', 'not-a-guid', `{${G1}}`, G1 + '0']) {
    const m = parseGlossTiers(pickRaw);
    setMorphSense(m, 0, 1, bad);
    assert.equal(serializeGlossTiers(m).includes('\\sn'), false, `no tier for ${bad}`);
    const raw = pickRaw.replace('\\ft', `\\sn ${G2} ${G2} ${G2} ${G2} ${G2}\n\\ft`);
    const m2 = parseGlossTiers(raw);
    setMorphSense(m2, 0, 1, bad);
    const out = serializeGlossTiers(m2);
    assert.deepEqual(snLine(out).split(/\s+/).slice(1), [G2, '*', G2, G2, G2]);
    assert.deepEqual(diags(out), []);
  }
});

test('a later hand edit resets the picked sense to *', () => {
  const m = parseGlossTiers(pickRaw);
  setMorphSense(m, 0, 0, G1);
  editMorphCell(m, 0, 0, 'ge', 'other');
  assert.equal(snLine(serializeGlossTiers(m)).split(/\s+/)[1], '*');
});

test('a new \\sn tier is appended last, after the free tiers (ft) (ADR 0004)', () => {
  const raw = pickRaw.replace('\\ft', '\\ps-en   PRON-TNS-V-FV N\n\\ft');
  const m = parseGlossTiers(raw);
  assert.equal(m.ok, true);
  setMorphSense(m, 0, 0, G1);
  const lines = serializeGlossTiers(m).split('\n');
  const marker = (l) => l.match(/^\\([a-z]+)/)[1];
  assert.deepEqual(lines.map(marker), ['tx', 'mb', 'ge', 'ps', 'ft', 'sn']);
  assert.deepEqual(diags(lines.join('\n')), []);
});

test('parseGlossTiers & serializeGlossTiers support all seven new full-interlinear rows', () => {
  const full = [
    '\\tx  Watoto        wanasoma',
    '\\mb  wa-    toto   wa-    na-    som   -a',
    '\\lc  wa-    toto   wa-    na-    soma  -a',
    '\\ge  2-     child  2SBJ-  PRS-   read- FV',
    '\\ps  n:Any- n      v:Any- v:Any- v-    v:Any',
    '\\wg  children      they.are.reading',
    '\\wc  n             v',
    '\\ap  approved      unapproved',
    "\\ft  'The children are reading.'",
    `\\wa  ${G1} ${G2}`,
    `\\am  ${G1} ${G2} ${G1} ${G2} ${G1} ${G2}`,
    `\\ms  ${G2} ${G1} ${G2} ${G1} ${G2} ${G1}`,
    `\\sn  ${G1} * ${G2} * ${G1} *`,
  ].join('\n');
  const parsed = parseGlossTiers(full, { vernacular: 'sw', analysis: 'en' });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.hasLc, true);
  assert.equal(parsed.hasWg, true);
  assert.equal(parsed.hasWc, true);
  assert.equal(parsed.hasAp, true);
  assert.equal(parsed.hasWa, true);
  assert.equal(parsed.hasAm, true);
  assert.equal(parsed.hasMs, true);
  assert.equal(parsed.hasSn, true);
  assert.equal(parsed.words[0].wg, 'children');
  assert.equal(parsed.words[1].ap, 'unapproved');
  assert.equal(parsed.words[0].wa, G1);
  assert.equal(parsed.words[1].morphs[2].lc, 'soma');
  assert.equal(serializeGlossTiers(parsed), full);
});
