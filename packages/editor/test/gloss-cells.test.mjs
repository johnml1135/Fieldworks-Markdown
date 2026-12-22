import assert from 'node:assert/strict';
import test from 'node:test';

import {
  editMorphCell,
  glossCellText,
  glossMorphPieces,
  parseGlossTiers,
  setMorphSense,
  splitMorphCell,
  writeGlossTiers,
} from '@fwmd/editor';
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

/** How many morphemes a person's `mb` text adds: one for each run of marks between two pieces. */
const typedMarks = (value) =>
  value
    .replace(/\uFEFF|(?![\s\u0085])\p{Cc}/gu, '')
    .replace(/^[-=\s\u0085]+|[-=\s\u0085]+$/gu, '')
    .match(/[-=][-=\s\u0085]*/gu)?.length ?? 0;

const bare = (value) => value.replace(/-$/, '');

test('random picks and typing read back in every cell', () => {
  for (let seed = 0; seed < SEEDS; seed++) {
    const next = random(seed);
    let raw = example(next);
    for (let step = 0; step < 4; step++) {
      const model = parseGlossTiers(raw);
      const before = structuredClone(model.words);
      const w = next(model.words.length);
      const m = next(model.words[w].morphs.length);
      const typed = next(2) === 0; // the mb text is typed, so its marks divide
      const touched = ['mb', 'ge', 'ps'].filter(() => next(2));
      if (typed && !touched.includes('mb')) touched.unshift('mb');
      const values = {};
      let added = 0;
      for (const field of touched) {
        values[field] = nasty(next);
        if (typed && field === 'mb') {
          added = typedMarks(values.mb);
          splitMorphCell(model, w, m, values.mb);
        } else editMorphCell(model, w, m, field, values[field]);
      }
      // A pick's sense, after its cells; a divided morpheme keeps `*`.
      if (!added && next(2)) setMorphSense(model, w, m, GUID);
      const tx = next(3) === 0 ? nasty(next) : undefined;
      if (tx !== undefined) model.words[w].tx = glossCellText('tx', tx);
      const note = `seed ${seed}: ${JSON.stringify({ raw, w, m, typed, values, tx })}`;

      const out = writeGlossTiers(model);
      assert.ok(out.ok, `${note} ${out.message}`);
      raw = out.raw;
      assert.deepEqual(check(`---\nfwmd: 1\n---\n\n\`\`\`{.gloss}\n${raw}\n\`\`\`\n`).filter((d) => d.severity === 'error'), [], note);
      const back = parseGlossTiers(raw).words;
      assert.deepEqual(back.map((x) => x.morphs.length), before.map((x, i) => x.morphs.length + (i === w ? added : 0)), note);
      back.forEach((word, i) => {
        assert.equal(word.tx, i === w && tx !== undefined ? glossCellText('tx', tx) : before[i].tx, note);
        word.morphs.forEach((morph, j) => {
          assert.equal(morph.sn, model.words[i].morphs[j].sn, note);
          const piece = i === w && j >= m && j <= m + added ? j - m : -1;
          const old = before[i].morphs[i === w && j > m ? j - added : j];
          if (piece >= 0 && added) assert.equal(morph.sn, '*', note);
          for (const field of ['mb', 'ge', 'ps']) {
            const got = `${note} ${j} ${field}=${JSON.stringify(morph[field])}`;
            if (piece > 0 && field !== 'mb') assert.equal(bare(morph[field]), '?', got);
            else if (piece >= 0 && (piece === 0 || field === 'mb') && touched.includes(field)) {
              const value = typed && field === 'mb' ? glossMorphPieces(values.mb)[piece] : values[field];
              const edges = {
                wordBefore: i > 0 && j === 0,
                wordAfter: i < back.length - 1 && j === word.morphs.length - 1,
              };
              assert.ok(same(morph[field], glossCellText(field, value, edges)), got);
            } else {
              // An untouched cell keeps its text; only a joining hyphen beside an edited one may come or go.
              assert.equal(bare(morph[field]), bare(old[field]), got);
            }
          }
        });
      });
    }
  }
});

