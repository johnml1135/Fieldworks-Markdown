'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const MarkdownIt = require('markdown-it');
const fwmd = require('../dist/cjs/index.js').default;
const { parseGlossDetailed } = require('../dist/cjs/gloss.js');
const { readBlock, readContext } = require('../dist/cjs/runs.js');

const A = '3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31';
const B = '7c4d9a02-1b6e-4f38-8d5a-2e1f0c9b6a47';
const C = 'a1b2c3d4-0e5f-4a6b-9c7d-8e9f0a1b2c3d';
const D = '0d9c8b7a-6f5e-4d3c-b2a1-908f7e6d5c4b';
const dflt = { vernacular: 'sw', analysis: 'en' };

test('parses all seven new gloss rows with flat counts and no-lang rules', () => {
  const diags = [];
  const declared = [];
  const diag = {
    report: (severity, code, line, message, where) => diags.push({ severity, code, line, message, where }),
    declared: (tag, line, where) => declared.push({ tag, line, where }),
  };
  const body = [
    '\\tx  Juma  ,  Watoto        .',
    '\\mb  ?     *  wa-    toto   *',
    '\\lc  ?     *  wa-    toto   *',
    '\\ge  ?     *  2-     child  *',
    '\\ps  ?     *  n:Any- n      *',
    '\\wg  ?     *  children      *',
    '\\wc  ?     *  n             *',
    '\\ap  none  *  approved      *',
    `\\wa  *     *  ${A} *`,
    `\\am  *     *  ${B} ${C} *`,
    `\\ms  *     *  ${C} ${D} *`,
    `\\sn  *     *  ${D} * *`,
  ].join('\n');
  const r = parseGlossDetailed(body, dflt, 1, diag);
  assert.equal(r.ok, true);
  assert.deepEqual(diags, []);
  assert.deepEqual(declared, []);
  assert.deepEqual(r.gloss.lcmorphs, ['?', '*', 'wa-', 'toto', '*']);
  assert.deepEqual(r.gloss.wgwords, ['?', '*', 'children', '*']);
  assert.deepEqual(r.gloss.wcwords, ['?', '*', 'n', '*']);
  assert.deepEqual(r.gloss.apwords, ['none', '*', 'approved', '*']);
  assert.deepEqual(r.gloss.wawords, ['*', '*', A, '*']);
  assert.deepEqual(r.gloss.ammorphs, ['*', '*', B, C, '*']);
  assert.deepEqual(r.gloss.msmorphs, ['*', '*', C, D, '*']);
  assert.deepEqual(r.gloss.snmorphs, ['*', '*', D, '*', '*']);
});

test('no-lang rows reject suffixes and never emit missing-lang without front matter defaults', () => {
  for (const mk of ['ap', 'wa', 'am', 'ms', 'sn']) {
    const val = mk === 'ap' ? 'approved' : A;
    const r = parseGlossDetailed(`\\tx-sw a\n\\mb-sw a\n\\ge-en A\n\\${mk}-en ${val}`, dflt);
    assert.equal(r.ok, false, mk);
    assert.equal(r.code, 'fwmd.gloss.bad-line', mk);

    const diags = [];
    const ok = parseGlossDetailed(`\\tx-sw a\n\\mb-sw a\n\\ge-en A\n\\${mk} ${val}`, {}, 1, {
      report: (s, c, l, m, w) => diags.push({ s, c, l, m, w }),
      declared: () => {},
    });
    assert.equal(ok.ok, true, mk);
    assert.deepEqual(diags, [], mk);
  }
});

test('all seven new rows enforce single occurrence', () => {
  const base = '\\tx a\n\\mb a\n\\ge A\n';
  for (const [mk, val] of [
    ['lc', 'a'], ['wg', 'x'], ['wc', 'n'], ['ap', 'approved'], ['wa', A], ['am', B], ['ms', C],
  ]) {
    const r = parseGlossDetailed(`${base}\\${mk} ${val}\n\\${mk} ${val}`, dflt);
    assert.equal(r.ok, false, mk);
    assert.equal(r.code, 'fwmd.gloss.duplicate-tier', mk);
  }
});

test('morpheme-level new rows require mb; word-level new rows do not', () => {
  for (const [mk, val] of [['lc', 'a'], ['am', A], ['ms', B]]) {
    const r = parseGlossDetailed(`\\tx a\n\\${mk} ${val}`, dflt);
    assert.equal(r.ok, false, mk);
    assert.equal(r.code, 'fwmd.gloss.missing-tier', mk);
  }
  for (const [mk, val] of [['wg', 'x'], ['wc', 'n'], ['ap', 'approved'], ['wa', A]]) {
    const r = parseGlossDetailed(`\\tx a\n\\${mk} ${val}`, dflt);
    assert.equal(r.ok, true, mk);
  }
});

