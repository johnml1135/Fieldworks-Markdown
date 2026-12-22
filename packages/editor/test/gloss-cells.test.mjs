import assert from 'node:assert/strict';
import test from 'node:test';

import { editMorphCell, glossCellText, parseGlossTiers, setMorphSense, writeGlossTiers } from '@fwmd/editor';
import { check } from 'markdown-it-fwmd';
import { mountTestEditor } from './_dom-harness.mjs';

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);
const GUID = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';

// [what is picked or typed, the written gloss]
const TABLE = [
  ['some people', 'some.people'],
  ['mother-in-law', 'mother.in.law'],
  ['a=b', 'a.b'],
  ['a - b', 'a.b'],
  ['prob. yes', 'prob.yes'],
  ['run, flee', 'run,flee'],
  ['he/ she', 'he/she'],
  ['(of) a; the: one', '(of).a;the:one'],
  ['  to   go  ', 'to.go'],
  ['two\nlines\r\nhere', 'two.lines.here'],
  ['a\tb\u00a0c\u3000d\u2028e\u0085f', 'a.b.c.d.e.f'],
  ['a\u0000b\uFEFFc', 'abc'],
  ['\\back slash', '\\back.slash'],
  ['``` code ```', '```.code.```'],
  ['...', '...'],
  ['?', '?'],
  ['-', '?'],
  [' = - ', '?'],
  ['', '?'],
  [' \t ', '?'],
  ['உலக மக்கள்', 'உலக.மக்கள்'],
  ['cafe\u0301 noir', 'cafe\u0301.noir'],
  ['a\u200db', 'a\u200db'],
];

const PAIR = ['\\tx-seh  ab cd', '\\mb-seh  a b', '\\ge-en   x y', `\\sn      * *`, "\\ft-en   'x'"].join('\n');

function written(value, field = 'ge') {
  const model = parseGlossTiers(PAIR);
  editMorphCell(model, 0, 0, field, value);
  const out = writeGlossTiers(model);
  assert.equal(out.ok, true, JSON.stringify(value));
  return out.raw;
}

test('a picked or typed gloss is written as one morpheme with its words apart (R-L2-13)', () => {
  for (const [value, expected] of TABLE) {
    for (const field of ['mb', 'ge']) {
      const back = parseGlossTiers(written(value, field));
      assert.deepEqual(back.words.map((w) => w.morphs.length), [1, 1], JSON.stringify(value));
      assert.equal(back.words[0].morphs[0][field], expected, JSON.stringify(value));
      assert.equal(back.words[1].morphs[0][field], field === 'mb' ? 'b' : 'y');
    }
  }
});

test('the word tier keeps hyphens and = and joins only white space', () => {
  for (const [value, expected] of [
    ['in front', 'in.front'],
    ['mother-in-law', 'mother-in-law'],
    ['a = b', 'a=b'],
    ['-a', '-a'],
    ['', '?'],
  ]) {
    assert.equal(glossCellText('tx', value), expected);
  }
});

test('an edge mark stays, except where it would join the next word', () => {
  const cases = [
    // [word, morpheme, value, written]; two words of two morphemes each
    [0, 0, '-a', '-a'],
    [0, 0, 'a-', 'a-'],
    [0, 1, '-FV', '-FV'],
    [0, 1, '-FV-', '-FV'],
    [1, 0, '=1SG-', '1SG-'],
    [1, 1, 'PL=', 'PL='],
    [1, 0, '-', '?'],
  ];
  for (const [w, m, value, expected] of cases) {
    const model = parseGlossTiers(['\\tx-seh  ab cd', '\\mb-seh  a-b c-d', '\\ge-en   e-f g-h'].join('\n'));
    editMorphCell(model, w, m, 'ge', value);
    const out = writeGlossTiers(model);
    assert.equal(out.ok, true, value);
    const read = parseGlossTiers(out.raw).words;
    assert.deepEqual(read.map((x) => x.morphs.length), [2, 2], value);
    const got = read[w].morphs[m].ge;
    // Leipzig rule 2 adds the joining hyphen between the morphemes of a word.
    assert.ok(got === expected || (m === 0 && got === `${expected}-`), `${value} → ${got}`);
  }
});

test('an edit that would not read back is refused', () => {
  const model = parseGlossTiers(PAIR);
  model.words[0].morphs[0].ge = 'x';
  model.words[0].morphs[0].sn = 'not a guid';
  assert.equal(writeGlossTiers(model).ok, false);
});

const PIECES = [
  'a', 'go', 'PST', '1SG', 'உலகம்', 'e\u0301', ' ', '  ', '-', '=', '.', ',', ';', ':', '/', '\n', '\r\n', '\t',
  '\u00a0', '\u2009', '\u2028', '\u0085', '\u0000', '\u001c', '\uFEFF', '\u200b', '\u200d', '\\', '`', '```',
  '*', '?', '(', ')', '{.x}', ':::', '<b>', '&amp;', '\\ge-en ',
];

function random(seed) {
  let s = seed + 1;
  return (n) => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
}

const nasty = (next) => Array.from({ length: next(6) }, () => PIECES[next(PIECES.length)]).join('');

/** A valid example of 1 to 3 words of 1 to 3 morphemes, with every single tier. */
function example(next) {
  const counts = Array.from({ length: 1 + next(3) }, () => 1 + next(3));
  const line = (stem) => counts.map((n, i) => Array.from({ length: n }, (_, j) => `${stem}${i}${j}`).join('-'));
  return [
    `\\tx-seh  ${counts.map((_, i) => `w${i}`).join(' ')}`,
    `\\mb-seh  ${line('m').join(' ')}`,
    `\\ge-en   ${line('g').join(' ')}`,
    `\\ps-en   ${line('p').join(' ')}`,
    `\\sn      ${counts.flatMap((n) => Array(n).fill(GUID)).join(' ')}`,
    "\\ft-en   'free'",
  ].join('\n');
}

