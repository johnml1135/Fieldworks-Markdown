// Differential soundness and fast-skip tests for canSkipFindCuts() and updateCuts().
const test = require('node:test');
const assert = require('node:assert');
const { canSkipFindCuts, findCuts, updateCuts } = require('../dist/cjs/runs.js');

const words = (i) => `kitabu${i % 97} changu${i % 89} nyumba${i % 83} mtoto${i % 79}`;

function fill(line, size, between = '\n') {
  const out = [];
  for (let i = 0, n = 0; n < size; i++) {
    const made = line(i);
    out.push(made);
    n += made.length + between.length;
  }
  return out.join(between);
}

const editAt = (text, at, del, ins) => `${text.slice(0, at)}${ins}${text.slice(at + del)}`;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function checkDifferential(prevText, nextText, fwmd, label, divs = [], offset = 0, bodyStart = 0, inside = undefined) {
  const context = { fwmd, bodyStart };
  const at = { context, offset, line: 1, divs, ...(inside ? { inside } : {}) };
  const prevCuts = findCuts(prevText, at);
  const freshCuts = findCuts(nextText, at);
  if (prevCuts !== null && prevCuts.length === 0) {
    const updated = updateCuts(prevText, prevCuts, nextText, at);
    assert.deepStrictEqual(updated, freshCuts, `${label}: updateCuts != findCuts`);
    const skipped = canSkipFindCuts(prevText, nextText, { offset, bodyStart });
    if (skipped) {
      assert.deepStrictEqual(freshCuts, [], `${label}: FALSE SKIP`);
    }
    return { skipped, cutsLen: freshCuts ? freshCuts.length : -1 };
  }
  if (prevCuts !== null) {
    const updated = updateCuts(prevText, prevCuts, nextText, at);
    assert.deepStrictEqual(updated, freshCuts, `${label}: non-empty prevCuts delegation`);
  }
  return { skipped: false, cutsLen: freshCuts ? freshCuts.length : -1 };
}

test('canSkipFindCuts skips plain prose edits on uncuttable runs', () => {
  const shapes = [
    ['paragraph', `${fill(words, 20_000)}\n`],
    ['quote', `${fill((i) => `> ${words(i)}`, 20_000)}\n`],
    ['list with {.note}', `${fill((i) => (i === 120 ? `- ${words(i)}\n\n  {.note}\n` : `- ${words(i)}`), 20_000)}\n`],
    ['numbered lines', `${fill((i) => `${i + 1} ${words(i)}`, 20_000)}\n`],
    ['::: div paragraph', `::: {lang=seh}\n${fill(words, 20_000)}\n:::\n`],
  ];
  const edits = ['a', ' ', 'Z', '9', ',', ';', '.', 'é'];
  for (const [name, text] of shapes) {
    for (const fwmd of [true, false]) {
      if (name.includes('{.note}') && !fwmd) continue;
      const context = { fwmd, bodyStart: 0 };
      const at = { context, offset: 0, line: 1, divs: [] };
      const first = findCuts(text, at);
      assert.deepStrictEqual(first, [], `${name} (fwmd=${fwmd}) should be uncuttable`);
      let cur = text;
      for (let i = 0; i < edits.length; i++) {
        const pos = cur.indexOf('changu', cur.length >> 1) + 3 + i;
        const next = editAt(cur, pos, 0, edits[i]);
        assert.strictEqual(canSkipFindCuts(cur, next), true, `${name} (fwmd=${fwmd}) edit ${JSON.stringify(edits[i])}`);
        assert.deepStrictEqual(updateCuts(cur, [], next, at), []);
        assert.deepStrictEqual(findCuts(next, at), []);
        cur = next;
      }
    }
  }
});

