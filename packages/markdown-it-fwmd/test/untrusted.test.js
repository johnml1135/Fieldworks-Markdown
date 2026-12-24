// What `{...}` in an untrusted or unusual document can do: which names it takes, that none breaks out of its tag,
// and that reading stays about linear.
const test = require('node:test');
const assert = require('node:assert');
const MarkdownIt = require('markdown-it');
const { JSDOM } = require('jsdom');

const fwmd = require('..');
const { readBlock } = require('markdown-it-fwmd/runs');

const md = new MarkdownIt({ html: false }).use(fwmd.default || fwmd);
const HEAD = '---\nfwmd: 1\n---\n\n';
const body = (src) => new JSDOM(`<body>${md.render(HEAD + src)}`).window.document.body;
const elements = (dom) => [...dom.querySelectorAll('*')];

const PAYLOAD = '{><img/src/onerror=alert(1)}';
const POSITIONS = {
  span: `[a]${PAYLOAD}`,
  'mid-text': `a ${PAYLOAD} b`,
  word: `a${PAYLOAD}`,
  heading: `# t ${PAYLOAD}`,
  'line above a paragraph': `${PAYLOAD}\n\ntext`,
  'line above a list': `${PAYLOAD}\n- one`,
  link: `[a](u)${PAYLOAD}`,
  div: `::: ${PAYLOAD}\ntext\n:::`,
  'line above a table': `${PAYLOAD}\n\n| a |\n|---|\n| b |`,
  'table cell': `| a |\n|---|\n| b ${PAYLOAD} |`,
  fence: `\`\`\` ${PAYLOAD}\ncode\n\`\`\``,
  gloss: '```{.gloss ><img/src/onerror=alert(1)}\n\\tx a\n\\gl b\n```',
  'gloss with a good class first': '``` {.gloss x ><img/src/onerror=alert(1)}\n\\tx a\n\\gl b\n```',
  'line above a gloss': `${PAYLOAD}\n\`\`\`gloss\n\\tx a\n\\gl b\n\`\`\``,
};

for (const [name, src] of Object.entries(POSITIONS)) {
  test(`no name breaks out of its tag: ${name}`, () => {
    for (const el of elements(body(src))) {
      assert.ok(!['img', 'script'].includes(el.localName), el.outerHTML);
      for (const { name: attr } of el.attributes) assert.ok(!attr.startsWith('on') && /^[\p{L}\p{M}\p{N}_:.-]+$/u.test(attr), el.outerHTML);
    }
  });
}

// each as Pandoc 3.14 reads `[t]{...}` with commonmark_x
test('takes the names Pandoc takes', () => {
  const taken = ['.a', '#a', '.-a', '.1', '.é', '.தமிழ்', '#தமிழ்-1', '#a.b', '#a:b', '.a .b', '.a\t.b', ' .a ', 'k=v', '_k=v', ':k=v', 'k.1-2=v', 'k=""', 'k="<>"', 'k=தமிழ்'];
  for (const inside of taken) assert.ok(body(`[t]{${inside}}`).querySelector('span'), inside);
  const kept = ['{t}', '.', '..', '.a,', '.a, .b', '1=2', 'x>=1', 'n>=2', '.a/b', '.a.b', '.a#b', '#a#b', '.a:b', 'é=v', 'தமிழ்=v', '.a\u200D', '.a©', 'k="v".c', 'k= v', 'k =v', "k=a'b", 'k=a`b', 'k=a<b', '', '.a >'];
  for (const inside of kept) {
    const out = body(`a [t]{${inside}} b`);
    assert.ok(!out.querySelector('span[class], span[id]'), inside);
    assert.ok(out.textContent.includes('{'), inside);
  }
  for (const src of ['raw {{...}}). Crops', 'a {..} b', 'a {.a,b} b', 'a {1=2} b', 'a {x>=1} b', 'word{.a/b}']) {
    assert.strictEqual(body(src).textContent.trim(), src);
  }
});

test('writes onclick as data-onclick on a block and keeps a link its own href', () => {
  for (const src of ['# t {onclick=x}', '{onclick=x}\n\ntext']) {
    const el = body(src).firstElementChild;
    assert.strictEqual(el.getAttribute('data-onclick'), 'x', el.outerHTML);
    assert.ok(!el.hasAttribute('onclick'), el.outerHTML);
  }
  const link = body('[a](u){href=javascript:alert(1)}').querySelector('a');
  assert.strictEqual(link.getAttribute('href'), 'u');
});

test('takes a line with very many classes', () => {
  const src = `{${'.a '.repeat(200000)}}\n\ntext`;
  assert.match(md.render(HEAD + src), /<p class="a">/);
  assert.doesNotThrow(() => fwmd.check(HEAD + src));
});

