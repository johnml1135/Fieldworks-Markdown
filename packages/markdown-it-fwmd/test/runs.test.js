// markdown-it-fwmd/runs: the expected runs of every fixture, positions that name the character in the file, the
// same text and languages as the renderer, and the same runs whether read whole or piece by piece.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const MarkdownIt = require('markdown-it');
const fwmd = require('../dist/cjs/index.js').default;
const { check } = require('../dist/cjs/index.js');
const runs = require('../dist/cjs/runs.js');
const { readContext, readBlock, readBlockSteps, advanceDivs, normalizeLabel, isGlossFenceLine } = runs;

const fixtures = path.join(__dirname, '../../../fixtures');
const ids = fs.readdirSync(fixtures).filter((n) => fs.statSync(path.join(fixtures, n)).isDirectory());
const read = (id, file) => fs.readFileSync(path.join(fixtures, id, file), 'utf8');

const whole = (src, fwmdOn = true, extra = {}) =>
  readBlock(src, { context: readContext(src, { fwmd: fwmdOn }), offset: 0, ...extra });
const texts = (result) => result.runs.map((r) => r.text);

// Every map covers its text, a literal stretch is the source itself, and positions only go forward.
function sound(src, result, label) {
  let end = 0;
  for (const run of result.runs) {
    let at = 0;
    for (const [index, from, length, size] of run.map) {
      const text = run.text.slice(index, index + length);
      const source = src.slice(from, from + size);
      const where = `${label}: ${JSON.stringify(text)} at ${from} is ${JSON.stringify(source)}`;
      assert.strictEqual(index, at, where);
      at += length;
      assert.ok(from >= 0, `${label}: unplaced ${JSON.stringify(text)} in ${JSON.stringify(run.text)}`);
      assert.ok(from >= end, `${where}: out of order`);
      end = from + size;
      if (length === size) assert.strictEqual(source.replace(/\0/g, '\uFFFD').replace(/\r/g, '\n'), text.replace(/\r/g, '\n'), where);
      else if (text === '\n') assert.strictEqual(source, '\r\n', where);
      else assert.match(source, /^(&#?\w+;|\\.)$/s, where);
    }
    assert.strictEqual(at, run.text.length, `${label}: map does not cover ${JSON.stringify(run.text)}`);
    assert.strictEqual(run.from, run.map[0][1], label);
    assert.strictEqual(run.to, end, label);
  }
}

const variants = (src) => {
  const lf = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const out = { lf, crlf: lf.replace(/\n/g, '\r\n'), bom: '\uFEFF' + lf };
  if (!lf.startsWith('---')) out.cr = lf.replace(/\n/g, '\r'); // the plugin reads no front matter with CR endings
  return out;
};

for (const id of ids) {
  test(`fixture ${id}: expected runs`, () => {
    const src = read(id, 'input.md');
    assert.deepStrictEqual(whole(src).runs, JSON.parse(read(id, 'expected-runs.json')));
    for (const [name, text] of Object.entries(variants(src))) sound(text, whole(text), `${id} ${name}`);
    for (const [name, text] of Object.entries(variants(src))) {
      assert.deepStrictEqual(whole(text).runs.map((r) => r.text), texts(whole(variants(src).lf)), `${id} ${name}`);
    }
  });
}

test('positions: entities, escapes, wrapped code, tables, nesting, gloss lines, emoji', () => {
  const src = [
    '# a &eacute; &copy; &#x1F600; &amp; &NotEqualTilde; b\\*c \\\\ \\q 😀 !! && __ {.x}',
    '',
    '> > - x `code',
    '> >   wraps` y',
    '> >   z',
    '',
    '-\ttab',
    '\tcontinued',
    '',
    '| a \\| b | `\\|` c |',
    '|--|--|',
    '| \\| | d |',
    '',
    '> | e | f |',
    '> |---|---|',
    '> | g | h \\| i |',
    '',
    '- j | k',
    '  --|--',
    '  l | m',
    '',
    '- ```{.gloss}',
    '  \\tx-seh   &amp; a\\*   ',
    '  ```',
    '',
    'nul\0 here ###',
    '',
    '## closing ## ##',
    'setext',
    '---',
  ].join('\n');
  for (const [name, text] of Object.entries(variants(src))) sound(text, whole(text), name);
  const all = texts(whole(src)).join('|');
  assert.strictEqual(all, 'a é © 😀 & ≂̸ b*c \\ \\q 😀 !! && __|x | y\nz|tab\ncontinued|a | b| c|||d|e|f|g|h | i|- j|k|l|m|&amp; a\\*|nul\uFFFD here ###|closing ##|setext');
});

test('words join through formatting and links, and not across code, HTML, pictures or URLs', () => {
  const groups = (src) => {
    const out = new Map();
    for (const r of whole(src).runs) out.set(r.group, (out.get(r.group) || '') + r.text);
    return [...out.values()];
  };
  assert.deepStrictEqual(groups('**ki**ta*bu* ~~x~~[y](u)[z]{lang=seh}'), ['kitabu xyz']);
  assert.deepStrictEqual(groups('a`c`b<i>d![alt](p.png)e<http://x.org>f <a@b.org>g'), ['a', 'b', 'd', 'e', 'f ', 'g']);
  assert.deepStrictEqual(groups('a\n\nb\n\n| c | d |\n|-|-|\n'), ['a', 'b', 'c', 'd']);
  assert.strictEqual(texts(whole('**ki**tabu')).join(), 'kitabu');
});

test('languages: spans, divs, .v and .a, attributes on any element, and lang="" for none', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n::: {.v}\nb [c]{.a} [d]{lang=""} *e*{lang=fr} *f*{.a}\n:::\n\n- g {lang=de}\n\n## h {lang=es}\n';
  assert.deepStrictEqual(whole(src).runs.map((r) => [r.text, r.lang]), [
    ['b ', 'seh'], ['c', 'en'], [' ', 'seh'], ['d', undefined], [' ', 'seh'], ['e', 'fr'], [' ', 'seh'], ['f', 'en'],
    ['g', undefined], [' ', 'de'], ['h', 'es'],
  ]);
});

test('gloss tiers: a run per tier line, in their languages, also when the gloss is not valid', () => {
  const src = '---\nvernacular: seh\n---\n\n```{.gloss}\n\\tx a b\n\\mb a\n\\ge-fr x y z\n\\sn *\n\\zz no\njunk\n\\ft lit\n```\n';
  const result = whole(src);
  assert.deepStrictEqual(result.runs.map((r) => [r.kind, r.lang, r.text]), [
    ['tx', 'seh', 'a b'], ['mb', 'seh', 'a'], ['ge', 'fr', 'x y z'], ['ft', undefined, 'lit'],
  ]);
  assert.strictEqual(new Set(result.runs.map((r) => r.group)).size, 4);
  assert.deepStrictEqual(result.diagnostics, check(src));
});

test('readContext: on, off and marker; version, writing systems and the start of the body', () => {
  const head = (v) => `\uFEFF---\nfwmd: ${v}\nvernacular: seh\nanalysis: en\nwriting-systems:\n  Seh:\n    font: Andika\n---\nx`;
  const one = readContext(head(1), { fwmd: 'marker' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(one)), {
    fwmd: true, version: '1', vernacular: 'seh', analysis: 'en', 'writing-systems': { Seh: { font: 'Andika' } },
    bodyStart: head(1).length - 1,
  });
  const { resolveWritingSystem } = require('../dist/cjs/ws.js');
  assert.strictEqual(resolveWritingSystem('seh', one).font, 'Andika');
  assert.strictEqual(readContext(head(2), { fwmd: 'marker' }).fwmd, false);
  assert.strictEqual(readContext(head(2), { fwmd: 'marker' }).version, '2');
  assert.strictEqual(readContext(head(2), { fwmd: true }).fwmd, true);
  assert.strictEqual(readContext('plain', { fwmd: 'marker' }).fwmd, false);
  assert.strictEqual(readContext('\uFEFFplain', { fwmd: true }).bodyStart, 1);
  assert.strictEqual(whole(head(2), true).diagnostics[0].code, 'fwmd.version.unsupported');
  assert.deepStrictEqual(whole(head(2), 'marker'), whole(head(2), false));
  assert.deepStrictEqual(whole(head(2), false).diagnostics, []);
  assert.deepStrictEqual(texts(whole(head(1))), ['x']);
});

test('FWMD off: attributes, spans and divs are text', () => {
  const src = '::: {lang=ar}\n[a]{lang=seh} b {.v}\n:::\n\n```{.gloss}\n\\tx-seh x\n```\n';
  const result = whole(src, false);
  assert.deepStrictEqual(texts(result), ['::: {lang=ar}\n[a]{lang=seh} b {.v}\n:::']);
  assert.ok(result.runs.every((r) => r.lang === undefined));
});

test('definitions are labels, matched as markdown-it matches them', () => {
  const at = (definitions) => texts(whole('see [the  Thing] and [x][ẞ]', true, { definitions })).join();
  assert.strictEqual(at([]), 'see [the  Thing] and [x][ẞ]');
  assert.strictEqual(at(['THE thing', 'ß']), 'see the  Thing and x');
  assert.strictEqual(normalizeLabel(' The \n Thing '), normalizeLabel('the thing'));
});

test('footnotes: each note is its own text, in its place, once, used or not', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\n---\n::: {lang=ar}\nmwa[^a]na[^a]\n\n[^a]: one *two*\n\n    [three]{.v} [^a](u)\n\n[^unused]: four\n\n[^a]: five[^unused]\n:::\n';
  const { runs: got } = whole(src);
  assert.deepStrictEqual(got.map((r) => [r.text, r.lang]), [
    ['mwa', 'ar'], ['na', 'ar'], ['one two', undefined], ['three', 'seh'], [' ^a', undefined], ['four', undefined], ['five', undefined],
  ]);
  for (const run of got) assert.strictEqual(src.slice(run.from, run.to).replace(/[*[\]]|\{\.v\}|\(u\)/g, ''), run.text);
  assert.notStrictEqual(got[0].group, got[1].group); // no word joins across a reference
});

