const test = require('node:test');
const assert = require('node:assert');
const MarkdownIt = require('markdown-it');

function runPluginSuite(label, load) {
  const render = async (src, opts = { html: true }) => {
    const mod = await load();
    const fwmd = mod.default || mod;
    return new MarkdownIt(opts).use(fwmd).render(src);
  };

  test(`${label}: fwmd: 1 dual fonts, ws overrides, RTL direction, and explicit dir override`, async () => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      'writing-systems:',
      '  seh:',
      '    font: Custom Seh',
      '    direction: ltr',
      '  ar:',
      '    direction: rtl',
      '---',
      '',
      '[ndapalita]{.v} and [gloss]{.a} and [مرحبا]{lang=ar} and [override]{lang=ar dir=ltr}.',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /<span lang="seh" dir="ltr" style="font-family: 'Custom Seh'">ndapalita<\/span>/);
    assert.match(html, /<span lang="en" dir="ltr" style="font-family: 'Charis SIL'">gloss<\/span>/);
    assert.match(html, /<span lang="ar" dir="rtl" style="font-family: 'Scheherazade New'">مرحبا<\/span>/);
    assert.match(html, /<span lang="ar" dir="ltr" style="font-family: 'Scheherazade New'">override<\/span>/);
  });

  test(`${label}: strips quotes, backslashes, semicolons, angle brackets and controls from font names (spans and glosses)`, async () => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      'writing-systems:',
      '  seh:',
      "    font: O'Reilly\\Serif",
      '  en:',
      "    font: \"A&B<C>'D\\E\"",
      '---',
      '',
      '[word]{.v style="color: red"}',
      '',
      '```{.gloss}',
      '\\tx-seh  palit',
      '\\mb-seh  palit',
      '\\ge-en   buy',
      '```',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /style="font-family: 'OReillySerif'; color: red"/);
    assert.match(html, /<td lang="seh" dir="ltr" style="font-family: 'OReillySerif'">palit<\/td>/);
    assert.match(html, /<td lang="en" dir="ltr" style="font-family: 'ABCDE'">buy<\/td>/);
  });

  test(`${label}: a hostile font name can only set font-family`, async () => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'writing-systems:',
      '  seh:',
      '    font: "x\'; background: url(y); color: red; \\\\ <b>"',
      '---',
      '',
      '[w]{lang=seh}',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /style="font-family: 'x background: url\(y\) color: red  b'"/);
    assert.doesNotMatch(html, /style="[^"]*[;<>\\]/);
  });

  test(`${label}: renders full gloss table with tx/mb/ge/ps/lt/ft/nt, ext attrs, and invalid tier tag`, async () => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      '---',
      '',
      '```{.gloss #ex-1 custom-style=Example aria-label="Gloss 1" data-keep=yes}',
      '\\tx-seh  ndapalita   mwana',
      '\\mb-seh  nda- pa- lit -a   mw=ana',
      '\\ge-en   1SG- PST- buy -FV  CL1=child',
      '\\ps-en   pro- tam- v   -suf n=n',
      '\\lt      I bought child',
      '\\ft-en   I bought the child.',
      '\\nt-a_b  Bad tag note',
      '```',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /<div class="example" id="ex-1" aria-label="Gloss 1" data-custom-style="Example" data-keep="yes">/);
    assert.match(html, /<span class="example-number">\(1\)<\/span>/);
    assert.match(html, /<tr class="tx"><td colspan="4" lang="seh" dir="ltr" style="font-family: 'Charis SIL'">ndapalita<\/td><td colspan="2" lang="seh" dir="ltr" style="font-family: 'Charis SIL'">mwana<\/td><\/tr>/);
    assert.match(html, /<tr class="mb"><td[^>]*>nda-<\/td>/);
    assert.match(html, /<tr class="ge"><td[^>]*>1SG-<\/td>/);
    assert.match(html, /<tr class="ps"><td[^>]*>pro-<\/td>/);
    assert.match(html, /<tr class="lt"><td colspan="6" lang="en" dir="ltr" style="font-family: 'Charis SIL'">I bought child<\/td><\/tr>/);
    assert.match(html, /<tr class="ft"><td colspan="6" lang="en" dir="ltr" style="font-family: 'Charis SIL'">I bought the child\.<\/td><\/tr>/);
    assert.match(html, /<tr class="nt"><td colspan="6">Bad tag note<\/td><\/tr>/);
  });

  test(`${label}: renders separator-only \\mb token with a cell (never 0 morph cells) and tx-only gloss`, async () => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      '---',
      '',
      '```{.gloss}',
      '\\tx  foo',
      '\\mb  ---',
      '\\ge  ---',
      '\\ft  Dash.',
      '```',
      '',
      '```{.gloss}',
      '\\tx  bar',
      '\\ft  Plain.',
      '```',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /<tr class="tx"><td lang="seh"[^>]*>foo<\/td><\/tr>/);
    assert.match(html, /<tr class="mb"><td lang="seh"[^>]*>---<\/td><\/tr>/);
    assert.match(html, /<tr class="ge"><td lang="en"[^>]*>---<\/td><\/tr>/);
    assert.match(html, /<tr class="ft"><td lang="en"[^>]*>Dash\.<\/td><\/tr>/);
    assert.match(html, /<tr class="tx"><td lang="seh"[^>]*>bar<\/td><\/tr>/);
  });

  test(`${label}: .example groups, invalid glosses, numbering, cross-references, and >26 letters`, async () => {
    const members = Array.from({ length: 27 }, (_, i) => {
      const id = i === 26 ? ' #ex-aa' : '';
      return `\`\`\`{.gloss${id}}\n\\tx-seh w${i}\n\`\`\``;
    }).join('\n\n');
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      '---',
      '',
      '```{.gloss #ex-bad custom=1}',
      'bad line',
      '```',
      '',
      '::: {.example #ex-all-bad}',
      '```{.gloss}',
      '\\ft-en no tx',
      '```',
      ':::',
      '',
      '::: {.example #ex-empty}',
      'Just text.',
      ':::',
      '',
      '::: {.example #ex-grp}',
      '```{.gloss #ex-a}',
      '\\tx-seh  palit',
      '```',
      '',
      '```{.gloss}',
      '\\ft-en invalid member',
      '```',
      '',
      '```{.gloss #ex-b}',
      '\\tx-seh  mwana',
      '```',
      ':::',
      '',
      '::: {.example #ex-big}',
      members,
      ':::',
      '',
      'See [(0)](#ex-grp), [(0)](#ex-a), [(0)](#ex-b), [(0)](#ex-aa), and [(0)](#unknown).',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /<pre class="gloss-invalid" id="ex-bad" data-custom="1"><code>bad line<\/code><\/pre>/);
    assert.match(html, /<div class="example" id="ex-all-bad">\n<pre class="gloss-invalid">/);
    assert.match(html, /<div class="example" id="ex-grp">\n<span class="example-number">\(1\)<\/span>/);
    assert.match(html, /<div class="example-member" id="ex-a">\n<span class="example-letter">a\.<\/span>/);
    assert.match(html, /<div class="example-member" id="ex-b">\n<span class="example-letter">b\.<\/span>/);
    assert.match(html, /<span class="example-letter">aa\.<\/span>/);
    assert.match(html, /See <a href="#ex-grp">\(1\)<\/a>, <a href="#ex-a">\(1a\)<\/a>, <a href="#ex-b">\(1b\)<\/a>, <a href="#ex-aa">\(2aa\)<\/a>, and <a href="#unknown">\(0\)<\/a>\./);
  });

  test(`${label}: fenced divs, custom attributes, spans, links, images, and malformed attrs`, async () => {
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      '---',
      '',
      '::: {.outer #d1 custom="two words"}',
      '::: inner',
      '[x]{.v .extra} [y]{.a} [z]{.v .a} [w]{.v lang=en} [bad]{lang=a_b} [unk]{lang=x-unk}',
      ':::',
      ':::',
      '',
      '::: unclosed',
      '',
      '    ::: indented',
      '',
      'Link [palit](/lexicon/palit){guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d} and ![pic](a.png){custom=ok}.',
      '',
      'Malformed [text]{lang=q q} and [link](u){x=} stay literal.',
      '',
    ].join('\n');
    const html = await render(src);
    assert.match(html, /<div class="outer" id="d1" data-custom="two words">/);
    assert.match(html, /<div class="inner">/);
    assert.match(html, /<span class="extra" lang="seh" dir="ltr" style="font-family: 'Charis SIL'">x<\/span>/);
    assert.match(html, /<span class="a">y<\/span>/);
    assert.match(html, /<span class="v a">z<\/span>/);
    assert.match(html, /<span class="v" lang="en">w<\/span>/);
    assert.match(html, /<span lang="a_b">bad<\/span>/);
    assert.match(html, /<span lang="x-unk">unk<\/span>/);
    assert.match(html, /<div class="unclosed">/); // no closer: runs to the end
    assert.match(html, /<pre><code>::: indented\n<\/code><\/pre>/);
    assert.match(html, /<a href="\/lexicon\/palit" data-guid="7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d">palit<\/a>/);
    assert.match(html, /<img src="a\.png" alt="pic" data-custom="ok">/);
    assert.match(html, /\[text\]\{lang=q q\}/);
    assert.match(html, /<a href="u">link<\/a>\{x=\}/);
  });

  test(`${label}: non-fwmd front matter and plain markdown passthrough + readMeta`, async () => {
    const mod = await load();
    assert.deepStrictEqual(mod.readMeta(null), { ws: {}, offset: 0 });
    assert.deepStrictEqual(mod.readMeta({ fwmd: '', vernacular: { nested: 'x' } }, 4), {
      ws: {}, offset: 4, vernacular: undefined, analysis: undefined, version: undefined,
    });
    assert.match(await render('# Plain heading\n\nSome *text*.\n'), /<h1>Plain heading<\/h1>/);
    assert.match(await render('---\nfwmd: 2\n---\n\nHello.\n'), /^<p>Hello\.<\/p>\n$/);
  });
}