test('misaligned counts and empty lines for all seven new rows', () => {
  const base = '\\tx a\n\\mb a-b\n\\ge x-y\n';
  for (const [mk, val] of [
    ['lc', 'a-b'], ['lc', ''], ['am', A], ['am', ''], ['ms', A], ['ms', ''],
  ]) {
    const r = parseGlossDetailed(`${base}\\${mk} ${val}`, dflt);
    assert.equal(r.ok, false, `${mk} "${val}"`);
    assert.equal(r.code, 'fwmd.gloss.misaligned', `${mk} "${val}"`);
  }
  for (const [mk, val] of [
    ['wg', 'x y'], ['wg', ''], ['wc', 'n v'], ['wc', ''], ['ap', 'approved none'], ['ap', ''], ['wa', `${A} *`], ['wa', ''],
  ]) {
    const r = parseGlossDetailed(`\\tx a\n\\${mk} ${val}`, dflt);
    assert.equal(r.ok, false, `${mk} "${val}"`);
    assert.equal(r.code, 'fwmd.gloss.misaligned', `${mk} "${val}"`);
  }
});

test('bad-approval reports every invalid token and bad-guid reports every invalid GUID', () => {
  const diags = [];
  const diag = {
    report: (severity, code, line, message, where) => diags.push({ severity, code, line, message, where }),
    declared: () => {},
  };
  const r = parseGlossDetailed('\\tx a b c\n\\ap approved guess NONE', dflt, 1, diag);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'bad-approval');
  assert.deepEqual(diags.map((d) => [d.code, d.where.start, d.where.end]), [
    ['fwmd.gloss.bad-approval', 13, 18],
    ['fwmd.gloss.bad-approval', 19, 23],
  ]);

  for (const mk of ['wa', 'am', 'ms']) {
    const d2 = [];
    const r2 = parseGlossDetailed(`\\tx a b\n\\mb a b\n\\ge x y\n\\${mk} bad1 bad2`, dflt, 1, {
      report: (s, code, l, m, where) => d2.push({ code, start: where.start, end: where.end }),
      declared: () => {},
    });
    assert.equal(r2.ok, false, mk);
    assert.equal(r2.reason, 'bad-guid', mk);
    assert.deepEqual(d2.map((d) => d.code), ['fwmd.gloss.bad-guid', 'fwmd.gloss.bad-guid'], mk);
  }
});

test('HTML hides ID rows, emits data-* attributes, drops all-approved ap, blanks * when ap is *', () => {
  const md = new MarkdownIt({ html: true }).use(fwmd);
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: sw',
    'analysis: en',
    '---',
    '',
    '```{.gloss}',
    '\\tx  Watoto  .',
    '\\mb  wa- toto *',
    '\\lc  wa- toto *',
    '\\ge  2- child *',
    '\\wg  children *',
    '\\wc  n *',
    '\\ap  approved *',
    `\\wa  ${A} *`,
    `\\am  ${B} ${C} *`,
    `\\ms  ${C} ${D} *`,
    `\\sn  ${D} * *`,
    '```',
    '',
  ].join('\n');
  const html = md.render(src);
  assert.match(html, new RegExp(`data-analysis="${A}"`));
  assert.match(html, new RegExp(`data-allomorph="${B}"`));
  assert.match(html, new RegExp(`data-msa="${C}"`));
  assert.match(html, new RegExp(`data-sense="${D}"`));
  assert.ok(!html.includes('class="wa"'));
  assert.ok(!html.includes('class="am"'));
  assert.ok(!html.includes('class="ms"'));
  assert.ok(!html.includes('class="sn"'));
  assert.ok(!html.includes('class="ap"'));
  assert.ok(!html.includes('>*<'));
});

test('runs emits lc/wg/wc and skips ap/wa/am/ms/sn', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: sw',
    'analysis: en',
    '---',
    '',
    '```{.gloss}',
    '\\tx  Watoto',
    '\\mb  wa- toto',
    '\\lc  wa- toto',
    '\\ge  2- child',
    '\\wg  children',
    '\\wc  n',
    '\\ap  unapproved',
    `\\wa  ${A}`,
    `\\am  ${B} ${C}`,
    `\\ms  ${C} ${D}`,
    `\\sn  ${D} *`,
    '```',
    '',
  ].join('\n');
  const { runs } = readBlock(src, { context: readContext(src, true), offset: 0 });
  assert.deepEqual(
    runs.map((r) => [r.kind, r.lang, r.text]),
    [
      ['tx', 'sw', 'Watoto'],
      ['mb', 'sw', 'wa- toto'],
      ['lc', 'sw', 'wa- toto'],
      ['ge', 'en', '2- child'],
      ['wg', 'en', 'children'],
      ['wc', 'en', 'n'],
    ],
  );
});