test('a typed mb divides at each mark, and a picked one does not', () => {
  for (const [value, expected] of [
    ['ny-umba', ['ny-', 'umba']],
    ['ny=umba', ['ny=', 'umba']],
    ['a-b=c-d', ['a-', 'b=', 'c-', 'd']],
    ['a - b', ['a-', 'b']],
    ['a--b', ['a-', 'b']],
    ['-a-b-', ['-a-', 'b-']],
    ['-a', ['-a']],
    ['mu on', ['mu on']],
    ['---', ['---']],
  ]) {
    assert.deepEqual(glossMorphPieces(value), expected, value);
  }
  const model = parseGlossTiers(PAIR);
  editMorphCell(model, 0, 0, 'mb', 'ny-umba');
  assert.equal(model.words[0].morphs.length, 1);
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

const EXAMPLE = [
  '---', 'fwmd: 1', 'vernacular: seh', 'analysis: en', '---', '', '```{.gloss}',
  '\\tx-seh  nyumba  yangu',
  '\\mb-seh  nyumba  yangu',
  '\\ge-en   house   my',
  '\\ps-en   n       poss',
  `\\sn      ${GUID} ${GUID}`,
  "\\ft-en   'my house'",
  '```',
].join('\n');

/** jsdom does not focus a contenteditable span, as a browser does. */
function focusableCells(h) {
  const proto = h.window.HTMLElement.prototype;
  const focus = proto.focus;
  proto.focus = function (...args) {
    if (this.hasAttribute('data-fwmd-cell')) this.tabIndex = -1;
    return focus.apply(this, args);
  };
  const destroy = h.destroy.bind(h);
  h.destroy = () => {
    proto.focus = focus;
    destroy();
  };
}

function divide() {
  const h = mountTestEditor(EXAMPLE);
  focusableCells(h);
  const block = h.pmEl().querySelector('.fwmd-gloss');
  const cell = (tier, word = 0, morph = 0) =>
    block.querySelector(`[data-fwmd-cell="${tier}"][data-word="${word}"][data-morph="${tier === 'tx' ? -1 : morph}"]`);
  const read = () => parseGlossTiers(h.editor.getText().split('```{.gloss}\n')[1].split('\n```')[0]);
  const type = (el, text) => {
    el.focus();
    for (let i = 1; i <= text.length; i++) {
      el.textContent = text.slice(0, i);
      el.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      h.assertValidMarkdown(`typing ${text.slice(0, i)}`);
      assert.equal(read().ok, true);
      assert.equal(read().words[1].morphs[0].ge, 'my');
      assert.equal(read().words[1].morphs[0].sn, GUID);
    }
  };
  const key = (el, k, shiftKey = false) =>
    el.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true }));
  const columns = () => block.querySelectorAll('[data-fwmd-cell="mb"][data-word="0"]').length;
  const morphs = () => read().words[0].morphs;
  return { h, block, cell, read, type, key, columns, morphs };
}

const DIVIDED = [
  { mb: 'ny-', ge: 'house-', ps: 'n-', sn: '*' },
  { mb: 'umba', ge: '?', ps: '?', sn: '*' },
];