runPluginSuite('cjs', () => require('markdown-it-fwmd'));
runPluginSuite('esm', () => import('markdown-it-fwmd'));

test('a } inside a quoted value does not end the block after a link or a span, and two blocks both count', () => {
  const mod = require('markdown-it-fwmd');
  const md = new MarkdownIt().use(mod.default || mod);
  assert.equal(md.render('[w](u){k="a } b"}{.c}\n'), '<p><a href="u" data-k="a } b" class="c">w</a></p>\n');
  assert.equal(md.render('[w]{k="a } b"} x\n'), '<p><span data-k="a } b">w</span> x</p>\n');
});

test('footnotes: labels do not reach the HTML, and hostile input takes about linear time', () => {
  const { default: fwmd, check } = require('markdown-it-fwmd');
  const md = new MarkdownIt({ html: false }).use(fwmd);
  const html = md.render('x[^<b>"]\n\n[^<b>"]: <script>\n');
  assert.ok(!html.includes('<b>') && !html.includes('<script>') && html.includes('href="#fn1"'), html);
  const n = 20000;
  for (const src of [
    '[^'.repeat(n), `${'[^a]: '.repeat(n)}x\n\nz[^a]\n`, `${'> [^a]: - '.repeat(n)}x\n`,
    Array.from({ length: n / 4 }, (_, i) => `x[^${i}]\n\n[^${i}]: see [^${i + 1}] [^0]\n`).join('\n'),
    `${'[^a] '.repeat(n)}\n\n[^a]: ${'word '.repeat(n)}\n`,
  ]) {
    const start = Date.now();
    const out = md.render(src);
    check(src);
    assert.ok(Date.now() - start < 10000, src.slice(0, 40));
    assert.ok(out.length < 100 * src.length + 1e6, String(out.length));
  }
});