test('footnotes: definitions from another piece, and read with FWMD off too', () => {
  const context = readContext('');
  const labels = runs.readDefinitions('[^One  two]: x\n\n[r]: /u\n', { context, offset: 0 });
  assert.deepStrictEqual(labels, [runs.normalizeLabel('r'), '^' + runs.normalizeLabel('one two')]);
  const at = (definitions) => texts(readBlock('a[^one two]b\n', { context, offset: 0, definitions })).join('|');
  assert.strictEqual(at(labels), 'a|b');
  assert.strictEqual(at([]), 'a[^one two]b');
  assert.deepStrictEqual(texts(whole('a[^x]\n\n[^x]: y\n', false)), ['a', 'y']);
});

test('isGlossFenceLine', () => {
  for (const line of ['```{.gloss}', '~~~~ {.gloss #a}', '  ```{#a .gloss x=y}', '> ```{.gloss}', '- ```{.gloss}', '```gloss', '``` gloss', '~~~gloss {#a}', '```gloss x', '```gloss{#a}']) {
    assert.ok(isGlossFenceLine(line), line);
  }
  for (const line of ['```', '```Gloss', '```gloss,x', '```.gloss', '```{.python}', '{.gloss}', 'text ```{.gloss}', '``{.gloss}']) {
    assert.ok(!isGlossFenceLine(line), line);
  }
});

test('diagnostics of a piece count lines from at.line', () => {
  const src = '---\nvernacular: seh\n---\n\n[a]{.a}\n';
  const [d] = whole(src).diagnostics;
  assert.deepStrictEqual([d.code, d.line, d.column], ['fwmd.lang.no-analysis', 5, 5]);
  const context = readContext(src, { fwmd: true });
  const piece = readBlock('[a]{.a}\n', { context, offset: src.indexOf('[a]'), line: 5, divs: [{ fence: 3 }] });
  assert.deepStrictEqual(piece.diagnostics, [d]);
});

const WHOLE_DOCUMENT = ['fwmd.gloss.duplicate-id', 'fwmd.ref.unknown', 'fwmd.example.empty'];
for (const id of ids.filter((n) => n.includes('-check-'))) {
  test(`fixture ${id}: the diagnostics of check(), but for the rules that need the whole document`, () => {
    const src = read(id, 'input.md');
    if (id === 'l1-check-footnotes') return; // a piece reports a footnote where it is defined: below
    assert.deepStrictEqual(whole(src).diagnostics, check(src).filter((d) => !WHOLE_DOCUMENT.includes(d.code)));
  });
}

test('a piece reports a footnote once, where it is defined, used or not', () => {
  const src = read('l1-check-footnotes', 'input.md');
  assert.deepStrictEqual(whole(src).diagnostics.map((d) => [d.code, d.line]), [
    ['fwmd.lang.invalid-tag', 8], ['fwmd.lang.no-analysis', 8], ['fwmd.lang.invalid-tag', 10],
    ['fwmd.gloss.unknown-tier', 14], ['fwmd.gloss.missing-tier', 23],
  ]);
});

test('readBlockSteps yields between paragraphs, items and cells, and returns what readBlock does', () => {
  const src = 'a\n\n- b\n- c\n\n| d | e |\n|-|-|\n| f |\n';
  const at = { context: readContext(src, { fwmd: true }), offset: 0 };
  const steps = readBlockSteps(src, at);
  let count = 0;
  let step = steps.next();
  for (; !step.done; step = steps.next()) count++;
  assert.ok(count >= 7, String(count));
  assert.deepStrictEqual(step.value, readBlock(src, at));
});

test('readBlockSteps yields between the passes over the whole piece', () => {
  const steps = readBlockSteps('a\n', { context: readContext('', { fwmd: true }), offset: 0 });
  let count = 0;
  while (!steps.next().done) count++;
  assert.ok(count >= 8, String(count)); // 5 when the passes were one step
});

test('advanceDivs: fence lengths, containers, and a code fence left open', () => {
  const context = readContext('', { fwmd: true });
  const after = (block, divs = [], fence) => advanceDivs(block, { context, offset: 0, divs, fence });
  const outer = after(':::: {lang=ar}\n\n::: {.x}\n').divs;
  assert.deepStrictEqual(outer, [{ fence: 4, lang: 'ar' }, { fence: 3, lang: 'ar' }]);
  assert.deepStrictEqual(after('text\n:::\n', outer).divs, [outer[0]]);
  assert.deepStrictEqual(after('::::\n', outer).divs, [outer[0]]); // the innermost it can close
  assert.deepStrictEqual(after('::::\n::::\n', outer).divs, []);
  assert.deepStrictEqual(after('> ::: {lang=ar}\n> a\n\n- ::: {lang=fr}\n  b\n').divs, []);
  assert.deepStrictEqual(after('```\n:::\n'), { divs: [], fence: { char: '`', length: 3 } });
  assert.deepStrictEqual(after('~~~~\n::: {lang=ar}\n'), { divs: [], fence: { char: '~', length: 4 } });
  assert.deepStrictEqual(after('~~~\n::: {lang=ar}\n', [], { char: '~', length: 3 }).divs, [{ fence: 3, lang: 'ar' }]);
  assert.deepStrictEqual(after('::: {lang=ar}\n', [], { char: '`', length: 3 }), { divs: [], fence: { char: '`', length: 3 } });
  assert.deepStrictEqual(after(':::\n', outer, { char: '`', length: 3 }), { divs: [outer[0]] });
  assert.deepStrictEqual(advanceDivs('::: {lang=ar}\n', { context: readContext('', { fwmd: false }), offset: 0 }).divs, []);
});