test('parses \\wt and \\wq with opaque tokens, requires \\wt, rejects \\wq suffix, and enforces alignment', () => {
  const diags = [];
  const declared = [];
  const diag = {
    report: (severity, code, line, message, where) => diags.push({ severity, code, line, message, where }),
    declared: (tag, line, where) => declared.push({ tag, line, where }),
  };
  const body = [
    '\\tx  Watoto  wanasoma  .',
    '\\wt  children  they.are.reading|they.read  *',
    '\\wq  lex  llm:gloss,doubt;left=1;partial;trunc  *',
  ].join('\n');
  const r = parseGlossDetailed(body, dflt, 1, diag);
  assert.equal(r.ok, true);
  assert.deepEqual(diags, []);
  assert.deepEqual(declared, []);
  assert.deepEqual(r.gloss.wtwords, ['children', 'they.are.reading|they.read', '*']);
  assert.deepEqual(r.gloss.wqwords, ['lex', 'llm:gloss,doubt;left=1;partial;trunc', '*']);

  // \wq requires \wt
  const noWt = parseGlossDetailed('\\tx Watoto\n\\wq lex', dflt);
  assert.equal(noWt.ok, false);
  assert.equal(noWt.code, 'fwmd.gloss.missing-tier');

  // \wq takes no language suffix and never raises missing-lang
  const suffix = parseGlossDetailed('\\tx-sw a\n\\wt-en A\n\\wq-en lex', dflt);
  assert.equal(suffix.ok, false);
  assert.equal(suffix.code, 'fwmd.gloss.bad-line');
  const dNoDefault = [];
  const okNoDefault = parseGlossDetailed('\\tx-sw a\n\\wt-en A\n\\wq lex', {}, 1, {
    report: (s, c, l, m, w) => dNoDefault.push({ s, c, l, m, w }),
    declared: () => {},
  });
  assert.equal(okNoDefault.ok, true);
  assert.deepEqual(dNoDefault, []);

  // Duplicate \wt or \wq
  for (const [mk, val] of [['wt', 'x'], ['wq', 'lex']]) {
    const dup = parseGlossDetailed(`\\tx a\n\\wt x\n\\wq lex\n\\${mk} ${val}`, dflt);
    assert.equal(dup.ok, false, mk);
    assert.equal(dup.code, 'fwmd.gloss.duplicate-tier', mk);
  }

  // Misaligned \wt and \wq (including empty lines)
  for (const [mk, val] of [['wt', 'x y'], ['wt', ''], ['wq', 'a b'], ['wq', '']]) {
    const mis = parseGlossDetailed(`\\tx a\n\\wt x\n\\${mk} ${val}`, dflt);
    if (mk === 'wt') {
      // avoid duplicate wt: test directly
      const misWt = parseGlossDetailed(`\\tx a\n\\wt ${val}`, dflt);
      assert.equal(misWt.ok, false, `wt "${val}"`);
      assert.equal(misWt.code, 'fwmd.gloss.misaligned', `wt "${val}"`);
    } else {
      assert.equal(mis.ok, false, `wq "${val}"`);
      assert.equal(mis.code, 'fwmd.gloss.misaligned', `wq "${val}"`);
    }
  }
});

test('HTML emits <tr class="wt"> with data-wt-meta (omitting *), hides \\wq, blanks \\wt * when \\ap *, and runs emits wt only', () => {
  const md = new MarkdownIt({ html: true }).use(fwmd);
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: sw',
    'analysis: en',
    '---',
    '',
    '```{.gloss}',
    '\\tx  Watoto  wanasoma  kitabu  .',
    '\\mb  wa- toto  wa- na- som -a  ki- tabu  *',
    '\\ge  2- child  2SBJ- PRS- read- FV  7- book  *',
    '\\wt  children  they.are.reading|they.read  book  *',
    '\\ap  approved  unapproved  parser  *',
    '\\wq  lex  llm:doubt;left=1;partial  *  *',
    '```',
    '',
  ].join('\n');
  const html = md.render(src);
  assert.match(html, /<tr class="wt">/);
  assert.match(html, /colspan="2" data-wt-meta="lex" lang="en" dir="ltr"[^>]*>children<\/td>/);
  assert.match(html, /colspan="4" data-wt-meta="llm:doubt;left=1;partial" lang="en" dir="ltr"[^>]*>they\.are\.reading\|they\.read<\/td>/);
  assert.match(html, /<td colspan="2" lang="en" dir="ltr"[^>]*>book<\/td>/);
  assert.ok(!html.includes('class="wq"'));
  assert.ok(!html.includes('>*<'));
  assert.ok(!html.includes('data-wt-meta="*"'));

  const { runs } = readBlock(src, { context: readContext(src, true), offset: 0 });
  assert.deepEqual(
    runs.map((r) => [r.kind, r.lang, r.text]),
    [
      ['tx', 'sw', 'Watoto  wanasoma  kitabu  .'],
      ['mb', 'sw', 'wa- toto  wa- na- som -a  ki- tabu  *'],
      ['ge', 'en', '2- child  2SBJ- PRS- read- FV  7- book  *'],
      ['wt', 'en', 'children  they.are.reading|they.read  book  *'],
    ],
  );
});