test('a hyphen typed in a morpheme cell divides it, valid at every key; Tab builds the columns and moves on', () => {
  const { h, cell, type, key, columns, morphs } = divide();
  try {
    type(cell('mb'), 'ny-umba');
    assert.deepEqual(morphs(), DIVIDED);
    assert.equal(columns(), 1, 'the grid waits until the cell is left');
    key(cell('mb'), 'Tab');
    assert.equal(columns(), 2);
    assert.equal(cell('mb').textContent, 'ny-');
    assert.equal(cell('mb', 0, 1).textContent, 'umba');
    assert.equal(h.document.activeElement, cell('ge'));
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('leaving a divided cell by a click keeps the focus on the cell clicked, also in the same word', async () => {
  const { h, cell, type, columns } = divide();
  try {
    type(cell('mb'), 'ny-um=ba');
    cell('ge', 1).focus();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(columns(), 3);
    assert.equal(h.document.activeElement, cell('ge', 1));
  } finally {
    h.destroy();
  }
});

test('undo gives the undivided word back exactly, and so does taking the hyphen out again', () => {
  const { h, cell, type, columns, morphs } = divide();
  try {
    const start = h.editor.getText();
    type(cell('mb'), 'ny-umba');
    cell('mb').textContent = 'nyumba';
    cell('mb').dispatchEvent(new h.window.Event('input', { bubbles: true }));
    assert.equal(h.editor.getText(), start);
    type(cell('mb'), 'ny-umba');
    h.pmEl().dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    cell('mb').dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    assert.equal(h.editor.getText(), start);
    assert.equal(columns(), 1);
    assert.equal(morphs().length, 1);
  } finally {
    h.destroy();
  }
});

test('a pasted hyphen divides too', () => {
  const { h, cell, columns, morphs, key } = divide();
  try {
    const mb = cell('mb');
    mb.focus();
    mb.textContent = '';
    const e = new h.window.Event('paste', { bubbles: true, cancelable: true });
    e.clipboardData = { getData: () => 'ny-umba' };
    mb.dispatchEvent(e);
    assert.deepEqual(morphs(), DIVIDED);
    key(cell('mb'), 'Enter');
    assert.equal(columns(), 2);
    assert.equal(h.document.activeElement, cell('ge'));
  } finally {
    h.destroy();
  }
});

test('a pick in a later column, before the grid has caught up, lands on that morpheme', async () => {
  const h = mountTestEditor(['```{.gloss}', '\\tx  ab', '\\mb  a- b', '\\ge  x- y', '```'].join('\n'), {
    openPicker: async () => ({ gloss: 'picked' }),
  });
  focusableCells(h);
  try {
    const block = h.pmEl().querySelector('.fwmd-gloss');
    const mb = block.querySelector('[data-fwmd-cell="mb"][data-morph="0"]');
    mb.focus();
    mb.textContent = 'a-c';
    mb.dispatchEvent(new h.window.Event('input', { bubbles: true }));
    h.clickButton(block.querySelectorAll('.fwmd-flex-ge .fwmd-flex-picker-btn')[1]);
    await flush();
    const read = parseGlossTiers(h.editor.getText().split('```{.gloss}\n')[1].split('\n```')[0]);
    assert.deepEqual(read.words[0].morphs.map((m) => m.ge), ['x-', '?-', 'picked']);
    assert.equal(block.querySelectorAll('[data-fwmd-cell="mb"]').length, 3);
  } finally {
    h.destroy();
  }
});

/** Puts the caret at `offset` and types at it, as a browser would after the cell's `keydown`. */
function keyboard(h, el, offset) {
  const sel = h.document.getSelection();
  const place = (node, at) => {
    const range = h.document.createRange();
    range.setStart(node, at);
    sel.removeAllRanges();
    sel.addRange(range);
  };
  el.focus();
  place(el.firstChild ?? el, offset ?? el.textContent.length);
  return (text) => {
    for (const ch of text) {
      el.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: ch, bubbles: true }));
      const at = sel.anchorNode === el ? (sel.anchorOffset ? el.textContent.length : 0) : sel.anchorOffset;
      const next = el.textContent.slice(0, at) + ch + el.textContent.slice(at);
      el.textContent = next;
      place(el.firstChild, at + 1);
      el.dispatchEvent(new h.window.Event('input', { bubbles: true }));
    }
  };
}

test('typing after a joiner the cell shows goes into the morpheme, unless a mark is typed', () => {
  for (const [tier, typed, shown, written] of [
    ['mb', 'f', 'nyumbaf-', 'nyumbaf-'],
    ['ge', 'q', 'houseq-', 'houseq-'],
    ['mb', ' q', 'nyumba q-', 'nyumba.q-'],
    ['mb', '-cd', 'nyumba--cd', 'nyumba-'],
  ]) {
    const { h, cell, morphs } = divide();
    try {
      // Divide first, so that the cells end with a joiner.
      const first = cell('mb');
      keyboard(h, first)('-umba');
      first.blur();
      h.clickButton(h.pmEl().querySelector('.fwmd-gloss-raw-toggle'));
      h.clickButton(h.pmEl().querySelector('.fwmd-gloss-raw-toggle'));
      const block = h.pmEl().querySelector('.fwmd-gloss');
      const el = block.querySelector(`[data-fwmd-cell="${tier}"][data-word="0"][data-morph="0"]`);
      keyboard(h, el)(typed);
      assert.equal(el.textContent, shown, typed);
      assert.equal(morphs()[0][tier], written, typed);
      if (typed === '-cd') assert.equal(morphs()[1].mb, 'cd-');
      else assert.equal(morphs().length, 2, typed);
    } finally {
      h.destroy();
    }
  }
});