// A piece read after the text before it: the languages of `word`, in the whole file and from the piece.
function wordLang(before) {
  const src = before + 'word\n';
  const context = readContext(src, { fwmd: true });
  const state = advanceDivs(before, { context, offset: 0 });
  const piece = readBlock('word\n', { context, offset: before.length, divs: state.divs });
  const lang = (result) => result.runs.find((x) => x.text.includes('word')).lang;
  return { whole: lang(whole(src)), piece: lang(piece), fence: state.fence };
}

test('advanceDivs: a list or an HTML block given whole, up to a place to cut, opens nothing', () => {
  for (const before of ['- a\n  ::: {lang=fr}\n\n', '<!--\n::: {lang=fr}\n-->\n\n', '- a\n\n  ```\n\n', '<pre>\n```\n</pre>\n\n']) {
    assert.deepStrictEqual(wordLang(before), { whole: undefined, piece: undefined, fence: undefined }, JSON.stringify(before));
  }
});

test('advanceDivs: a reported fence may be passed a line at a time', () => {
  const src = '::: {lang=ar}\n\n```\n:::: {lang=fr}\n\n<!--\n- a\n```\n\nword\n';
  const context = readContext(src, { fwmd: true });
  const lines = src.match(/[^\n]*\n/g);
  let state = advanceDivs(lines.slice(0, 3).join(''), { context, offset: 0 });
  let offset = lines.slice(0, 3).join('').length;
  for (const line of lines.slice(3)) {
    state = advanceDivs(line, { context, offset, ...state });
    offset += line.length;
  }
  assert.deepStrictEqual(state, advanceDivs(src, { context, offset: 0 }));
  assert.deepStrictEqual(state, { divs: [{ fence: 3, lang: 'ar' }] });
});

test('advanceDivs: a fence left open with no final newline', () => {
  const context = readContext('', { fwmd: true });
  const open = advanceDivs('```\nfoo', { context, offset: 0 });
  assert.deepStrictEqual(open, { divs: [], fence: { char: '`', length: 3 } });
  assert.deepStrictEqual(advanceDivs('::: {lang=ar}', { context, offset: 7, ...open }), open);
  assert.deepStrictEqual(advanceDivs('```', { context, offset: 7, ...open }), { divs: [] });
});

test('advanceDivs: only the start of the file has front matter, whatever a later piece looks like', () => {
  const src = '---\nfwmd: 1\nx: yy\n---\na\n\n---\n::: {lang=ar}\n---\n\nin the div\n';
  const context = readContext(src, { fwmd: true });
  const cuts = [src.indexOf('---\n:::'), src.indexOf('in the')];
  const first = advanceDivs(src.slice(0, cuts[0]), { context, offset: 0 });
  const second = advanceDivs(src.slice(cuts[0], cuts[1]), { context, offset: cuts[0], ...first });
  const piece = readBlock(src.slice(cuts[1]), { context, offset: cuts[1], divs: second.divs });
  assert.strictEqual(piece.runs[0].lang, 'ar');
  assert.strictEqual(whole(src).runs.find((x) => x.text === 'in the div').lang, 'ar');
});

test('a `{...}` line stays with the block below, so a cut may follow it inside a ::: div or a list', () => {
  const context = readContext('', { fwmd: true });
  for (const [first, second] of [['::: note\nword\n\n', 'more\n{lang=fr}\n'], ['- word\n\n', '{lang=fr}\nmore\n']]) {
    const state = advanceDivs(first, { context, offset: 0 });
    const cut = [first, second].map((piece, i) => readBlock(piece, { context, offset: i ? first.length : 0, ...(i ? state : {}) }));
    assert.deepStrictEqual(
      cut.flatMap((r) => r.runs.map((x) => [x.text.trim(), x.lang])),
      whole(first + second).runs.map((x) => [x.text.trim(), x.lang]),
    );
  }
});

test('readDefinitions takes the fence a piece starts in', () => {
  const [first, second] = ['```\n', '[a]: u\n```\n\n[b]: u\n'];
  const context = readContext('', { fwmd: true });
  const state = advanceDivs(first, { context, offset: 0 });
  assert.deepStrictEqual(runs.readDefinitions(second, { context, offset: first.length, ...state }), [normalizeLabel('b')]);
});

test('readContext without options reads FWMD', () => {
  assert.strictEqual(readContext('a').fwmd, true);
  assert.strictEqual(readContext('a', {}).fwmd, true);
});

test('readDefinitions: the labels of a piece, which are the definitions of readBlock', () => {
  const src = '---\nfwmd: 1\n---\n::: {lang=ar}\n\n```\n[not]: /u\n```\n\n[One  Two]: /u\n:::\n[three]: /u\n';
  const context = readContext(src);
  const labels = runs.readDefinitions(src, { context, offset: 0 });
  assert.deepStrictEqual(labels, ['one two', 'three'].map(runs.normalizeLabel));
  const at = src.indexOf('[One');
  const { divs } = advanceDivs(src.slice(0, at), { context, offset: 0 });
  assert.deepStrictEqual(runs.readDefinitions(src.slice(at), { context, offset: at, divs }), labels);
});

// ---- random documents ----------------------------------------------------------------------

function random(seed) {
  let s = seed * 2654435761 >>> 0 || 1;
  const next = (n) => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s % n;
  };
  next.pick = (list) => list[next(list.length)];
  return next;
}