const same = (read, value) => read === value || read === `${value}-`;

test('random picks and typing read back in every cell', () => {
  for (let seed = 0; seed < SEEDS; seed++) {
    const next = random(seed);
    let raw = example(next);
    for (let step = 0; step < 4; step++) {
      const model = parseGlossTiers(raw);
      const before = structuredClone(model.words);
      const w = next(model.words.length);
      const m = next(model.words[w].morphs.length);
      const touched = ['mb', 'ge', 'ps'].filter(() => next(2));
      const values = {};
      for (const field of touched) {
        values[field] = nasty(next);
        editMorphCell(model, w, m, field, values[field]);
      }
      if (next(2)) setMorphSense(model, w, m, GUID);
      const tx = next(3) === 0 ? nasty(next) : undefined;
      if (tx !== undefined) model.words[w].tx = glossCellText('tx', tx);
      const note = `seed ${seed}: ${JSON.stringify({ raw, w, m, values, tx })}`;

      const out = writeGlossTiers(model);
      assert.ok(out.ok, `${note} ${out.message}`);
      raw = out.raw;
      assert.deepEqual(check(`---\nfwmd: 1\n---\n\n\`\`\`{.gloss}\n${raw}\n\`\`\`\n`).filter((d) => d.severity === 'error'), [], note);
      const back = parseGlossTiers(raw).words;
      assert.deepEqual(back.map((x) => x.morphs.length), before.map((x) => x.morphs.length), note);
      back.forEach((word, i) => {
        assert.equal(word.tx, i === w && tx !== undefined ? glossCellText('tx', tx) : before[i].tx, note);
        word.morphs.forEach((morph, j) => {
          assert.equal(morph.sn, model.words[i].morphs[j].sn, note);
          for (const field of ['mb', 'ge', 'ps']) {
            if (i === w && j === m && touched.includes(field)) {
              const edges = {
                wordBefore: i > 0 && j === 0,
                wordAfter: i < back.length - 1 && j === word.morphs.length - 1,
              };
              assert.ok(same(morph[field], glossCellText(field, values[field], edges)), `${note} ${field}=${JSON.stringify(morph[field])}`);
            } else {
              // An untouched cell keeps its text; only a joining hyphen beside an edited one may come or go.
              assert.equal(morph[field].replace(/-$/, ''), before[i].morphs[j][field].replace(/-$/, ''), note);
            }
          }
        });
      });
    }
  }
});

const DOC = ['---', 'fwmd: 1', 'vernacular: seh', 'analysis: en', '---', '', '```{.gloss}', PAIR, '```'].join('\n');
const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function open(pick) {
  const h = mountTestEditor(DOC, { openPicker: async () => pick() });
  const block = h.pmEl().querySelector('.fwmd-gloss');
  const cell = (tier) => block.querySelector(`.fwmd-flex-${tier} .fwmd-flex-cell-input`);
  const read = () => parseGlossTiers(h.editor.getText().split('```{.gloss}\n')[1].split('\n```')[0]);
  return { h, block, cell, read };
}

test('in the grid, a picked gloss with spaces and hyphens keeps the grid and the sense', async () => {
  const { h, block, cell, read } = open(() => ({ text: 'in front', gloss: 'mother-in-law', guid: GUID }));
  try {
    h.clickButton(block.querySelector('.fwmd-flex-ge .fwmd-flex-picker-btn'));
    await flush();
    assert.equal(cell('mb').textContent, 'in.front');
    assert.equal(cell('ge').textContent, 'mother.in.law');
    assert.equal(read().words[0].morphs[0].sn, GUID);
    assert.equal(block.querySelector('.fwmd-gloss-raw'), null);
    h.assertValidMarkdown('picked gloss');
  } finally {
    h.destroy();
  }
});

test('typing a gloss key by key writes the joined form and shows it on leaving the cell', () => {
  const { h, cell, read } = open(() => null);
  try {
    const ge = cell('ge');
    ge.focus();
    const typed = 'mother-in law ';
    for (let i = 1; i <= typed.length; i++) {
      ge.textContent = typed.slice(0, i).replace(/ /g, '\u00a0');
      ge.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      assert.equal(read().words.length, 2);
    }
    assert.equal(read().words[0].morphs[0].ge, 'mother.in.law');
    ge.dispatchEvent(new h.window.Event('blur', { bubbles: true }));
    assert.equal(ge.textContent, 'mother.in.law');
  } finally {
    h.destroy();
  }
});

test('pasting into a cell is written the same way, and a note stays one line', () => {
  const { h, block, cell, read } = open(() => null);
  const paste = (el, text) => {
    const e = new h.window.Event('paste', { bubbles: true, cancelable: true });
    e.clipboardData = { getData: () => text };
    el.focus();
    el.textContent = '';
    el.dispatchEvent(e);
  };
  try {
    paste(cell('ge'), 'mother-in-law\r\nof mine\t');
    assert.equal(read().words[0].morphs[0].ge, 'mother.in.law.of.mine');
    paste(block.querySelector('.fwmd-flex-free-val'), 'one\u2028two\r\nthree\u0000');
    assert.equal(read().freeTiers[0].text, 'one two three');
    assert.equal(read().words.length, 2);
  } finally {
    h.destroy();
  }
});
