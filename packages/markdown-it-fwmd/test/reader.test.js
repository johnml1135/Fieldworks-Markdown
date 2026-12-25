// How the source is read: div boundaries, a byte order mark, YAML comments. The fixtures l1-div-*, l1-bom*,
// l1-check-bom* and l1-*yaml-comments hold the same rules for both implementations; these run without Pandoc.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const MarkdownIt = require('markdown-it');
const fwmd = require('../dist/cjs/index.js').default;
const { check } = require('../dist/cjs/index.js');
const { parseFrontMatter, scanKeyboards } = require('../dist/cjs/ws.js');

const fixtures = path.join(__dirname, '../../../fixtures');
const read = (id, file) => fs.readFileSync(path.join(fixtures, id, file), 'utf8');
const render = (src, options = {}) => new MarkdownIt({ html: true, ...options }).use(fwmd).render(src);
const fm = '---\nvernacular: seh\n---\n\n';

// The same elements and text; attribute order and spacing differ between the two writers.
const shape = (html) => html
  .replace(/<([a-z0-9]+)((?:\s+[a-z-]+="[^"]*")*)\s*>/g, (m, tag) => `<${tag}>`)
  .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/>\s+</g, '><').replace(/\n+(?=<\/code>)/g, '').replace(/\n(?=<pre>)/g, '')
  .replace(/<p>[\s\S]*?<\/p>/g, (p) => p.replace(/\n/g, ' '))
  .replace(/(<li>[^<\n]*)\n(?=[^<\n])/g, '$1 ').trim(); // a soft line break reads as a space

// Pandoc re-lays the white space around raw HTML, and the expected files drop comments and processing instructions.
const rawShape = (html) => shape(html.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, '').replace(/\s+/g, ' ').replace(/ ?(<[^>]*>) ?/g, '$1'));

for (const id of fs.readdirSync(fixtures).filter((n) => /^l1-(div|bom|check-bom|check-columns-fence|yaml|check-yaml)/.test(n))) {
  test(`fixture ${id}`, () => {
    const form = id === 'l1-div-html-blocks' || id === 'l1-div-note-in-note' ? rawShape : shape;
    assert.strictEqual(form(render(read(id, 'input.md'))), form(read(id, 'expected.html')));
    if (!id.includes('-check-')) return assert.deepStrictEqual(check(read(id, 'input.md')), []);
    const expected = JSON.parse(read(id, 'expected-errors.json'));
    const actual = check(read(id, 'input.md'));
    assert.strictEqual(actual.length, expected.length);
    expected.forEach((e, i) => { for (const k of Object.keys(e)) assert.strictEqual(actual[i][k], e[k], `${i}.${k}`); });
  });
}

test('a byte order mark changes nothing: render, check, parseFrontMatter, scanKeyboards', () => {
  const src = '---\nfwmd: 2\nvernacular: seh\nwriting-systems:\n  seh:\n    keyboard: nope\n---\n\n[kit]{lang=q}\n';
  for (const body of [src, '[x]{lang=q} [y]{.v}\n', '# Head\n']) {
    assert.strictEqual(render('\uFEFF' + body), render(body));
    assert.deepStrictEqual(check('\uFEFF' + body), check(body));
    assert.deepStrictEqual(parseFrontMatter('\uFEFF' + body), parseFrontMatter(body));
    assert.deepStrictEqual(scanKeyboards(('\uFEFF' + body).split('\n')), scanKeyboards(body.split('\n')));
  }
});