// Blocks of a document. Every word is made of letters used once, so a misplaced character cannot pass for another.
function document(seed) {
  const r = random(seed);
  let letter = 0x4e00;
  const word = () => Array.from({ length: 1 + r(4) }, () => String.fromCharCode(letter++)).join('');
  const inline = (depth = 0) => {
    const simple = () => r.pick([
      word, word, word, () => `**${word()}**`, () => `*${word()}*${word()}`, () => `~~${word()}~~`,
      () => r.pick(['&amp;', '&eacute;', '&#x1F600;', '\\*', '\\\\', '\\[', '!', '!!', '&', '* ', '_', '😀', '{', '{}', ']', '<', '\t', '``', '`', '\\']),
      () => '`' + word() + (r(2) ? '\n' : ' ') + word() + '`',
    ])();
    if (depth > 1) return simple();
    return r.pick([
      simple, simple, simple,
      () => `[${inline(depth + 1)}]{lang=${r.pick(['seh', 'ar', 'en'])}}`,
      () => `[${inline(depth + 1)}]{${r.pick(['.v', '.a', '.v .x', 'lang=q q', 'x=', '#i'])}}`,
      () => `*${word()}*{${r.pick(['lang=fr', '.v', 'lang=""'])}}`,
      () => `[${inline(depth + 1)}](u/x)${r.pick(['', '{lang=de}', '{.name}'])}`,
      () => `![${word()}](p.png)${r.pick(['', '{lang=de}'])}`,
      () => `<b>${inline(depth + 1)}</b>`,
      () => '<http://example.org/a>',
      () => `[${word()}][ref]`,
    ])();
  };
  const line = () => Array.from({ length: 1 + r(5) }, () => inline()).join(r.pick([' ', ' ', '']));
  const para = () => Array.from({ length: 1 + r(3) }, () => word() + ' ' + line()).join(r.pick(['\n', '\n', '  \n', '\\\n']));
  const prefixed = (first, rest, text) => text.split('\n').map((l, i) => (i ? rest : first) + l).join('\n');
  const gloss = () => {
    const n = 1 + r(3);
    const words = () => Array.from({ length: n }, word).join(r.pick([' ', '  ']));
    const tag = () => r.pick(['', '-seh', '-en', '-fr']);
    return `\`\`\`{.gloss}\n\\tx${tag()}  ${words()}\n\\mb${tag()} ${words()}\n\\ge${tag()} ${words()}\n\\ft${tag()} ${word()} *${word()}* &amp;  \n\`\`\``;
  };
  // footnotes: each is referenced by a paragraph here and defined by a later block
  const notes = [];
  let count = 0;
  const reference = () => {
    const label = 'n' + count++;
    // tabs and spaces indent and separate alike; a tab may also stand before the definition
    const pad = r.pick(['    ', '    ', '\t']);
    const indented = (text) => text.split('\n').join('\n' + pad);
    const open = r.pick(['', '', '', '-\t', '>\t', `- ${word()}\n\n\t`, '>\t-\t']);
    const after = r.pick([' ', ' ', '\t', ' \t']);
    notes.push(`${open}[^${label}]:${after}${indented(para())}` + r.pick([
      () => '', () => `\n\n${pad}${word()} ${line()}`, () => `\n\n${pad}{lang=fr}`, () => `\n\n${pad}\`\`\`\n${pad}${word()}\n${pad}\`\`\``,
      () => `\n\n${pad}::: {lang=ar}\n${pad}${word()}\n${pad}:::`, () => `\n\n${indented(pad + gloss())}`,
    ])());
    return `${word()}[^${label}] ${line()}`;
  };
  const block = () => r.pick([
    para, para, para, reference, reference, () => notes.shift() || word(),
    () => '#'.repeat(1 + r(3)) + ' ' + word() + ' ' + line() + r.pick(['', ' {lang=es}', ' ##', ' {.v}']),
    () => para() + '\n' + r.pick(['===', '---']),
    () => `- ${para().split('\n').join('\n  ')}\n- ${word()} ${line()}${r.pick(['', ' {lang=de}'])}\n  - ${word()}`,
    () => `1. ${word()}\n\n   ${prefixed('', '   ', para())}`,
    () => prefixed('> ', r.pick(['> ', '']), word() + ' ' + para()),
    () => prefixed('> - ', '>   ', para()),
    () => `| ${word()} \\| ${word()} | ${line()} |\n|---|:-:|\n| ${line()} | ${line()} |\n| ${word()} |${r.pick(['', '\n\n{lang=ar}'])}`,
    gloss, () => prefixed('> ', '> ', gloss()), () => prefixed('- ', '  ', gloss()),
    () => `\`\`\`\n${word()}\n\n:::\n${word()}\n\`\`\``,
    () => `<!-- note\n\n::: {lang=ar}\n-->`,
    () => `    ${word()}`,
    () => '[ref]: /url "title"',
    () => `::: ${r.pick(['{lang=ar}', '{.v}', '{lang=en}', 'note', '{.example}'])}`,
    () => `:::: {lang=${r.pick(['fr', 'de'])}}`,
    () => r.pick([':::', ':::', '::::', ':::::']),
    () => `> ::: {lang=seh}\n> ${word()}`,
    () => `::: {lang=seh}\n${word()} ${line()}\n:::`,
    () => r.pick(['{lang=ar}', '{.v}', '{lang=fr}{.x}', '{#i lang=""}']),
    () => `> ${r.pick(['{lang=de}', '{.a}'])}\n> ${word()}\n> {lang=es}`,
    () => `- ${word()}\n\n  {lang=ar}\n\n- ${word()} ${line()}`,
  ])();
  const blocks = Array.from({ length: 4 + r(14) }, block);
  blocks.push(...notes.splice(0));
  const front = r.pick(['---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n', '---\nvernacular: seh\n---\n', '']);
  const join = () => (r(8) === 0 ? '\n' : '\n\n'); // one newline: the two blocks may run together
  let body = '';
  const starts = [];
  blocks.forEach((b, i) => {
    const gap = i ? join() : '';
    body += gap;
    if (gap === '\n\n') starts.push(body.length);
    body += b;
  });
  const bom = r(8) === 0 ? '\uFEFF' : '';
  const crlf = r(3) === 0;
  const eol = (t) => (crlf ? t.replace(/\n/g, '\r\n') : t);
  const src = bom + eol(front + body + '\n');
  // where a block starts after a blank line, at column 0, and not at a list item that may go on an earlier list
  const item = /^(?:[-*+]|\d+\.)[ \t]/m;
  const cuts = starts.filter((at) => !/^[ \t]/.test(body.slice(at)) && !marksWhatFollows(body.slice(0, at)))
    .filter((at) => !(item.exec(body.slice(at))?.index === 0 && item.test(body.slice(0, at)))).map((at) => (bom + eol(front + body.slice(0, at))).length);
  return { src, cuts, r };
}

// Whether `before` ends in a `{...}` line that still waits for its block: nothing after it but blank lines, the
// quote's `>` and the closers of divs.
function marksWhatFollows(before) {
  const lines = before.split(/\r\n|\n|\r/).map((l) => l.replace(/^[ \t>]+/, '').trim());
  const last = lines.reverse().find((l) => l && !/^:{3,}$/.test(l));
  return !!last && /^(?:\{[^{}]*\})+$/.test(last);
}

// The CJK letters of rendered HTML with the language the nearest lang attribute gives each, code and pre left out.
function rendered(src) {
  const html = new MarkdownIt({ html: true }).use(fwmd).render(src);
  const out = new Map();
  const stack = [];
  let hidden = 0;
  for (const [token, close, name, attrs, text] of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
    if (name) {
      if (/^(br|hr|img|b)$/i.test(name)) continue; // the raw <b> here may be left open
      if (close) {
        const top = stack.pop();
        if (top && top.hidden) hidden--;
      } else {
        const lang = /\slang="([^"]*)"/.exec(attrs);
        const hides = /^(code|pre)$/i.test(name);
        if (hides) hidden++;
        stack.push({ lang: lang ? lang[1] : stack.length ? stack[stack.length - 1].lang : '', hidden: hides });
      }
    } else if (text && !hidden) {
      for (const c of text.match(/[\u4e00-\u9fff]/g) || []) out.set(c, stack.length ? stack[stack.length - 1].lang : '');
    } else if (!text && token) continue;
  }
  return out;
}

const letters = (result) => {
  const out = new Map();
  for (const run of result.runs) for (const c of run.text.match(/[\u4e00-\u9fff]/g) || []) out.set(c, run.lang || '');
  return out;
};

// A few seconds by default. For a long run set FWMD_FUZZ_SEEDS, for example to 20000, and use a background class.
const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS || 200);
const sorted = (map) => [...map].sort();

test(`random documents: positions are sound, and text and languages are the renderer's`, () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { src } = document(seed);
    const result = whole(src);
    sound(src, result, `seed ${seed} ${JSON.stringify(src)}`);
    sound(src, whole(src, false), `seed ${seed} off ${JSON.stringify(src)}`);
    const shown = rendered(src);
    let got = letters(result);
    // a note whose reference fell inside a code block is read and not shown
    if (unusedNote(src)) got = new Map([...got].filter(([c]) => shown.has(c)));
    assert.deepStrictEqual(sorted(got), sorted(shown), `seed ${seed} ${JSON.stringify(src)}`);
  }
});

