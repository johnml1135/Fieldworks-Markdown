const test = require('node:test');
const assert = require('node:assert');

function runCheckSuite(label, load) {
  const sliceAt = (src, d) => src.split(/\r?\n/)[d.line - 1].slice(d.column - 1, d.endColumn - 1);

  test(`${label}: version, ws.bad-keyboard, ws.undeclared, and YAML comments/flow maps`, async () => {
    const { check } = await load();
    const src = [
      '---',
      '# comment',
      'fwmd: 2',
      'vernacular: seh',
      'analysis: en',
      'other: ignored',
      'writing-systems:',
      '  "seh":',
      '    font: Charis SIL',
      '    keyboard: keyman:ok_1',
      "  'fr': {keyboard: 'bad kb'}",
      '  de:',
      '    keyboard: system:German',
      '  xx: {font: None}',
      '...',
      '',
      '[ok]{.v} [ok2]{.a} [unlisted]{lang=pt} [listed]{lang=FR}',
      '',
    ].join('\n');
    const diags = check(src);
    assert.deepStrictEqual(diags.map((d) => [d.code, d.severity, d.line]), [
      ['fwmd.version.unsupported', 'error', 1],
      ['fwmd.ws.bad-keyboard', 'warning', 11],
      ['fwmd.ws.undeclared', 'warning', 17],
    ]);
    assert.strictEqual(sliceAt(src, diags[2]), 'pt');
  });

  test(`${label}: fwmd.lang.* rules on spans, divs, multi-line paragraphs, and tables`, async () => {
    const { check } = await load();
    const src = [
      '---',
      'fwmd: 1',
      'writing-systems:',
      '  seh: {font: Charis SIL}',
      '---',
      '',
      '::: {.v lang=en}',
      'body',
      ':::',
      '',
      '::: {.v .a}',
      'body',
      ':::',
      '',
      '::: bare',
      'body',
      ':::',
      '',
      'Line 1 [no-v]{.v}  ',
      'Line 2 [no-a]{.a}',
      'Line 3 [bad]{lang="a_b"} and [dup]{.v lang=en} and [va]{.v .a}',
      '',
      '| Col1 | Col2 |',
      '|---|---|',
      '| [t1]{.v} | [t2]{lang=q_r} |',
      '',
    ].join('\n');
    const diags = check(src);
    assert.deepStrictEqual(diags.map((d) => [d.code, d.line, sliceAt(src, d)]), [
      ['fwmd.lang.duplicate', 7, '{.v lang=en}'],
      ['fwmd.lang.duplicate', 11, '{.v .a}'],
      ['fwmd.lang.no-vernacular', 19, '.v'],
      ['fwmd.lang.no-analysis', 20, '.a'],
      ['fwmd.lang.invalid-tag', 21, 'a_b'],
      ['fwmd.lang.duplicate', 21, '{.v lang=en}'],
      ['fwmd.lang.duplicate', 21, '{.v .a}'],
      ['fwmd.lang.no-vernacular', 25, '.v'],
      ['fwmd.lang.invalid-tag', 25, 'q_r'],
    ]);
  });

  test(`${label}: fwmd.gloss.*, fwmd.example.empty, duplicate-id, and tilde fences`, async () => {
    const { check } = await load();
    const src = [
      '---',
      'fwmd: 1',
      '---',
      '',
      '::: {.example #ex-empty}',
      'No gloss here.',
      ':::',
      '',
      '~~~{.gloss #ex-0}',
      '\\ft-en missing tx',
      '~~~',
      '',
      '```{.gloss #ex-1}',
      '\\tx a',
      '\\mb a',
      '```',
      '',
      '```{.gloss #ex-1}',
      '\\tx-seh a',
      '\\ps-en n',
      '```',
      '',
      '```{.gloss}',
      '\\tx-seh a',
      '\\tx-seh b',
      '\\xx c',
      'bad',
      '\\tx-seh',
      '```',
      '',
      '```{.gloss}',
      '\\tx-seh a b',
      '\\mb-seh a',
      '\\ge-en A',
      '```',
      '',
      '```{.gloss}',
      '\\tx-seh a',
      '\\mb-seh a-b',
      '\\ge-en A',
      '```',
      '',
      '```{.gloss}',
      '\\tx-seh a',
      '\\mb-seh a',
      '\\ge-en A',
      '\\ps-en N V',
      '```',
      '',
      '```{.gloss}',
      '\\tx-seh a',
      '\\ft-a_b bad tag',
      '```',
      '',
    ].join('\n');
    const diags = check(src);
    const codes = diags.map((d) => [d.code, d.line]);
    assert.deepStrictEqual(codes, [
      ['fwmd.example.empty', 5],
      ['fwmd.gloss.missing-tx', 9],
      ['fwmd.gloss.missing-lang', 14],
      ['fwmd.gloss.missing-lang', 15],
      ['fwmd.gloss.missing-tier', 15],
      ['fwmd.gloss.duplicate-id', 18],
      ['fwmd.gloss.missing-tier', 20],
      ['fwmd.gloss.duplicate-tier', 25],
      ['fwmd.gloss.unknown-tier', 26],
      ['fwmd.gloss.bad-line', 27],
      ['fwmd.gloss.bad-line', 28],
      ['fwmd.gloss.misaligned', 33],
      ['fwmd.gloss.misaligned', 40],
      ['fwmd.gloss.misaligned', 47],
      ['fwmd.lang.invalid-tag', 52],
    ]);
    const empty = diags.find((d) => d.code === 'fwmd.example.empty');
    assert.strictEqual(empty.endLine, 7);
    assert.strictEqual(empty.column, undefined);
    const missingTx = diags.find((d) => d.code === 'fwmd.gloss.missing-tx');
    assert.strictEqual(sliceAt(src, missingTx), '~~~{.gloss #ex-0}');
    const dupId = diags.find((d) => d.code === 'fwmd.gloss.duplicate-id' && d.line === 18);
    assert.strictEqual(sliceAt(src, dupId), '#ex-1');
  });

  test(`${label}: .example group numbering, >26 members, and fwmd.ref.unknown`, async () => {
    const { check } = await load();
    const members = Array.from({ length: 27 }, (_, i) => {
      const id = i === 26 ? ' #ex-aa' : '';
      return `\`\`\`{.gloss${id}}\n\\tx-seh w${i}\n\`\`\``;
    }).join('\n\n');
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      '---',
      '',
      '::: {.example #ex-g}',
      members,
      ':::',
      '',
      'Known [(1aa)](#ex-aa) and [(1)](#ex-g). Unknown [(2b)](#missing) and [prose](#missing).',
      '',
    ].join('\n');
    const diags = check(src);
    assert.strictEqual(diags.length, 1);
    assert.strictEqual(diags[0].code, 'fwmd.ref.unknown');
    assert.strictEqual(sliceAt(src, diags[0]), '#missing');
  });

  test(`${label}: fwmd.link.bad-guid and locate.ts inline scanner edge cases`, async () => {
    const { check } = await load();
    const src = [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      '---',
      '',
      'Escaped \\[x\\]{.v} and `code [y]{lang=a_b}` and ``multi ` [z]{lang=a_b}`` and `unclosed.',
      '',
      'Nested [[inner]{lang=x_1} outer]{lang=y_2} and ![img](p.png){k=v}.',
      '',
      'Good [ok](/objects/7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d){guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.',
      'Bad1 [b1](/lexicon/palit(2)){guid=not-guid}.',
      'Bad2 [b2]( </objects/bad-oid> ).',
      'Autolinks <https://example.com> and <user@example.com> and [ref](https://a\\(b\\)c).',
      '',
    ].join('\n');
    const diags = check(src);
    assert.deepStrictEqual(diags.map((d) => [d.code, d.line, sliceAt(src, d)]), [
      ['fwmd.lang.invalid-tag', 8, 'y_2'],
      ['fwmd.lang.invalid-tag', 8, 'x_1'],
      ['fwmd.link.bad-guid', 11, 'not-guid'],
      ['fwmd.link.bad-guid', 12, 'bad-oid'],
    ]);
  });
  test(`${label}: fwmd.lang.* and fwmd.ws.* on links, and hostWs in check()`, async () => {
    const { check } = await load();
    const src = [
      '---',
      'fwmd: 1',
      'writing-systems:',
      '  en: {font: Charis SIL}',
      '---',
      '',
      '[v](/objects/7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d){.v} [a](https://x.org/){.a}',
      '[bad](u){lang=a_b} [dup](u){.v lang=en} [undecl](u){lang=seh} [reg](u){lang=ta-IN}',
      '',
    ].join('\n');
    const withoutHost = check(src);
    assert.deepStrictEqual(withoutHost.map((d) => [d.code, d.line, sliceAt(src, d)]), [
      ['fwmd.lang.no-vernacular', 7, '.v'],
      ['fwmd.lang.no-analysis', 7, '.a'],
      ['fwmd.lang.invalid-tag', 8, 'a_b'],
      ['fwmd.lang.duplicate', 8, '{.v lang=en}'],
      ['fwmd.ws.undeclared', 8, 'seh'],
      ['fwmd.ws.undeclared', 8, 'ta-IN'],
    ]);
    const withHost = check(src, { hostWs: { SEH: { font: 'Custom Seh' }, ta: { font: 'Noto Serif Tamil' } } });
    assert.deepStrictEqual(withHost.map((d) => [d.code, d.line, sliceAt(src, d)]), [
      ['fwmd.lang.no-vernacular', 7, '.v'],
      ['fwmd.lang.no-analysis', 7, '.a'],
      ['fwmd.lang.invalid-tag', 8, 'a_b'],
      ['fwmd.lang.duplicate', 8, '{.v lang=en}'],
      ['fwmd.ws.region-ignored', 8, 'ta-IN'],
    ]);
    // Exact hostWs entry suppresses region-ignored from front matter.
    const fmTa = '---\nfwmd: 1\nwriting-systems:\n  ta: {font: FM Tamil}\n---\n\n[x]{lang=ta-IN}\n';
    assert.strictEqual(check(fmTa)[0].code, 'fwmd.ws.region-ignored');
    assert.deepStrictEqual(check(fmTa, { hostWs: { 'ta-IN': { font: 'Host Tamil IN' } } }), []);
  });
}

runCheckSuite('cjs', () => require('markdown-it-fwmd/check'));
runCheckSuite('esm', () => import('markdown-it-fwmd/check'));