test('YAML comments: ` #` outside quotes only', () => {
  const value = (text) => parseFrontMatter(`---\nk: ${text}\n---\n`).frontMatter.k;
  assert.strictEqual(value('seh # Sena'), 'seh');
  assert.strictEqual(value('seh\t# Sena'), 'seh');
  assert.strictEqual(value('a#b'), 'a#b');
  assert.strictEqual(value('"a # b"'), 'a # b');
  assert.strictEqual(value("'a # b' # c"), 'a # b');
  assert.strictEqual(value('"a \\" # b" # c'), 'a \\" # b');
  assert.strictEqual(value("it's # c"), "it's");
  assert.strictEqual(value('x:"y # c'), 'x:"y');
  assert.strictEqual(value('Smith, "Jr # c'), 'Smith, "Jr');
  assert.deepStrictEqual({ ...value('{a: "x # y", b: z} # c') }, { a: 'x # y', b: 'z' });
  assert.strictEqual(value('!!str "a # b" # c'), 'a # b');
  assert.strictEqual(value("&x !local 'a # b'"), 'a # b');
  assert.strictEqual(value('!!str a # c'), 'a');
  assert.deepStrictEqual({ ...value('{a: &x "x # y"} # c') }, { a: 'x # y' });
});

test('many unclosed openers stay fast and lose no text', () => {
  const n = process.env.CI ? 20000 : 4000; // the full size takes 3 CPU seconds, so only CI runs it
  const sources = {
    nested: Array.from({ length: n }, (_, i) => `::: x\n\nword${i}\n`).join('\n'),
    listItems: Array.from({ length: n }, (_, i) => `- ::: x\n  word${i}\n`).join(''),
    quoted: Array.from({ length: n }, (_, i) => `> ::: x\n> word${i}\n>\n`).join(''),
    shortClosers: '::::: x\n\n'.repeat(n) + Array.from({ length: n }, (_, i) => `:::\n\nword${i}\n`).join('\n'),
  };
  for (const [name, src] of Object.entries(sources)) {
    const start = process.hrtime.bigint();
    const html = render(src);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < n / 4, `${name}: ${Math.round(ms)} ms`);
    assert.strictEqual(html.match(/word\d+/g).length, n, name);
  }
});