function unusedNote(src) {
  const env = {};
  const html = new MarkdownIt({ html: true }).use(fwmd).render(src, env);
  return Object.keys(env.fwmdNotes || {}).length > (html.match(/<li id="fn/g) || []).length;
}

// Read in pieces cut at some of `cuts`, the divs carried across by advanceDivs.
function inPieces(src, cuts, choose, fwmdOn = true) {
  const context = readContext(src, { fwmd: fwmdOn });
  const env = {};
  const md = new MarkdownIt({ html: true }).use(fwmd);
  md.core.ruler.disable('fwmd_front_matter'); // the body may start with `---`, which is not front matter there
  md.parse(src.slice(context.bodyStart), env);
  const definitions = Object.keys(env.references || {}).concat(Object.keys(env.fwmdNotes || {}));
  const out = { runs: [], diagnostics: [] };
  let at = 0;
  let divs = [];
  let from = 0;
  let fromDivs = [];
  let line = 1;
  let used = 0;
  let fence;
  for (const cut of [...cuts, src.length]) {
    ({ divs, fence } = advanceDivs(src.slice(at, cut), { context, offset: at, divs, fence }));
    at = cut;
    if (cut < src.length && (fence || !choose(cut))) continue;
    const block = src.slice(from, cut);
    const piece = readBlock(block, { context, offset: from, divs: fromDivs, definitions, line });
    out.runs.push(...piece.runs);
    out.diagnostics.push(...piece.diagnostics);
    line += block.split('\n').length - 1;
    from = cut;
    fromDivs = divs;
    used++;
  }
  return { ...out, pieces: used };
}

test('random documents: pieces give the runs and diagnostics of the whole', () => {
  let pieces = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { src, cuts, r } = document(seed);
    const context = readContext(src, { fwmd: true });
    const expected = readBlock(src, { context, offset: 0 });
    for (const choose of [() => true, () => r(2) === 0]) {
      const got = inPieces(src, cuts, choose);
      pieces += got.pieces;
      assert.deepStrictEqual(got.runs, expected.runs, `seed ${seed} ${JSON.stringify(src)}`);
      assert.deepStrictEqual(got.diagnostics, expected.diagnostics, `seed ${seed} ${JSON.stringify(src)}`);
    }
  }
  assert.ok(pieces > SEEDS * 4, String(pieces));
});

test('fixtures: pieces cut at blank lines give the runs of the whole', () => {
  for (const id of ids) {
    for (const [name, src] of Object.entries(variants(read(id, 'input.md')))) {
      const cuts = [...src.matchAll(/(?:\r\n\r\n|\n\n|\r\r)(?=[^ \t\r\n])/g)].map((m) => m.index + m[0].length)
        .filter((at) => !marksWhatFollows(src.slice(0, at)));
      const context = readContext(src, { fwmd: true });
      const after = cuts.filter((c) => c > context.bodyStart && !insideComment(src, c));
      assert.deepStrictEqual(inPieces(src, after, () => true).runs, whole(src).runs, `${id} ${name}`);
    }
  }
});
const insideComment = (src, at) => src.lastIndexOf('<!--', at) > src.lastIndexOf('-->', at);

test('the runs entry has no Node or DOM dependency and bundles for a browser', () => {
  for (const kind of ['esm', 'cjs']) {
    const seen = new Set();
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(text, /\b(require\(["']node:|from ["']node:|process\.|Buffer\.|document\.|window\.)/, file);
      for (const m of text.matchAll(/(?:from\s+|require\()\s*['"](\.[^'"]+)['"]/g)) walk(path.resolve(path.dirname(file), m[1]));
    };
    walk(path.resolve(__dirname, '../dist', kind, 'runs.js'));
    assert.ok(seen.size > 5);
  }
});

// The README's rule for where a document may be cut: these two cuts lose the language of the line.
for (const [name, before] of [
  ['behind a list marker', '- {lang=fr}\n\n'],
  ['behind a link definition in a div', '::: note\n{lang=fr}\n\n[r]: /u\n:::\n\n'],
  ['at the end of a footnote', '[^n]: note\n\n    {lang=fr}\n\n'],
  ['behind a footnote marker', '[^n]: {lang=fr}\n\n'],
]) {
  test(`a {...} line ${name}: the piece must keep it with the paragraph`, () => {
    const src = `x\n\n${before}para\n`;
    const context = readContext(src, { fwmd: true });
    const from = (at) => readBlock(src.slice(at), { context, offset: at }).runs.find((r) => r.text === 'para').lang;
    assert.strictEqual(from(0), 'fr');
    assert.strictEqual(from(src.indexOf(before)), 'fr');
    assert.notStrictEqual(from(src.indexOf('para')), 'fr');
  });
}

// The whole read drops a line's attributes when a definition stands between it and the block, and so must a piece.
for (const [name, between] of [['a link definition', '[r]: /u\n\n'], ['a footnote definition', '[^n]:\n\n']]) {
  test(`a {...} line, ${name} and a div: the div of a later piece takes no attributes either`, () => {
    const src = `---\nvernacular: seh\n---\n{lang=de}\n${between}::: note\n\ny\n`;
    const context = readContext(src, { fwmd: true });
    const got = inPieces(src, [src.length - 2], () => true);
    assert.deepStrictEqual(got.runs, readBlock(src, { context, offset: 0 }).runs);
    assert.strictEqual(got.runs[0].lang, undefined);
  });
}

// ---- canCutBefore --------------------------------------------------------------------------

test('canCutBefore: the cases shared with other users', () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(fixtures, 'cut-points.json'), 'utf8'));
  for (const { name, lines, line, held, answer } of cases) {
    const got = runs.canCutBefore(line, (n) => (n < (held || 1) ? undefined : lines[n - 1]));
    assert.strictEqual(got, answer, name);
  }
});

test('canCutBefore: a long way back is answered no, without reading the whole file', () => {
  const lines = ['text'];
  for (let i = 0; i < 100000; i++) lines.push('', '    more');
  lines.push('', 'last');
  let asked = 0;
  assert.strictEqual(runs.canCutBefore(lines.length, (n) => (asked++, lines[n - 1])), 'no');
  assert.ok(asked < 3000, String(asked));
});

// Every place where canCutBefore() answers yes, outside code, HTML comments and front matter.
function allowed(src) {
  const lines = src.split('\n');
  const { bodyStart } = readContext(src, { fwmd: true });
  const cuts = [];
  let at = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    if (at > bodyStart && !insideComment(src, at) && runs.canCutBefore(i + 1, (n) => lines[n - 1]) === 'yes') cuts.push(at);
    at += lines[i].length + 1;
  }
  return cuts;
}

// Pieces cut at every such place, and at some of them, read as the whole. inPieces() leaves out the places where
// advanceDivs() says a fence is open, as a caller must.
function sameInPieces(src, r, label) {
  const context = readContext(src, { fwmd: true });
  const expected = readBlock(src, { context, offset: 0 });
  const cuts = allowed(src);
  for (const choose of [() => true, () => r(2) === 0]) {
    const got = inPieces(src, cuts, choose);
    assert.deepStrictEqual(got.runs, expected.runs, `${label} ${JSON.stringify(src)}`);
    assert.deepStrictEqual(got.diagnostics, expected.diagnostics, `${label} ${JSON.stringify(src)}`);
  }
  return cuts.length;
}

test('canCutBefore: random documents cut where it says yes read as the whole', () => {
  let cuts = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { src, r } = document(seed);
    cuts += sameInPieces(src, r, `seed ${seed}`);
  }
  assert.ok(cuts > SEEDS * 3, String(cuts));
});