// Tabs before, in and after a definition: none of it may leak into the note.
const TABBED = [
  '- item[^1]\n\n\t[^1]: text here\n',
  'x[^1]\n\n-\t[^1]: text here\n',
  'x[^1]\n\n1.\t[^1]: text here\n',
  'x[^1]\n\n>\t-\t[^1]: text here\n',
  'x[^2]\n\n[^1]: body\n\n\t[^2]: text here\n',
  '- a\n\t- b[^1]\n\n\t\t[^1]: text here\n',
  'x[^ab\t]\n\n[^ab\t]: text here\n',
  'x[^a]\n\n>\t[^a]: text here\n',
  'x[^a]\n\n[^a]:\ttext here\n',
  'x[^a]\n\n[^a]:\t- text here\n',
  'x[^a]\n\n[^a]:\t> text here\n',
];
// The first block of a note after a tab: as Pandoc reads it, code keeps the columns past the fourth.
const CODE_FIRST = [
  ['x[^a]\n\n[^a]:\t\tcode\n', '<pre><code>   code\n</code></pre>'],
  ['x[^a]\n\n[^a]: \tcode\n', '<p>code'],
  ['x[^a]\n\n[^a]:      code\n', '<pre><code>  code\n</code></pre>'],
  ['- i[^a]\n\n\t[^a]:\t\tcode\n', '<pre><code>   code\n</code></pre>'],
  ['x[^a]\n\n-\t[^a]:\t\tcode\n', '<pre><code>   code\n</code></pre>'],
  ['x[^a]\n\n> [^a]:\t\tcode\n', '<pre><code> code\n</code></pre>'],
];