test('canSkipFindCuts rejects unsafe edits, control chars, non-ASCII spaces, and syntax edges', () => {
  const cases = [
    // Line breaks, CRLF splits, bare CR, NUL, DEL, other ASCII controls, non-ASCII whitespace
    ['insert newline making list', 'alpha beta\ngamma delta\n', 'alpha beta\n\n- gamma delta\n', true],
    ['delete newline', 'alpha beta\ngamma delta\n', 'alpha betagamma delta\n', true],
    ['CRLF split with char', 'alpha\r\nbeta\r\n', 'alpha\rx\nbeta\r\n', true],
    ['CRLF join removing char', 'alpha\rx\nbeta\r\n', 'alpha\r\nbeta\r\n', true],
    ['bare CR inserted', 'alpha beta\n', 'alpha\rbeta\n', true],
    ['NUL inserted', 'alpha beta\n', 'alpha\0beta\n', true],
    ['DEL inserted', 'alpha beta\n', 'alpha\x7fbeta\n', true],
    ['VT inserted', 'alpha beta\n', 'alpha\vbeta\n', true],
    ['FF inserted', 'alpha beta\n', 'alpha\fbeta\n', true],
    ['NBSP inserted', 'alpha beta\n', 'alpha\u00a0beta\n', true],
    ['LS inserted', 'alpha beta\n', 'alpha\u2028beta\n', true],
    ['ideographic space inserted', 'alpha beta\n', 'alpha\u3000beta\n', true],
    ['tab inserted', 'alpha beta\n', 'alpha\tbeta\n', true],
    // Leading prefix / marker / heading / hr / fence / div / attr edits
    ['edit leading digit count', '1234567890. foo\nbar\n', '123456789. foo\nbar\n', true],
    ['turn numbered line into list item', '1 kitabu\n2 changu\n', '1. kitabu\n2 changu\n', true],
    ['delete letter before dot after digits', '123a.foo\nbar\n', '123.foo\nbar\n', true],
    ['empty a list item', '- foo\n- bar\n  {.note}\n', '- \n- bar\n  {.note}\n', true],
    ['drop quote marker', '> alpha\n> beta\n', ' alpha\n> beta\n', true],
    ['insert ATX heading', 'alpha\nbeta\n', '# alpha\nbeta\n', true],
    ['setext heading underline ===', 'alpha\nbeta\n', 'alpha\n===\n', true],
    ['setext heading underline ---', 'alpha\nbeta\n', 'alpha\n---\n', true],
    ['thematic break ***', 'alpha\nbeta\n', 'alpha\n***\n', true],
    ['thematic break ___', 'alpha\nbeta\n', 'alpha\n___\n', true],
    ['code fence backticks', 'alpha\nbeta\n', '```\nbeta\n', true],
    ['code fence tildes', 'alpha\nbeta\n', '~~~\nbeta\n', true],
    ['gloss fence', 'alpha\nbeta\n', '```{.gloss}\n\\tx a\n```\n', true],
    ['insert div closer', '::: {lang=ab}\nalpha\nbeta\n', '::: {lang=ab}\n:::\nbeta\n', true],
    ['insert attr line', '- alpha\n- beta\n- gamma\n', '- alpha\n{.x}\n- beta\n- gamma\n', true],
    ['break attr line inside list', '- alpha\n- beta\n\n  {.note}\n- gamma\n', '- alpha\n- beta\n\n  plain\n- gamma\n', true],
    ['4-space indented code', 'alpha\nbeta\n', '    alpha\nbeta\n', true],
    // Backslash escapes and BOM
    ['edit after backslash', 'alpha \\beta\ngamma\n', 'alpha \\"eta\ngamma\n', true],
    ['delete BOM', '\uFEFFalpha\nbeta\n', 'alpha\nbeta\n', true],
    ['add BOM', 'alpha\nbeta\n', '\uFEFFalpha\nbeta\n', true],
    // Tables
    ['table inside div created', '::: {lang=ab}\n| a | b |\n| - - |\n| c | d |\n', '::: {lang=ab}\n| a | b |\n| - | - |\n| c | d |\n', true],
    ['table pipe changed', '::: {lang=ab}\n| a | b |\n| - | - |\n| c | d |\n', '::: {lang=ab}\n| a b |\n| - | - |\n| c | d |\n', true],
    ['table trailing pipe letter added', 'a|\n:---|:---\n| c | d |\n| e | f |\n', 'a|b\n:---|:---\n| c | d |\n| e | f |\n', true],
    ['table trailing pipe space+letter', 'a| \n:---|:---\n| c | d |\n| e | f |\n', 'a| b\n:---|:---\n| c | d |\n| e | f |\n', true],
    ['table trailing pipe inside div', '::: {lang=ab}\na|\n:---|:---\n| c | d |\n| e | f |\n', '::: {lang=ab}\na|b\n:---|:---\n| c | d |\n| e | f |\n', true],
    // HTML blocks types 1-5 (including assembling closers by deleting spaces/letters)
    ['close script tag', '<script>\n</scrxpt>\n\n- a\n- b\n', '<script>\n</script>\n\n- a\n- b\n', true],
    ['open script tag', '<script>\n</script>\n\n- a\n- b\n', '<script>\n</scrxpt>\n\n- a\n- b\n', true],
    ['html type-1 closer from space', '<script>\nfoo < /script>\n\n- a\n- b\n', '<script>\nfoo </script>\n\n- a\n- b\n', true],
    ['html type-1 closer from letter', '<script>\nfoo <a/script>\n\n- a\n- b\n', '<script>\nfoo </script>\n\n- a\n- b\n', true],
    ['html type-1 PRE closer from letter', '<pre>\nfoo <a/PRE>\n\n- a\n- b\n', '<pre>\nfoo </PRE>\n\n- a\n- b\n', true],
    ['html type-1 closer inside div', '::: {lang=ab}\n<script>\nfoo < /script>\n\n- a\n- b\n', '::: {lang=ab}\n<script>\nfoo </script>\n\n- a\n- b\n', true],
    ['html type-2 closer from space', '<!--\nfoo -- >\n\n- a\n- b\n', '<!--\nfoo -->\n\n- a\n- b\n', true],
    ['html type-2 closer from letter', '<!--\nfoo -a->\n\n- a\n- b\n', '<!--\nfoo -->\n\n- a\n- b\n', true],
    ['html type-2 closer inside div', '::: {lang=ab}\n<!--\nfoo -- >\n\n- a\n- b\n', '::: {lang=ab}\n<!--\nfoo -->\n\n- a\n- b\n', true],
    ['html type-3 closer from space', '<?\nfoo ? >\n\n- a\n- b\n', '<?\nfoo ?>\n\n- a\n- b\n', true],
    ['html type-3 closer from letter', '<?\nfoo ?a>\n\n- a\n- b\n', '<?\nfoo ?>\n\n- a\n- b\n', true],
    ['html type-4 close >', '<!DOCTYPE html\nfoo >\n\n- a\n- b\n', '<!DOCTYPE html\nfoo \n\n- a\n- b\n', true],
    ['html type-4 open >', '<!DOCTYPE html\nfoo \n\n- a\n- b\n', '<!DOCTYPE html\nfoo >\n\n- a\n- b\n', true],
    ['html type-5 closer from first space', '<![CDATA[\nfoo ] ]>\n\n- a\n- b\n', '<![CDATA[\nfoo ]]>\n\n- a\n- b\n', true],
    ['html type-5 closer from second space', '<![CDATA[\nfoo ]] >\n\n- a\n- b\n', '<![CDATA[\nfoo ]]>\n\n- a\n- b\n', true],
    ['html type-5 closer from letter', '<![CDATA[\nfoo ]a]>\n\n- a\n- b\n', '<![CDATA[\nfoo ]]>\n\n- a\n- b\n', true],
    // Multi-line link reference definitions & footnotes
    ['break refdef destination with space', '[ref]:\nhttp://a\n\n- x\n- y\n', '[ref]:\nhttp://a b\n\n- x\n- y\n', true],
    ['create refdef destination removing space', '[ref]:\nhttp://a b\n\n- x\n- y\n', '[ref]:\nhttp://a\n\n- x\n- y\n', true],
    ['edit multi-line refdef label', '[foo\nbar\nbaz]: url\n\n- x\n- y\n', '[foo\n \nbaz]: url\n\n- x\n- y\n', true],
    ['roll back multi-line refdef title after quote', '[r]: u\n"hello\nfoo " \n\n- x\n- y\n', '[r]: u\n"hello\nfoo " x\n\n- x\n- y\n', true],
    ['complete multi-line refdef title after paren', '[r]: u\n(hello\nfoo ) x\n\n- x\n- y\n', '[r]: u\n(hello\nfoo ) \n\n- x\n- y\n', true],
    ['refdef title continuation without closing quote', '[r]: u\n"hello\nfoo bar\nbaz"\n', '[r]: u\n"hello\nfoo baz bar\nbaz"\n', true],
    ['refdef closure from letter', '[a\n    - \nbar]a: http://u\n2. a\n2. b\n2. c\n', '[a\n    - \nbar]: http://u\n2. a\n2. b\n2. c\n', true],
    ['refdef closure from space', '[a\n    - \nbar] : http://u\n2. a\n2. b\n2. c\n', '[a\n    - \nbar]: http://u\n2. a\n2. b\n2. c\n', true],
    ['refdef closure broken by letter', '[a\n    - \nbar]: http://u\n2. a\n2. b\n2. c\n', '[a\n    - \nbar]a: http://u\n2. a\n2. b\n2. c\n', true],
    ['footnote opening unclosed refdef label', `[^fn]: [a\n${'x'.repeat(995)}\n]: http://u\n{.note}\n\n- b\n- c\n`, `[^fn]: [a\n${'x'.repeat(996)}\n]: http://u\n{.note}\n\n- b\n- c\n`, true],
    ['bracket before late refdef closer', '[a\n[^x] y]: z\nbar]a: http://u\n2. a\n2. b\n2. c\n', '[a\n[^x] y]: z\nbar]: http://u\n2. a\n2. b\n2. c\n', true],
    ['footnote def inserted', 'alpha\nbeta\n', '[^fn]: alpha\nbeta\n', true],
  ];
  for (const [label, prevText, nextText, fwmd] of cases) {
    checkDifferential(prevText, nextText, fwmd, label);
    checkDifferential(prevText, nextText, false, `${label} (fwmd=false)`);
  }
});