// Lines that bear on where a file may be cut, in any order: much denser in hard cases than a document.
function scraps(seed) {
  const r = random(seed);
  let letter = 0x4e00;
  const w = () => String.fromCharCode(letter++);
  const line = () => r.pick([
    () => '', () => '', () => '', () => '', w, w, () => `[${w()}]{.v}`, () => `${w()}[^n]`, () => `${w()} [${w()}][r]`,
    () => `- ${w()}`, () => `-\t${w()}`, () => '-', () => `1. ${w()}`, () => `2) ${w()}`, () => `  - ${w()}`,
    () => `  ${w()}`, () => `    ${w()}`, () => `\t${w()}`, () => `> ${w()}`, () => '>', () => `> - ${w()}`,
    () => '{lang=fr}', () => '{.v}', () => '{#i}{lang=de}', () => '- {lang=fr}', () => '> {.a}', () => '  {lang=ar}',
    () => '\t{.v}', () => '    {lang=es}', () => '[^n]: {lang=fr}', () => '1. {.v}', () => '-\t{lang=de}',
    () => '::: {lang=ar}', () => '::: note', () => ':::', () => ':::', () => '> :::', () => '[r]: /u', () => '[r]:',
    () => '/u', () => `"${w()}"`, () => `[^n]: ${w()}`, () => '[^n]:', () => `[^m]: - ${w()}`, () => `- [^k]: ${w()}`,
    () => `## ${w()}`, () => '---', () => '***', () => '===', () => `| ${w()} |`, () => '|---|', () => `<b>${w()}</b>`,
  ])();
  const lines = Array.from({ length: 3 + r(25) }, line);
  // `---` on the first line would be front matter
  const src = (r(3) ? '---\nvernacular: seh\n---\n' : `${w()}\n`) + lines.join('\n') + '\n';
  return { src: r(4) ? src : src.replace(/\n/g, '\r\n'), r };
}

test('canCutBefore: random lines cut where it says yes read as the whole', () => {
  let cuts = 0;
  for (let seed = 1; seed <= SEEDS * 10; seed++) {
    const { src, r } = scraps(seed);
    cuts += sameInPieces(src, r, `scraps ${seed}`);
  }
  assert.ok(cuts > SEEDS * 2, String(cuts));
});

test('a `]{` that nothing closes is text, with or without a `}` later in the file (#107)', () => {
  const src = 'x [y]{a b\n\n[y](u){a\n\n[r]: /u\n\n[y][r]{a\n';
  const context = readContext(src, { fwmd: true });
  const read = (s) => texts(readBlock(s, { context, offset: 0 }));
  assert.deepStrictEqual(read(src), ['x [y]{a b', 'y{a', 'y{a']);
  assert.deepStrictEqual(read(`${src}\n}\n`).slice(0, 3), read(src));
});

// ---- findCuts ------------------------------------------------------------------------------

const { findCuts, readDefinitions } = runs;
const START = { offset: 0, line: 1, divs: [] };
const fileCuts = (src, context) => [START, ...findCuts(src, { context, offset: 0 })];

// The file read a piece at a time, cut at `cuts`, the first of which is the start of the file.
function readAt(src, cuts, context, definitions) {
  const out = { runs: [], diagnostics: [], definitions: new Set() };
  cuts.forEach((cut, i) => {
    const block = src.slice(cut.offset, cuts[i + 1]?.offset ?? src.length);
    const at = { ...cut, context };
    const piece = readBlock(block, { ...at, definitions });
    out.runs.push(...piece.runs);
    out.diagnostics.push(...piece.diagnostics);
    for (const label of readDefinitions(block, at)) out.definitions.add(label);
  });
  out.definitions = [...out.definitions].sort();
  return out;
}

const readWhole = (src, context) => {
  const definitions = [...new Set(readDefinitions(src, { context, offset: 0 }))].sort();
  return { ...readBlock(src, { context, offset: 0, definitions }), definitions };
};

// Cut at every offered place and at some of them, the file reads as the whole. A search from a cut finds the
// cuts that follow it, and advanceDivs carries the same divs to the next one.
function sameAtCuts(src, fwmdOn, r, label) {
  const context = readContext(src, { fwmd: fwmdOn });
  const expected = readWhole(src, context);
  const cuts = fileCuts(src, context);
  const where = `${label} fwmd ${fwmdOn} ${JSON.stringify(src)}`;
  for (const some of [cuts, cuts.filter((c, i) => !i || r(3) === 0)]) {
    const got = readAt(src, some, context, expected.definitions);
    for (const part of ['runs', 'diagnostics', 'definitions']) {
      assert.deepStrictEqual(got[part], expected[part], `${part}, ${where} cuts ${JSON.stringify(some)}`);
    }
  }
  for (let i = 1; i < cuts.length; i += 1 + r(4)) {
    const { offset } = cuts[i];
    assert.deepStrictEqual(findCuts(src.slice(offset), { ...cuts[i], context }), cuts.slice(i + 1), `after cut ${i}, ${where}`);
    const before = cuts[i - 1];
    const { divs } = advanceDivs(src.slice(before.offset, offset), { ...before, context });
    assert.deepStrictEqual(divs, cuts[i].divs, `divs at cut ${i}, ${where}`);
  }
  return cuts;
}

// Lists, tables, indented and marked paragraphs, divs, quotes, definitions and gloss blocks, nested at random.
function nested(seed) {
  const r = random(seed);
  let letter = 0x4e00;
  const w = () => String.fromCharCode(letter++);
  const text = () => r.pick([
    w, w, w, () => `${w()} ${w()}`, () => `**${w()}** *${w()}*`, () => `[${w()}]{lang=${r.pick(['seh', 'fr'])}}`,
    () => `[${w()}]{.v}`, () => `${w()}[^n]`, () => `[${w()}][r]`, () => `\`${w()}\` &amp;`, () => `${w()} | ${w()}`,
    () => `<b>${w()}</b>`, () => `*${w()}`, () => `${w()}*`,
  ])();
  const lines = (n, make) => Array.from({ length: n }, make).join('\n');
  const prefixed = (first, rest, s) => s.split('\n').map((l, i) => (i ? (l ? rest + l : '') : first + l)).join('\n');
  const paragraph = () => lines(1 + r(3), () => r.pick(['', '', '  ']) + text());
  const attr = () => r.pick(['{lang=ar}', '{.v}', '{.note}', '{lang=""}', '{.a}{#i}', '{lang=fr}']);
  const row = () => r.pick([
    () => `| ${text()} | ${text()} |`, () => `| ${text()} |`, () => `|${text()}|${text()}|${text()}|`,
    () => `${text()} | ${text()}`, () => `| ${w()} \\| ${w()} | |`,
  ])();
  const table = () => r.pick(['', '', ' ']) + r.pick([
    () => `| ${w()} | ${w()} |\n|---|:-:|`, () => `| ${w()} |\n| --- |`, () => `${w()} | ${w()}\n--|--`,
  ])() + (r(6) ? '\n' + lines(1 + r(8), row) : '');
  const gloss = () => `\`\`\`{.gloss}\n\\tx  ${w()} ${w()}\n\\ge ${w()} ${w()}\n\\ft ${w()}\n\`\`\``;
  const list = (depth) => {
    const kind = r.pick(['-', '-', '*', '+', '.', ')']);
    const loose = r(3) === 0;
    let n = r.pick([1, 1, 3, 99, 100000000]);
    const items = Array.from({ length: 1 + r(depth ? 3 : 7) }, () => {
      const marker = kind === '.' || kind === ')' ? n++ + kind : kind;
      const space = r.pick([' ', ' ', ' ', '  ', '    ', '     ', '\t']);
      const parts = [r.pick([paragraph, paragraph, paragraph, () => block(depth + 1), () => ''])()];
      while (depth < 3 && r(3) === 0) parts.push(block(depth + 1));
      const width = marker.length + (space === '\t' ? 4 - (marker.length % 4) : space.length > 4 ? 1 : space.length);
      const pad = r.pick([width, width, width, width + 1, 4]);
      const indent = pad === 4 && r(2) ? '\t' : ' '.repeat(pad);
      return prefixed(marker + space, indent, parts.join(r.pick(['\n', '\n\n'])));
    });
    return items.join(loose ? '\n\n' : '\n');
  };
  const block = (depth = 0) => {
    if (depth > 2) return paragraph();
    return r.pick([
      paragraph, paragraph, () => list(depth), () => list(depth), () => list(depth), table, table, attr,
      () => r.pick([' ', '  ', '   ', '    ', '\t']) + paragraph(),
      () => `${attr()}\n${block(depth + 1)}`, () => `${paragraph()}\n${attr()}`,
      () => prefixed('> ', r.pick(['> ', '> ', '']), block(depth + 1)),
      () => `::: ${r.pick(['{lang=ar}', 'note', '{.v}', '{lang=""}'])}\n${block(depth + 1)}\n\n${block(depth + 1)}${r.pick(['\n:::', '\n\n:::', ''])}`,
      () => r.pick([':::', '::: note', ':::: {lang=fr}']),
      () => r.pick(['[r]: /u', '[^n]: note', `[^m]: ${w()}\n\n    ${w()}`, '[r]:\n/u']),
      gloss, () => `\`\`\`\n${w()}\n\n- ${w()}\n\`\`\``, () => `<!--\n\n- ${w()}\n-->`,
      () => r.pick(['---', '***', '===', '- - -', '|---|', '--|--', '| - |', '-', '1.', `# ${w()}`, `- - ${w()}`]),
    ])();
  };
  const front = r.pick(['---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n', '---\nvernacular: seh\n---\n', '', '']);
  let body = '';
  Array.from({ length: 2 + r(9) }, () => block()).forEach((b, i) => {
    body += (i ? r.pick(['\n', '\n\n', '\n\n', '\n\n', '\n\n\n']) : '') + b;
  });
  const src = (r(8) === 0 ? '\uFEFF' : '') + front + body + r.pick(['\n', '\n', '']);
  return { src: r(3) ? src : src.replace(/\n/g, '\r\n'), r };
}