// Quadratic reading would take 64 times as long for 8 times the text; linear takes about 8.
test('reads hostile lines in about linear time', () => {
  const lines = {
    'open braces': (n) => `x ${'{'.repeat(n)}`,
    'unclosed values': (n) => `x ${'{a="'.repeat(n)}`,
    'unclosed keys': (n) => `x ${'{a '.repeat(n)}`,
    'brackets and braces': (n) => `x ${']{'.repeat(n)}`,
    'a fence that does not end in its blocks': (n) => `\`\`\` ${'{.x}'.repeat(n)}y}\ncode\n\`\`\``,
    'a heading that does not end in its blocks': (n) => `# t ${'{.x}'.repeat(n)}y}`,
    'a run of #': (n) => `${'#'.repeat(n)} x{.c}`,
    'a long word before punctuation': (n) => `${'a'.repeat(n)}!b {.c}`,
    'many blocks in one paragraph': (n) => '[word]{lang=fr} and '.repeat(n),
    'many quoted blocks in one paragraph': (n) => '[word]{lang=fr style="a b"} and '.repeat(n),
    'many blocks and code spans': (n) => '`c` [word]{lang=fr} '.repeat(n),
    'unclosed links': (n) => '[a]('.repeat(n),
    'unclosed links with braces': (n) => '[a]({'.repeat(n),
    'unclosed pictures': (n) => '![a]('.repeat(n),
    'links closed all at the end': (n) => `${'[a]('.repeat(n)}${')'.repeat(n)}`,
  };
  const readers = {
    render: (text) => md.render(text),
    check: (text) => fwmd.check(text),
    runs: (text) => readBlock(text, { context: {}, offset: 0, divs: [], definitions: new Set(), line: 1 }),
  };
  const time = (read, text) => {
    const from = process.hrtime.bigint();
    read(text);
    return Number(process.hrtime.bigint() - from) / 1e6;
  };
  for (const [name, line] of Object.entries(lines)) {
    for (const [reader, read] of Object.entries(readers)) {
      const small = time(read, HEAD + line(2000));
      const large = time(read, HEAD + line(16000));
      assert.ok(large < 24 * Math.max(small, 10), `${reader}, ${name}: ${small.toFixed(0)} ms, then ${large.toFixed(0)} ms`);
    }
  }
});

// An escaped `{` is text, so the block after its `}` marks that `}`. Each runs in a process of its own with limits: a
// reader that loops fails here instead of taking the test run with it.
const READ_ONE = `
  const fwmd = require(process.argv[1]);
  const { readBlock, readContext } = require(process.argv[1] + '/dist/cjs/runs.js');
  const src = process.argv[2];
  const md = new (require('markdown-it'))().use(fwmd.default);
  const { runs, diagnostics } = readBlock(src, { context: readContext(src, { fwmd: true }), offset: 0 });
  const found = (list) => list.map((d) => d.code + ' ' + d.line + ':' + d.column);
  console.log(JSON.stringify([md.render(src), found(fwmd.check(src)), runs.map((r) => r.text), found(diagnostics)]));
`;
const readOne = (src) => {
  const args = ['--max-old-space-size=300', '-e', READ_ONE, require('node:path').join(__dirname, '..'), src];
  const child = require('node:child_process').spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 20000, cwd: __dirname });
  assert.strictEqual(child.status, 0, `${JSON.stringify(src)}: ${child.signal || child.stderr.slice(-400)}`);
  return JSON.parse(child.stdout);
};
const NO_V = 'fwmd.lang.no-vernacular';
const V = '<span class="v">}</span>';
const TA = '<span lang="ta" dir="ltr" style="font-family: \'Noto Serif Tamil\'">}</span>';

for (const [name, src, html, column, texts] of [
  ['two blocks', 'a \\{.v}{.v}', `<p>a {.v${V}</p>\n`, 9, ['a {.v}']],
  ['two lang blocks', 'a \\{lang=ta}{lang=ta}', `<p>a {lang=ta${TA}</p>\n`, 0, ['a {lang=ta', '}']],
  ['three blocks', 'a \\{.v}{.v}{.v}', `<p>a {.v${V}</p>\n`, 9, ['a {.v}']],
  ['in a heading', '# h \\{.v}{.v}', `<h1>h {.v${V}</h1>\n`, 11, ['h {.v}']],
  ['in a link text', '[a \\{.v}{.v}](u)', `<p><a href="u">a {.v${V}</a></p>\n`, 10, ['a {.v}']],
  ['in a table cell', '| a \\{.v}{.v} |\n|---|', `<table>\n<thead>\n<tr>\n<th>a {.v${V}</th>\n</tr>\n</thead>\n</table>\n`, 11, ['a {.v}']],
]) {
  test(`an escaped brace before a block, ${name}`, () => {
    const found = column ? [`${NO_V} 1:${column}`] : [];
    assert.deepStrictEqual(readOne(src), [html, found, texts, found]);
  });
}

test('an escaped brace before a block, in a gloss line', () => {
  const [html, found] = readOne('```gloss\n\\tx-seh a \\{.v}{.v}\n\\ft-en b\n```');
  assert.match(html, />\\\{\.v\}\{\.v\}<\/td>/);
  assert.deepStrictEqual(found, []);
});

// Only a `{` opens a block: what follows one was read as another block when it ended like one, and was lost.
for (const [src, html] of [
  ['[w]{.a}x.b}', '<p><span class="a">w</span>x.b}</p>\n'],
  ['w{.a}x.b}', '<p><span class="a">w</span>x.b}</p>\n'],
  ['`c`x.b}', '<p><code>c</code>x.b}</p>\n'],
  ['[l](u)x.b}', '<p><a href="u">l</a>x.b}</p>\n'],
]) {
  test(`text after a block stays text: ${src}`, () => assert.strictEqual(readOne(src)[0], html));
}

// Pandoc takes a class word with a `]{` or `){` that opens no block, and so does the div (#179).
for (const word of ['a]{b', 'a){b', 'a]{']) {
  test(`a div whose class word is ${word}`, () => {
    assert.strictEqual(md.render(`::: ${word}\n\nin\n\n:::\n`), `<div class="${word}">\n<p>in</p>\n</div>\n`);
  });
}