test('a very long run of backticks stays fast', () => {
  const start = process.hrtime.bigint();
  render(`::: x\n\n${'`'.repeat(160000)} a\`\n`);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 5000, `${Math.round(ms)} ms`);
});

test('with html: false a commented-out opener still opens nothing', () => {
  const html = (src) => render(src, { html: false });
  // also in a div that comes after another one, or in a quote/comment after an earlier HTML block
  assert.doesNotMatch(html('::: a\n<!--\n-->\n:::\n\n::: b\n<!--\n::: hidden\n-->\n:::\n'), /class="hidden"/);
  assert.doesNotMatch(html('::: a\n<!--\n-->\n\n> <!--\n> ::: hidden\n> -->\n:::\n'), /class="hidden"/);
  for (const src of [
    '<!--\n::: hidden\n-->\n',
    'p\n<!--\n\n::: hidden\n-->\n',
    '<pre>\n::: hidden\n</pre>\n',
    '> <?x\n> ::: hidden\n> ?>\n',
    '<!--\n-->\n\n> <!--\n> ::: hidden\n> -->\n',
    '<!--\n::: a\n-->\n\n> <!--\n> ::: hidden\n> -->\n',
    '<!--\n-->\n<!--\n> ::: hidden\n-->\n',
    '<!--\n-->\n<!--\n- ::: hidden\n-->\n',
    '> <!--\n> a\n> -->\n\n> <!--\n> ::: hidden\n> -->\n',
  ]) {
    assert.doesNotMatch(html(src), /<div/);
    assert.match(html(src), /::: hidden/);
  }
  assert.match(html('<!--\nno div\n```\ncode\n```\n-->\n'), /<code>/); // no opener: read as before
});

test('openers past maxNesting stay text, so nothing is dropped', () => {
  const src = fm + '::: x\n\n'.repeat(200) + 'the end\n';
  for (const maxNesting of [20, 100]) assert.match(render(src, { maxNesting }), /the end/);
});

test('a lone tag line after a table starts an HTML block instead of becoming a table row', () => {
  const { findCuts, readBlock, readContext } = require('../dist/cjs/runs.js');
  const htmlOff = (src) => render(src, { html: false });

  // After a table header or body row, a lone Type 7 tag ends the table so a following ::: is inside the HTML block.
  for (const src of [
    '| a |\n| - |\n<span>\n::: note\nhi\n:::\n',
    '| a |\n| - |\n| 1 |\n<span>\n::: note\nhi\n:::\n',
    '| a |\n| - |\n<span class="x">\n::: note\nhi\n:::\n',
    '| a |\n| - |\n<span/>\n::: note\nhi\n:::\n',
    '| a |\n| - |\n</span>\n::: note\nhi\n:::\n',
    '::: outer\n| a |\n| - |\n<span>\n::: note\nhi\n:::\n',
    '- | a |\n  | - |\n  <span>\n  ::: note\n  hi\n  :::\n',
    '> | a |\n> | - |\n> <span>\n> ::: note\n> hi\n> :::\n',
  ]) {
    assert.doesNotMatch(render(src), /class="note"/, `html:true ${JSON.stringify(src)}`);
    assert.doesNotMatch(render(src), /<td>(?:&lt;)?\/?span/, `html:true td ${JSON.stringify(src)}`);
    assert.doesNotMatch(htmlOff(src), /class="note"/, `html:false ${JSON.stringify(src)}`);
    assert.doesNotMatch(htmlOff(src), /<td>(?:&lt;)?\/?span/, `html:false td ${JSON.stringify(src)}`);
  }

  // With html: true, a lone tag without any ::: opener also ends the table.
  const plainTableTag = '| a |\n| - |\n<span>\nhello\n';
  assert.doesNotMatch(render(plainTableTag), /<td>/);
  assert.match(render(plainTableTag), /<\/table>\n<span>\nhello\n/);
  // With html: false and no ::: opener, hiddenOpenersRule leaves the block alone.
  assert.match(htmlOff(plainTableTag), /<td>&lt;span&gt;<\/td>/);

  // Non-lone tags, pipes, and 4-space indented lines still follow ordinary table/code rules.
  for (const src of [
    '| a |\n| - |\n<span>text\n',
    '| a | b |\n| - | - |\n<span> | b\n',
    '| a |\n| - |\n<span></span>\n',
  ]) {
    assert.match(render(src), /<td>/, `stays row: ${JSON.stringify(src)}`);
  }
  assert.match(render('| a |\n| - |\n    <span>\n::: note\nhi\n:::\n'), /<pre><code>&lt;span&gt;/);

  // CommonMark 0.31.2 Type 7 non-interruption: a lone tag MUST NOT interrupt a paragraph.
  assert.match(render('para\n<span>\n::: note\nhi\n:::\n'), /<p>para\n<span><\/p>\n<div class="note">/);
  assert.match(htmlOff('para\n<span>\n::: note\nhi\n:::\n'), /<p>para\n&lt;span&gt;<\/p>\n<div class="note">/);

  // Thematic breaks already match Pandoc 3.14 for both html: true and html: false.
  for (const rule of ['***', '---', '___']) {
    assert.doesNotMatch(render(`${rule}\n<span>\n::: note\nhi\n:::\n`), /class="note"/);
    assert.doesNotMatch(htmlOff(`${rule}\n<span>\n::: note\nhi\n:::\n`), /class="note"/);
  }

  // findCuts() and readBlock() agree with full-document parsing: no cut on <span> or ::: note.
  const inDiv = '::: {lang=ar}\n| a | b |\n| - | - |\n| 1 | 2 |\n<span>\n::: note\nhi\n:::\n';
  const ctx = readContext('', { fwmd: true });
  const cuts = findCuts(inDiv, { context: ctx, offset: 0, line: 1, divs: [] });
  assert.ok(cuts && cuts.length === 1 && cuts[0].inside && cuts[0].inside.table === 2);
  const piece = inDiv.slice(cuts[0].offset);
  const res = readBlock(piece, { context: ctx, offset: cuts[0].offset, line: cuts[0].line, divs: cuts[0].divs, inside: cuts[0].inside });
  assert.strictEqual(res.runs.some((r) => r.text.includes('hi')), false);
  assert.strictEqual(res.runs.some((r) => r.text.includes('note')), false);
});