test('findCuts: random documents read in pieces as the whole', () => {
  let cuts = 0;
  for (let seed = 1; seed <= SEEDS * 5; seed++) {
    const { src, r } = nested(seed);
    for (const fwmdOn of [true, false]) cuts += sameAtCuts(src, fwmdOn, r, `nested ${seed}`).length;
  }
  for (let seed = 1; seed <= SEEDS * 5; seed++) {
    const { src, r } = scraps(seed);
    cuts += sameAtCuts(src, true, r, `scraps ${seed}`).length;
  }
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { src, r } = document(seed);
    cuts += sameAtCuts(src, true, r, `document ${seed}`).length;
  }
  assert.ok(cuts > SEEDS * 20, String(cuts));
});

// A div with an indented closing line is parsed twice. The second parse sees the lines as the first did, also the
// blank line that ends a footnote definition.
test('findCuts: a footnote definition in a div with an indented closing line', () => {
  for (const src of [
    '::: note\n[^n]: the note\n\nbody text\n\n- a\n  :::\n\nafter\n',
    '::: note\nsee[^n]\n\n[^n]: the note\n\nbody text\n\n- a\n  :::\n\nafter[^n]\n',
    '::: note\n- item\n\n  [^n]: the note\n\n  lost words\n  :::\n\nafter\n',
  ]) {
    sameAtCuts(src, true, () => 0, 'note in a div');
    const read = readBlock(src, { context: readContext(src, { fwmd: true }), offset: 0 });
    for (const run of read.runs) assert.strictEqual(src.slice(run.from, run.to), run.text, JSON.stringify(src));
  }
});

// What the README tells a caller to do after an edit: `old` are the cuts of the text before, in which the lines
// from `first` to `last` (in the old text) were changed, and `moved` characters and `lines` lines were added.
function cutsAfter(src, context, old, { first, last, moved, lines }, reach) {
  let k = old.findLastIndex((c, i) => !i || c.line <= first - 2);
  const later = old.filter((c) => c.line >= last + 2)
    .map((c) => ({ ...c, offset: c.offset + moved, line: c.line + lines }));
  for (let n = reach; ;) {
    const from = old[k];
    const end = later[n]?.offset ?? src.length;
    const found = findCuts(src.slice(from.offset, end), { ...from, context });
    if (!found) {
      k = old.findLastIndex((c, i) => i < k && !c.inside);
      continue;
    }
    const same = new Map(later.map((c, i) => [JSON.stringify([c.offset, c.line, c.divs, c.inside]), i]));
    for (let j = 0; j < found.length; j++) {
      const c = found[j];
      const i = same.get(JSON.stringify([c.offset, c.line, c.divs, c.inside]));
      if (i !== undefined) return [...old.slice(0, k + 1), ...found.slice(0, j), ...later.slice(i)];
    }
    if (end === src.length) return [...old.slice(0, k + 1), ...found];
    n = n * 2 + 1;
  }
}

function edit(src, r) {
  let from = r(src.length + 1);
  if (r(2)) from = src.lastIndexOf('\n', from - 1) + 1; // at the start of a line
  let to = Math.min(src.length, from + r.pick([0, 0, 0, 1, 1, 2, 5, 20, 60]));
  while (src[from - 1] === '\r' && src[from] === '\n') from--;
  while (src[to - 1] === '\r' && src[to] === '\n') to++;
  const insert = r.pick([
    '', '', 'x', ' ', '  ', '    ', '\n', '\n\n', '- ', '1. ', '> ', '|', '|---|\n', '--|--\n', '{lang=fr}\n',
    '  {.v}\n', '\n{lang=de}\n\n', '```\n', ':::\n', '::: {lang=ar}\n', '<!--', '-->', '[r]: /u\n', '  - 乙\n', '\t', '`', '*',
  ]);
  const count = (s) => s.split(/\r\n|\n|\r/).length - 1;
  const after = src.slice(0, from) + insert + src.slice(to);
  const first = count(src.slice(0, from)) + 1;
  return {
    src: after,
    change: { first, last: count(src.slice(0, to)) + 1, moved: after.length - src.length, lines: count(after) - count(src) },
  };
}

test('findCuts: after a random edit, the cuts found again from near the edit are those of the whole', () => {
  let kept = 0;
  for (let seed = 1; seed <= SEEDS * 10; seed++) {
    const { src, r } = seed % 3 ? nested(seed) : scraps(seed);
    const fwmdOn = r(4) > 0;
    const context = readContext(src, { fwmd: fwmdOn });
    const old = fileCuts(src, context);
    const next = edit(src, r);
    const now = readContext(next.src, { fwmd: fwmdOn });
    // a change of front matter is a change of every piece
    if (JSON.stringify(now) !== JSON.stringify(context) || next.src.startsWith('\uFEFF') !== src.startsWith('\uFEFF')) continue;
    const where = `seed ${seed} fwmd ${fwmdOn} ${JSON.stringify(src)} to ${JSON.stringify(next.src)}`;
    const got = cutsAfter(next.src, context, old, next.change, r(3));
    assert.deepStrictEqual(got, fileCuts(next.src, context), where);
    kept += got.length;
  }
  assert.ok(kept > SEEDS * 20, String(kept));
});

// The largest stretch of `src` with no cut in it.
function widest(src) {
  const cuts = fileCuts(src, readContext(src, { fwmd: true }));
  return Math.max(...cuts.map((c, i) => (cuts[i + 1]?.offset ?? src.length) - c.offset));
}
const long = (make) => {
  let out = '';
  for (let i = 0; out.length < 53000; i++) out += make(i);
  return out;
};
const readsSame = (src) => {
  const context = readContext(src, { fwmd: true });
  const expected = readWhole(src, context);
  const got = readAt(src, fileCuts(src, context), context, expected.definitions);
  assert.ok(JSON.stringify(got.runs) === JSON.stringify(expected.runs), 'runs differ');
  assert.ok(JSON.stringify(got.diagnostics) === JSON.stringify(expected.diagnostics), 'diagnostics differ');
};