test('footnotes: tabs do not leak the label into the note, and positions stay exact', async () => {
  const fwmd = require('../dist/cjs/index.js').default;
  const { readBlock, readContext } = await import('../dist/esm/runs.js');
  for (const src of TABBED) {
    const html = new MarkdownIt({ html: true }).use(fwmd).render(src);
    const note = html.slice(html.indexOf('<li id="fn1">'), html.indexOf('footnote-back'));
    assert.match(note, />\s*text here/, JSON.stringify(src));
    assert.doesNotMatch(note.replace(/<[^>]*>/g, ''), /\]|:/, JSON.stringify(src));
    const { runs } = readBlock(src, { context: readContext(src, { fwmd: true }), offset: 0 });
    for (const run of runs) assert.strictEqual(src.slice(run.from, run.to), run.text, JSON.stringify(src));
    assert.ok(runs.some((run) => run.text === 'text here'), JSON.stringify([src, runs.map((r) => r.text)]));
    assert.ok(!runs.some((run) => /\]|:/.test(run.text)), JSON.stringify([src, runs.map((r) => r.text)]));
  }
  for (const [src, code] of CODE_FIRST) {
    const html = new MarkdownIt({ html: true }).use(fwmd).render(src);
    assert.ok(html.includes(code), JSON.stringify([src, html]));
  }
});

test('footnotes: copies of a note are bounded by what they write, not only by its text', () => {
  const fwmd = require('../dist/cjs/index.js').default;
  const long = 'v'.repeat(50000);
  for (const note of [`[x][r]\n\n[r]: ${long}`, `::: {k=${long}}\n    :::`, `\`\`\` ${long}`]) {
    const src = `${'[^a]'.repeat(12000)}\n\n[^a]: ${note}\n`;
    const html = new MarkdownIt({ html: true }).use(fwmd).render(src);
    assert.ok(html.length < 40 * src.length, `${note.slice(0, 12)}: ${src.length} gives ${html.length}`);
  }
});

test('footnotes: composed and decomposed labels match, also between pieces', async () => {
  const fwmd = require('../dist/cjs/index.js').default;
  const { normalizeLabel, readBlock, readContext, readDefinitions } = await import('../dist/esm/runs.js');
  const nfc = '\u00e9';
  const nfd = 'e\u0301';
  for (const [used, defined] of [[nfc, nfd], [nfd, nfc], [nfd.toUpperCase(), nfc]]) {
    const src = `w[^${used}]\n\n[^${defined}]: note\n`;
    assert.match(new MarkdownIt().use(fwmd).render(src), /<li id="fn1">\s*<p>note/, JSON.stringify(src));
    assert.strictEqual(normalizeLabel(`^${used}`), normalizeLabel(`^${defined}`));
    const context = readContext(src, { fwmd: true });
    const at = src.indexOf('[^', 3);
    const definitions = readDefinitions(src.slice(at), { context, offset: at });
    assert.deepStrictEqual(definitions, [normalizeLabel(`^${used}`)]);
    const piece = readBlock(src.slice(0, at), { context, offset: 0, definitions: [`^${defined}`] });
    assert.deepStrictEqual(piece.runs.map((r) => r.text), ['w']);
  }
});

test('footnotes: a list nested in the item of a definition is not part of the note', () => {
  const fwmd = require('../dist/cjs/index.js').default;
  for (const src of ['- i[^a]\n\n-   [^a]: text\n    - sub\n', '- i[^a]\n\n-\t[^a]: text\n\t- sub\n']) {
    const html = new MarkdownIt().use(fwmd).render(src);
    assert.match(html, /<ul>\s*<li>sub<\/li>\s*<\/ul>/, JSON.stringify([src, html]));
    assert.match(html, /<p>text<a href="#fnref1"/, JSON.stringify([src, html]));
  }
});

test('of two ids in one {...} the first wins and of two values of a key the later, in a div as in a span', () => {
  const md = new (require('markdown-it'))().use(require('../dist/cjs/index.js').default || require('../dist/cjs/index.js'));
  assert.match(md.render('::: {#a #b lang=fr lang=en}\ntexte\n:::\n'), /<div id="a" lang="en"/);
  assert.match(md.render('::: {#a}{id=b}\ntexte\n:::\n'), /<div id="a"/);
  assert.match(md.render('[texte]{#a #b lang=fr lang=en}\n'), /<span id="a" lang="en"/);
});