test('a cell left empty gets back what it held when the person entered it', () => {
  for (const tier of ['tx', 'mb', 'ge', 'ps']) {
    const { h, cell, read } = divide();
    try {
      const before = h.editor.getText();
      const el = cell(tier);
      el.focus();
      for (let n = el.textContent.length - 1; n >= 0; n--) {
        el.textContent = el.textContent.slice(0, n);
        el.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      }
      el.blur();
      assert.equal(el.textContent, tier === 'tx' ? read().words[0].tx : read().words[0].morphs[0][tier], tier);
      assert.equal(h.editor.getText(), before, tier);
    } finally {
      h.destroy();
    }
  }
});

test('a blur while the cell stays the active element rewrites nothing', () => {
  const { h, cell, type, morphs, columns } = divide();
  try {
    const mb = cell('mb');
    type(mb, 'ny-umba');
    mb.dispatchEvent(new h.window.FocusEvent('blur'));
    assert.equal(mb.textContent, 'ny-umba');
    type(mb, 'ny-umbaz');
    assert.deepEqual(morphs().map((m) => m.mb), ['ny-', 'umbaz']);
    assert.equal(columns(), 1);
  } finally {
    h.destroy();
  }
});

test('a redraw from outside leaves the caret after the same letter of a divided cell', async () => {
  for (const [typed, caret, column, at] of [
    ['ny-umba', 7, 1, 4],
    ['ny-umba', 3, 1, 0],
    ['ny-umba', 2, 0, 2],
    ['ny - umba', 7, 1, 2],
  ]) {
    const { h, cell } = divide();
    try {
      const mb = cell('mb');
      mb.focus();
      mb.textContent = typed;
      mb.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      const range = h.document.createRange();
      range.setStart(mb.firstChild, caret);
      h.document.getSelection().removeAllRanges();
      h.document.getSelection().addRange(range);
      h.editor.setText(h.editor.getText().replace('my', 'our'));
      const active = h.document.activeElement;
      assert.equal(active.getAttribute('data-morph'), String(column), typed);
      assert.equal(h.document.getSelection().anchorOffset, at, `${typed} at ${caret}`);
    } finally {
      h.destroy();
    }
  }
});

test('a pick on another word leaves the caret after the same letter of a divided cell', async () => {
  const h = mountTestEditor(EXAMPLE, { openPicker: async () => ({ gloss: 'mine' }) });
  focusableCells(h);
  try {
    const block = h.pmEl().querySelector('.fwmd-gloss');
    const mb = block.querySelector('[data-fwmd-cell="mb"][data-word="0"]');
    mb.focus();
    mb.textContent = 'ny-umba';
    mb.dispatchEvent(new h.window.Event('input', { bubbles: true }));
    const range = h.document.createRange();
    range.setStart(mb.firstChild, 7);
    h.document.getSelection().removeAllRanges();
    h.document.getSelection().addRange(range);
    h.clickButton(block.querySelector('.fwmd-flex-ge [data-word="1"]').parentElement.querySelector('.fwmd-flex-picker-btn'));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    assert.equal(h.document.activeElement.textContent, 'umba');
    assert.equal(h.document.getSelection().anchorOffset, 4);
  } finally {
    h.destroy();
  }
});

// #64: the grid waits to be rebuilt until the divided cell is left; a jump after that must count the new columns.
test('after a typed hyphen and leaving the cell, a jump selects the cell of the word jumped to', async () => {
  const { h, cell, type } = divide();
  try {
    type(cell('mb'), 'ny-umba');
    cell('mb').blur();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const text = h.editor.getText();
    const line = text.indexOf('\\mb');
    const from = text.indexOf('umba', line);
    h.editor.revealRange(from, from + 4);
    // not assert.equal, which takes a minute to print two elements
    assert.ok(h.document.activeElement === cell('mb', 0, 1), h.document.activeElement.textContent);
    const next = text.indexOf('yangu', from);
    h.editor.revealRange(next, next + 'yangu'.length);
    assert.ok(h.document.activeElement === cell('mb', 1, 0), h.document.activeElement.textContent);
  } finally {
    h.destroy();
  }
});