test('findCuts: a long list has a place to cut at least every 12,000 characters', () => {
  for (const make of [
    (i) => `- word ${i} and more words\n`,
    (i) => `${i + 1}. word ${i}\n\n${" ".repeat(String(i + 1).length + 2)}more\n\n`,
    (i) => (i ? `  - word ${i}\n` : '- all of it\n'),
  ]) {
    for (const src of [long(make), `::: {lang=seh}\n${long(make)}:::\n`, `{lang=fr}\n${long(make)}`]) {
      assert.ok(widest(src) <= 12000, String(widest(src)));
      readsSame(src);
    }
  }
});

test('findCuts: long stretches of indented, marked and attribute-line paragraphs have places to cut', () => {
  for (const make of [
    (i) => `  word ${i} and more words\n\n`,
    (i) => `   word ${i} [and]{lang=fr} more\n  words\n\n`,
    (i) => `{lang=fr}\nword ${i} and more words\n\n`,
    (i) => `word ${i} and more words\n{.note}\n\n`,
    (i) => `${i} word\n\n{.note}\n\n  more words\n\n`,
    (i) => `    code ${i}\n\nword ${i}\n\n`,
  ]) {
    for (const src of [long(make), `::: {lang=seh}\n${long(make)}:::\n`]) {
      assert.ok(widest(src) <= 12000, `${widest(src)} ${make(0)}`);
      readsSame(src);
    }
  }
});

test('findCuts: a long table has a place to cut at least every 12,000 characters', () => {
  const rows = long((i) => `| word ${i} | [more]{lang=fr} |\n`);
  for (const table of [`| a | b |\n|---|:-:|\n${rows}`, `a | b\n--|--\n${long((i) => `${i} | word\n`)}`]) {
    for (const src of [table, `::: {lang=seh}\n${table}:::\n`, `{lang=ar}\n${table}`]) {
      assert.ok(widest(src) <= 12000, String(widest(src)));
      readsSame(src);
    }
  }
});

test('findCuts: what it does not offer, and when it answers null', () => {
  const context = readContext('', { fwmd: true });
  const lines = (src, at = {}) => findCuts(src, { context, offset: 0, ...at })?.map((c) => c.line);
  assert.deepStrictEqual(lines('- a\n- b\n- c\n'), [2]); // not the last line: a line not yet seen can make it a table
  assert.deepStrictEqual(lines('- a\n- b | c\n--|--\n- d\n- e\n'), [4]); // alone, line 2 would be a table's head
  assert.deepStrictEqual(lines('- a\n\n+ b\n\nc\n\nd\n'), [5]); // line 3 is a list right after a list
  assert.deepStrictEqual(lines('- a\n- b\n\n  {.v}\n- c\n- d\n'), []); // a `{...}` line in the list
  assert.deepStrictEqual(lines('> - a\n> - b\n> - c\n'), []);
  const inside = { list: [] };
  assert.strictEqual(lines('- b\n- c\n\n  {.v}\n- d\n', { offset: 4, inside }), undefined);
  assert.strictEqual(lines('b\n- c\n- d\n', { offset: 4, inside }), undefined);
  assert.strictEqual(lines('# b\n- c\n- d\n', { offset: 4, inside: { table: 2 } }), undefined);
});

// The plugin matches a div's `:::` lines with its own reading of lists, which can see an item where markdown-it
// has none. An indented line below such a marker must be read with it.
test('findCuts: a `:::` after list markers or an open code fence in a list reads the same in pieces', () => {
  sameAtCuts(':::{lang=h}\n- p\na\n  ```\n-\n:::b\n:::\nr\n', true, () => 1, 'lazy line');
  for (const above of ['3)     \n\n', '-\n\n', '* a | b\n--|--\n\n', '* ::: a | b\n--|--\n\n', 'a\n2. b\n\n', '-\tb\n\n']) {
    for (const src of [
      `::: {lang=seh}\n${above}   ::: {lang=""}\n:::\nword\n`,
      `::: {lang=seh}\n${above}   para\n\n   ::: {lang=""}\n:::\nword\n`,
      `::: {lang=seh}\n${above}   - c\n   - d\n\n   ::: {lang=""}\n:::\nword\n`,
      `::: {lang=seh}\n${above}   ::: {lang=""}\n\nmore\n\nmore\n:::\nword\n`,
      `::: {lang=seh}\n${above}    ::: {lang=""}\n\nmore\n\n:::\nword\n\nword\n`,
    ]) {
      sameAtCuts(src, true, () => 1, above);
    }
  }
});

test('sourceRange gives a word its place in the file and says whether it can be typed over', () => {
  const of = (src, word) => {
    for (const run of whole(src).runs) {
      const at = run.text.indexOf(word);
      if (at >= 0) return { run, at, range: runs.sourceRange(run, at, at + word.length) };
    }
    assert.fail(`no run holds ${word}`);
  };
  const check = (src, word, source, replaceable) => {
    const { range } = of(src, word);
    assert.strictEqual(src.slice(range.from, range.to), source, src);
    assert.strictEqual(range.replaceable, replaceable, src);
  };
  check('Some kitaplar here.\n', 'kitaplar', 'kitaplar', true);
  check('Some ki**tap**lar here.\n', 'kitaplar', 'ki**tap**lar', false);
  check('Some ki**tap**lar here.\n', 'tap', 'tap', true);
  check('Some **kitaplar** here.\n', 'kitaplar', 'kitaplar', true);
  check('Some [kita]{.v}plar here.\n', 'kitaplar', 'kita]{.v}plar', false);
  check('Bir g&uuml;n.\n', 'gün', 'g&uuml;n', true);
  check('a\\*b c\n', 'a*b', 'a\\*b', true);
  check('one\r\ntwo\n', 'one\ntwo', 'one\r\ntwo', true);
  check('> one\n> two\n', 'one\ntwo', 'one\n> two', false);
  check('```{.gloss}\n\\tx ndi-buku yao\n```\n', 'yao', 'yao', true);

  // Half of what one reference writes: the whole reference, which is more than was asked for.
  const half = of('x &#x1D11E; y\n', '\u{1D11E}');
  const one = runs.sourceRange(half.run, half.at, half.at + 1);
  assert.strictEqual('x &#x1D11E; y\n'.slice(one.from, one.to), '&#x1D11E;');
  assert.strictEqual(one.replaceable, false);

  const pair = of('x \u{1D11E}y\n', '\u{1D11E}y');
  assert.strictEqual(runs.sourceRange(pair.run, pair.at, pair.at + 3).replaceable, true);
  assert.strictEqual(runs.sourceRange(pair.run, pair.at, pair.at + 1).replaceable, false);
  assert.strictEqual(runs.sourceRange(pair.run, pair.at + 1, pair.at + 3).replaceable, false);

  const unplaced = { text: 'abcdefg', map: [[0, 4, 2, 2], [2, -1, 3, 0], [5, 9, 2, 2]] };
  assert.strictEqual(runs.sourceRange(unplaced, 1, 3), null);
  assert.strictEqual(runs.sourceRange(unplaced, 0, 7), null);
  assert.deepStrictEqual(runs.sourceRange(unplaced, 5, 7), { from: 9, to: 11, replaceable: true });
  for (const [from, to] of [[1, 1], [2, 1], [-1, 1], [5, 9], [9, 10]]) {
    assert.strictEqual(runs.sourceRange(unplaced, from, to), null, `${from}..${to}`);
  }
});