test('refdef lookback handles 4+-space marker-only continuations, astral chars, and BOM line 0', () => {
  const markers = ['    - ', '    + ', '    * ', '    1. ', '    1) ', '    >', '    > >', '    - - '];
  for (const m of markers) {
    const oldTop = `[a\n${m}\n${'x'.repeat(993)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    const newTop = `[a\n${m}\n${'x'.repeat(994)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    checkDifferential(oldTop, newTop, true, `top marker ${JSON.stringify(m)}`);
    checkDifferential(oldTop, newTop, false, `top marker ${JSON.stringify(m)} (md)`);
  }
  const oldAstral = `[a\n    - \n${'😀'.repeat(496)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
  const newAstral = `[a\n    - \n${'😀'.repeat(497)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
  checkDifferential(oldAstral, newAstral, true, 'astral code points crossing 999');

  const oldList = `- [a\n      - \n  ${'x'.repeat(993)}\n  ]: http://u\n  {.note}\n\n- b\n- c\n`;
  const newList = `- [a\n      - \n  ${'x'.repeat(994)}\n  ]: http://u\n  {.note}\n\n- b\n- c\n`;
  checkDifferential(oldList, newList, true, 'list marker-only refdef continuation');

  const oldBom = `\uFEFF[a\n${'x'.repeat(996)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
  const newBom = `\uFEFF[a\n${'x'.repeat(997)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
  checkDifferential(oldBom, newBom, true, 'BOM line-0 refdef label');
  checkDifferential(oldBom, newBom, false, 'BOM line-0 refdef label (md)');

  const oldBomMarker = `\uFEFF[a\n    1. \n${'x'.repeat(992)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
  const newBomMarker = `\uFEFF[a\n    1. \n${'x'.repeat(993)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
  checkDifferential(oldBomMarker, newBomMarker, true, 'BOM line-0 refdef + marker');

  // Prose edit after leading BOM on line 0 still fast-skips cleanly.
  const bomProse = checkDifferential('\uFEFFkitabu changu\nnyumba mtoto\n', '\uFEFFkitabu chxangu\nnyumba mtoto\n', true, 'BOM line-0 prose');
  assert.strictEqual(bomProse.skipped, true);

  // Leading BOM at offset > 0 is not stripped by headLength() and is rejected conservatively.
  assert.strictEqual(canSkipFindCuts('\uFEFFkitabu changu\n', '\uFEFFkitabu chxangu\n', { offset: 10, bodyStart: 0 }), false);
});

test('never skips when offset < bodyStart, delegates when prevCuts is non-empty, handles inside', () => {
  const fm = '---\nfwmd: 1\n---\nalpha\nbeta\n';
  const fmNext = '---\nfwmd: 1\n---\nalpha x\nbeta\n';
  assert.strictEqual(canSkipFindCuts(fm, fmNext, { offset: 0, bodyStart: 16 }), false);
  const atFm = { context: { fwmd: true, bodyStart: 16 }, offset: 0, line: 1, divs: [] };
  assert.deepStrictEqual(updateCuts(fm, [], fmNext, atFm), findCuts(fmNext, atFm));

  // Identical text with empty prevCuts returns [].
  assert.strictEqual(canSkipFindCuts('alpha\n', 'alpha\n'), true);
  assert.deepStrictEqual(updateCuts('alpha\n', [], 'alpha\n', { context: { fwmd: true, bodyStart: 0 }, offset: 0 }), []);

  // Non-empty prevCuts always delegates to findCuts().
  const listText = '- alpha\n- beta\n- gamma\n';
  const listAt = { context: { fwmd: true, bodyStart: 0 }, offset: 0, line: 1, divs: [] };
  const listCuts = findCuts(listText, listAt);
  assert.ok(listCuts && listCuts.length > 0);
  const listNext = '- alpha\n- bxeta\n- gamma\n';
  assert.deepStrictEqual(updateCuts(listText, listCuts, listNext, listAt), findCuts(listNext, listAt));
  assert.deepStrictEqual(updateCuts(listText, listCuts, listText, listAt), listCuts);

  // null prevCuts always delegates to findCuts(), including invalid `inside` returning null.
  const badTableAt = { context: { fwmd: true, bodyStart: 0 }, offset: 0, line: 1, divs: [], inside: { table: 2 } };
  assert.strictEqual(findCuts('# heading\n', badTableAt), null);
  assert.strictEqual(findCuts('<span>\n', badTableAt), null);
  assert.strictEqual(updateCuts('# heading\n', null, '# heading\n', badTableAt), null);
  assert.strictEqual(updateCuts('<span>\n', null, '<span>\n', badTableAt), null);
  assert.deepStrictEqual(updateCuts('# heading\n', null, 'still invalid\n# heading\n', badTableAt), findCuts('still invalid\n# heading\n', badTableAt));
  assert.deepStrictEqual(updateCuts('alpha\n', null, 'alpha\n', { context: { fwmd: true, bodyStart: 0 }, offset: 0 }), []);
  assert.deepStrictEqual(updateCuts(listText, null, listNext, listAt), findCuts(listNext, listAt));

  // `inside` list and table with empty cuts (non-null []).
  assert.deepStrictEqual(findCuts('- alpha\n- beta\n', { context: { fwmd: true, bodyStart: 0 }, offset: 0, line: 1, divs: [], inside: { list: [] } }), []);
  checkDifferential('- alpha\n- beta\n', '- alpha\n- bxeta\n', true, 'inside list', [], 0, 0, { list: [] });
  checkDifferential('- alpha\n- beta\n', '- alpha\n- beta\n\n  {.note}\n- gamma\n', true, 'inside list gains attr', [], 0, 0, { list: [] });
  checkDifferential('| a | b |\n| - | - |\nhello world\n', '| a | b |\n| - | - |\nhello xworld\n', true, 'inside table', [], 0, 0, { table: 2 });
});

test('differential fuzz: 0 false skips across 6,000 random single- and multi-char edits', () => {
  const ALPHABET = [
    'a', 'b', ' ', '\t', '\n', '\r', '\r\n', '\0', '\x7f', '\u00a0', '\u2028',
    '0', '1', '-', '+', '*', '_', '=', '#', '>', '<', '/', '\\',
    '{', '}', '[', ']', '(', ')', '"', "'", ':', ':::', '|', '`', '~',
    '.', ',', ';', '?', '!', '^', 'é', '\uFEFF',
    '{.note}', '  {.note}', ']:', '</script>', '-->', '?>', ']]>', '</div>', '```', '~~~',
    'alpha beta', '   - ', '===', '---',
  ];
  const TEMPLATES = [
    'kitabu changu\nnyumba mtoto\nsafari njema\nrafiki wangu\n',
    '> kitabu changu\n> nyumba mtoto\n> safari njema\n> rafiki wangu\n',
    '- kitabu changu\n- nyumba mtoto\n\n  {.note}\n\n- safari njema\n- rafiki wangu\n',
    '1 kitabu changu\n2 nyumba mtoto\n3 safari njema\n4 rafiki wangu\n',
    '1. kitabu changu\n2. nyumba mtoto\n\n   {.note}\n\n3. safari njema\n',
    '::: {lang=ab}\nkitabu changu\nnyumba mtoto\n:::\n',
    '::: {lang=ab}\n- alpha\n- beta\n- gamma\n:::\n',
    '```\nline one\nline two\n:::\n- a\n- b\n',
    '~~~\nline one\nline two\n~~~\nalpha\nbeta\n',
    '```{.gloss}\n\\tx a b\n\\ge c d\n```\n',
    'alpha\n===\nbeta\n---\n',
    '# heading\nkitabu changu\nnyumba mtoto\n',
    '    indented code\n    second line\nkitabu changu\n',
    '<script>\nalpha beta\n</scrxpt>\n\n- a\n- b\n',
    '<!DOCTYPE html\nalpha beta\nfoo >\n\n- a\n- b\n',
    '[ref]:\nhttp://example.com\n"multi\nline title"\n\n- a\n- b\n',
    '[foo\nbar\nbaz]: http://example.com\n\n- a\n- b\n',
    '> | a | b |\n> | - | - |\n> | c | d |\n',
    '| a | b |\n| - | - |\nhello world\n',
    'a|\n:---|:---\n| c | d |\n| e | f |\n',
    'a| \n:---|:---\n| c | d |\n| e | f |\n',
    '<script>\nfoo < /script>\n\n- a\n- b\n',
    '<script>\nfoo <a/script>\n\n- a\n- b\n',
    '<pre>\nfoo <a/PRE>\n\n- a\n- b\n',
    '<!--\nfoo -- >\n\n- a\n- b\n',
    '<!--\nfoo -a->\n\n- a\n- b\n',
    '<?\nfoo ? >\n\n- a\n- b\n',
    '<![CDATA[\nfoo ] ]>\n\n- a\n- b\n',
    '<![CDATA[\nfoo ]a]>\n\n- a\n- b\n',
    `[a\n    - \n${'x'.repeat(993)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
    `\uFEFF[a\n${'x'.repeat(996)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
    `\uFEFF[a\n    1. \n${'x'.repeat(992)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
    '[a\n    - \nbar]a: http://u\n2. a\n2. b\n2. c\n',
    '[a\n    - \nbar] : http://u\n2. a\n2. b\n2. c\n',
    '[^fn]: alpha beta\n  gamma delta\n\n  - a\n  - b\n',
  ];

  const r = mulberry32(218_2026);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  let skipped = 0;
  let checked = 0;
  for (let i = 0; i < 6000; i++) {
    const fwmd = i % 2 === 0;
    const base = pick(TEMPLATES);
    const eolRoll = r();
    const withEol = eolRoll < 0.2 ? base.replace(/\n/g, '\r\n') : eolRoll < 0.3 ? base.replace(/\n/g, '\r') : base;
    const oldText = r() < 0.25 && !withEol.startsWith('\uFEFF') ? `\uFEFF${withEol}` : withEol;
    const at = Math.floor(r() * (oldText.length + 1));
    const del = Math.floor(r() * Math.min(8, oldText.length - at + 1));
    const ins = r() < 0.15 ? '' : pick(ALPHABET);
    const newText = editAt(oldText, at, del, ins);
    const divs = r() < 0.25 ? [{ fence: 3, lang: 'ab' }] : [];
    const offset = r() < 0.1 ? 10 : 0;
    const res = checkDifferential(oldText, newText, fwmd, `fuzz ${i}`, divs, offset, 0);
    checked++;
    if (res.skipped && oldText !== newText) skipped++;
  }
  assert.strictEqual(checked, 6000);
  // Confirm the fast-skip actually fires during fuzzing on benign edits.
  assert.ok(skipped > 50, `expected > 50 skips during fuzz, got ${skipped}`);
});
