const test = require('node:test');
const assert = require('node:assert');
const { resolveWritingSystem, check, parseFrontMatter } = require('../dist/cjs/index');

const fm = {
  'writing-systems': {
    seh: { name: 'Sena', font: 'Charis SIL', keyboard: 'keyman:sena', direction: 'ltr' },
    AR: { direction: 'rtl' },
  },
};

test('front matter wins over defaults, per property', () => {
  assert.deepStrictEqual(resolveWritingSystem('seh', fm), {
    tag: 'seh', name: 'Sena', font: 'Charis SIL', direction: 'ltr', keyboard: 'keyman:sena',
    keyboardRef: { kind: 'keyman', id: 'sena' },
  });
  // direction only in front matter: font still comes from the script
  assert.deepStrictEqual(resolveWritingSystem('ar', fm), { tag: 'ar', font: 'Scheherazade New', direction: 'rtl' });
  const override = { 'writing-systems': { he: { font: 'My Hebrew', direction: 'ltr' } } };
  assert.deepStrictEqual(resolveWritingSystem('he', override), { tag: 'he', font: 'My Hebrew', direction: 'ltr' });
});

test('tags match case-insensitively and are echoed as given', () => {
  const r = resolveWritingSystem('SEH', fm);
  assert.strictEqual(r.tag, 'SEH');
  assert.strictEqual(r.font, 'Charis SIL');
  assert.strictEqual(resolveWritingSystem('ar', fm).direction, resolveWritingSystem('Ar', fm).direction);
});

test('script defaults: explicit script, language script, unknown', () => {
  assert.deepStrictEqual(resolveWritingSystem('sr-Cyrl', null), { tag: 'sr-Cyrl', font: 'Charis SIL', direction: 'ltr' });
  assert.deepStrictEqual(resolveWritingSystem('he'), { tag: 'he', font: 'Ezra SIL', direction: 'rtl' });
  assert.deepStrictEqual(resolveWritingSystem('ar-Latn'), { tag: 'ar-Latn', font: 'Charis SIL', direction: 'ltr' });
  assert.deepStrictEqual(resolveWritingSystem('syr'), { tag: 'syr', direction: 'rtl' });
  assert.deepStrictEqual(resolveWritingSystem('xx'), { tag: 'xx' }); // no known script: nothing guessed
});

test('fonipa gives Doulos SIL, and beats the script font', () => {
  assert.deepStrictEqual(resolveWritingSystem('seh-fonipa'), { tag: 'seh-fonipa', font: 'Doulos SIL', direction: 'ltr' });
  assert.strictEqual(resolveWritingSystem('ar-fonipa').font, 'Doulos SIL');
  assert.strictEqual(resolveWritingSystem('ar-fonipa').direction, 'rtl');
});

test('check() reports code, severity and 1-based line counting front matter', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\n---\n\n[x]{lang=a_b}\n';
  const d = check(src);
  assert.strictEqual(d.length, 1);
  assert.strictEqual(d[0].code, 'fwmd.lang.invalid-tag');
  assert.strictEqual(d[0].severity, 'error');
  assert.strictEqual(d[0].line, 6);
  assert.deepStrictEqual(check(src, { ignore: ['fwmd.lang.invalid-tag'] }), []);
  assert.deepStrictEqual(check('plain text\n'), []);
});

test('parseFrontMatter feeds resolveWritingSystem', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\nwriting-systems:\n  seh:\n    font: Charis SIL\n---\n\ntext\n';
  const { frontMatter, lines } = parseFrontMatter(src);
  assert.strictEqual(lines, 7);
  assert.strictEqual(frontMatter.vernacular, 'seh');
  assert.strictEqual(resolveWritingSystem(frontMatter.vernacular, frontMatter).font, 'Charis SIL');
  assert.deepStrictEqual(parseFrontMatter('no front matter\n'), { frontMatter: null, lines: 0 });
});

test('malformed attributes are silent, as in Pandoc', () => {
  assert.deepStrictEqual(check('[d]{lang=q q} [e]{x=} [f]{.v lang}\n'), []);
});

test('keyboard is returned as written, and parsed when it is keyman:<id> or system:<layout>', () => {
  const ws = (kb) => resolveWritingSystem('x-a', { 'writing-systems': { 'x-a': { keyboard: kb } } });
  assert.deepStrictEqual(ws('keyman:sil_ipa'), { tag: 'x-a', keyboard: 'keyman:sil_ipa', keyboardRef: { kind: 'keyman', id: 'sil_ipa' } });
  assert.deepStrictEqual(ws('system:Arabic - 101').keyboardRef, { kind: 'system', id: 'Arabic - 101' });
  for (const bad of ['Sena Keyboard', 'keyman:Hebrew', 'keyman:', 'system:', 'os:x']) {
    const r = ws(bad);
    assert.strictEqual(r.keyboard, bad);
    assert.strictEqual(r.keyboardRef, undefined);
  }
});

test('check() warns fwmd.ws.bad-keyboard on the line of the keyboard key', () => {
  const src = '---\nfwmd: 1\nwriting-systems:\n  a:\n    keyboard: nope\n  b: {keyboard: keyman:ok_1}\n  c: {keyboard: \'keyman:No\'}\n---\n\ntext\n';
  assert.deepStrictEqual(check(src).map((d) => [d.code, d.severity, d.line]), [
    ['fwmd.ws.bad-keyboard', 'warning', 5],
    ['fwmd.ws.bad-keyboard', 'warning', 7],
  ]);
});

test('step 3: the likely script of the language (SIL langtags) gives script, direction and font', () => {
  assert.deepStrictEqual(resolveWritingSystem('ta'), { tag: 'ta', font: 'Noto Serif Tamil', direction: 'ltr' });
  assert.deepStrictEqual(resolveWritingSystem('ar'), { tag: 'ar', font: 'Scheherazade New', direction: 'rtl' });
  assert.deepStrictEqual(resolveWritingSystem('seh'), { tag: 'seh', font: 'Charis SIL', direction: 'ltr' });
  assert.strictEqual(resolveWritingSystem('sme').font, 'Charis SIL'); // a 3-letter code that langtags files under 'se'
  assert.strictEqual(resolveWritingSystem('zh').font, 'Noto Serif CJK SC');
  assert.strictEqual(resolveWritingSystem('zh-Hant').font, 'Noto Serif CJK TC');
  assert.strictEqual(resolveWritingSystem('my').font, 'Padauk');
  assert.strictEqual(resolveWritingSystem('km').font, 'Mondulkiri');
  assert.strictEqual(resolveWritingSystem('SEH').font, 'Charis SIL'); // case-insensitive
});

test('step 3: a region that changes the script of the language changes direction and font', () => {
  const got = (tag) => { const r = resolveWritingSystem(tag); return [r.direction, r.font]; };
  const arab = ['rtl', 'Scheherazade New'];
  const guru = ['ltr', 'Noto Serif Gurmukhi'];
  for (const tag of ['pa-PK', 'PA-pk', 'pa-PK-x-foo', 'pa-PK-fonxsamp', 'pan-PK', 'az-IR', 'aze-IR', 'uz-AF', 'pa-Arab', 'pa-Arab-IN']) assert.deepStrictEqual(got(tag), arab, tag);
  for (const tag of ['pa', 'pa-IN', 'pa-Guru-PK', 'pa-x-PK']) assert.deepStrictEqual(got(tag), guru, tag);
  for (const tag of ['zh-TW', 'zh-HK', 'cmn-TW']) assert.deepStrictEqual(got(tag), ['ltr', 'Noto Serif CJK TC'], tag);
  // sr-ME is Latn in both langtags and Unicode (Latn and Cyrl share the font and direction). For the others at
  // most one of the two gives another script, so they keep the language's.
  for (const tag of ['sr-ME', 'sr-RU', 'tr-BG', 'es-419', 'da-001', 'eo-PL', 'ms-ID']) assert.deepStrictEqual(got(tag), ['ltr', 'Charis SIL'], tag);
  assert.deepStrictEqual(resolveWritingSystem('xx-PK'), { tag: 'xx-PK' });
});

test('unknown and private-use tags resolve to the tag only', () => {
  for (const tag of ['xx', 'x-foo', 'x-seh', 'qaa', '']) assert.deepStrictEqual(resolveWritingSystem(tag), { tag });
});

test('every script in the font table has a font and a direction', () => {
  const scripts = 'Taml Telu Knda Mlym Beng Gujr Guru Orya Sinh Mymr Khmr Thai Laoo Tibt Hans Hant Jpan Kore Ethi Armn Geor Grek'.split(' ');
  for (const s of scripts) {
    const r = resolveWritingSystem('und-' + s);
    assert.ok(r.font, s);
    assert.strictEqual(r.direction, 'ltr', s);
  }
});

test('check() gives column and endColumn (1-based, UTF-16 units) for token-level rules', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\n---\n\n😀 [x]{lang=a_b} [y]{lang=c_d}\n';
  const d = check(src);
  assert.deepStrictEqual(d.map((x) => [x.line, x.column, x.endColumn]), [[6, 13, 16], [6, 27, 30]]);
  const line = src.split('\n')[5];
  assert.strictEqual(line.slice(d[0].column - 1, d[0].endColumn - 1), 'a_b'); // JS string indices are UTF-16 units
  assert.strictEqual(line.slice(d[1].column - 1, d[1].endColumn - 1), 'c_d');
});

test('columns are the same with CRLF line ends, and absent for front matter rules', () => {
  const src = '---\nfwmd: 2\nwriting-systems:\n  a:\n    keyboard: nope\n---\n\n[x]{lang=a_b}\n';
  assert.deepStrictEqual(check(src.replace(/\n/g, '\r\n')), check(src));
  for (const d of check(src)) {
    if (d.code === 'fwmd.lang.invalid-tag') assert.strictEqual(d.column, 10);
    else assert.strictEqual(d.column, undefined, d.code);
  }
});

test('a gloss tier token is found after a blockquote prefix', () => {
  const src = '> ```{.gloss}\n> \\tx-seh a\n> \\xx b\n> ```\n';
  const d = check(src).find((x) => x.code === 'fwmd.gloss.unknown-tier');
  assert.deepStrictEqual([d.line, d.column, d.endColumn], [3, 3, 6]);
});

test('matchWritingSystem says which id a tag uses and why, or names the near misses', () => {
  const { matchWritingSystem } = require('../dist/cjs/index');
  const match = (tag, ...ids) => {
    const m = matchWritingSystem(tag, ids);
    return m.id === undefined ? m.nearMisses : [m.id, m.reason];
  };
  assert.deepStrictEqual(match('TA', 'ta'), ['ta', 'exact']);
  assert.deepStrictEqual(match('ta-Taml', 'ta'), ['ta', 'implied-script']);
  assert.deepStrictEqual(match('ta', 'ta-Taml'), ['ta-Taml', 'implied-script']);
  assert.deepStrictEqual(match('ta-Taml-IN', 'ta', 'ta-IN'), ['ta-IN', 'implied-script']);
  assert.deepStrictEqual(match('ta-IN', 'ta'), ['ta', 'region-ignored']);
  assert.deepStrictEqual(match('ta', 'ta-IN'), ['ta-IN', 'region-ignored']);
  assert.deepStrictEqual(match('ta-SG', 'ta-LK', 'ta', 'ta-IN'), ['ta', 'region-ignored']);
  assert.deepStrictEqual(match('ta-SG', 'ta-LK', 'ta-IN', 'fr'), ['ta-IN', 'ta-LK']);
  assert.deepStrictEqual(match('ta-SG', 'ta', 'ta-Taml'), ['ta', 'ta-Taml']);
  assert.deepStrictEqual(match('ar-Latn', 'ar'), ['ar']);
  assert.deepStrictEqual(match('pa-PK', 'pa'), ['pa']);
  assert.deepStrictEqual(match('pa-PK', 'pa-Arab'), ['pa-Arab', 'region-ignored']);
  assert.deepStrictEqual(match('seh-fonipa', 'seh'), ['seh']);
  assert.deepStrictEqual(match('seh-MZ-fonipa', 'seh-fonipa'), ['seh-fonipa', 'region-ignored']);
  assert.deepStrictEqual(match('seh-x-dialect', 'seh'), ['seh']);
  assert.deepStrictEqual(match('qaa-x-kal', 'qaa-x-foo'), []);
  assert.deepStrictEqual(match('qaa-x-kal', 'qaa-x-kal-x2', 'qaa-x-foo', 'qaa-Latn-x-kal'), ['qaa-Latn-x-kal', 'qaa-x-kal-x2']);
  assert.deepStrictEqual(match('und-x-kal', 'und-x-foo', 'und-Latn-x-kal'), ['und-Latn-x-kal']);
  assert.deepStrictEqual(match('qua-x-kal', 'qua-x-foo'), ['qua-x-foo']); // Quapaw: outside qaa to qtz
  assert.deepStrictEqual(match('seh-Zxxx-x-audio', 'seh'), ['seh']);
  assert.deepStrictEqual(match('zzz-Latn', 'zzz'), ['zzz']);
  assert.deepStrictEqual(match('zzz', 'zzz-Latn'), ['zzz-Latn']);
  assert.deepStrictEqual(match('x-a', 'x-b'), []);
  assert.deepStrictEqual(match('fr', 'ta'), []);
});

test('resolveWritingSystem borrows all but the name across a region, and all for an implied script', () => {
  const fm = { 'writing-systems': { ta: { name: 'Tamil', font: 'Latha', keyboard: 'keyman:ta' } } };
  const borrowed = { font: 'Latha', direction: 'ltr', keyboard: 'keyman:ta', keyboardRef: { kind: 'keyman', id: 'ta' } };
  assert.deepStrictEqual(resolveWritingSystem('ta-Taml', fm), { tag: 'ta-Taml', name: 'Tamil', ...borrowed });
  assert.deepStrictEqual(resolveWritingSystem('ta-IN', fm), { tag: 'ta-IN', ...borrowed });
});

test('canonicalizeBcp47 formats tags in RFC 5646 canonical case', () => {
  const { canonicalizeBcp47 } = require('../dist/cjs/ws');
  const cases = [
    ['en-us', 'en-US'],
    ['SR-LATN-rs', 'sr-Latn-RS'],
    ['SEH-FONIPA', 'seh-fonipa'],
    ['ta-taml-in', 'ta-Taml-IN'],
    ['qaa-X-Kal', 'qaa-x-kal'],
    ['x-FOO-Bar', 'x-foo-bar'],
    ['zh-hant-hk', 'zh-Hant-HK'],
    ['es-419', 'es-419'],
    ['en-US-u-ca-gregory-x-MyExt', 'en-US-u-ca-gregory-x-myext'],
    ['en-GB-x-Latn', 'en-GB-x-latn'],
    ['pt-BR-1996', 'pt-BR-1996'],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(canonicalizeBcp47(input), expected, input);
  }
});

test('font-files parses cleanly in front matter without diagnostics', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'writing-systems:',
    '  ta:',
    '    font: Noto Sans Tamil',
    '    font-files:',
    '      path: fonts/',
    '      regular: NotoSansTamil-Regular.ttf',
    '      bold: NotoSansTamil-Bold.ttf',
    '      italic: NotoSansTamil-Italic.ttf',
    '      bold-italic: NotoSansTamil-BoldItalic.ttf',
    '    keyboard: keyman:tamil',
    '  tr:',
    '    font-files:',
    '      bold: MissingRegular-Bold.ttf',
    '---',
    '',
    '[தமிழ்]{.v} [evda]{lang=tr}',
    '',
  ].join('\n');
  assert.deepStrictEqual(check(src), []);
  const { frontMatter } = parseFrontMatter(src);
  assert.deepStrictEqual(resolveWritingSystem('ta', frontMatter), {
    tag: 'ta',
    font: 'Noto Sans Tamil',
    fontFiles: {
      path: 'fonts/',
      regular: 'NotoSansTamil-Regular.ttf',
      bold: 'NotoSansTamil-Bold.ttf',
      italic: 'NotoSansTamil-Italic.ttf',
      'bold-italic': 'NotoSansTamil-BoldItalic.ttf',
    },
    direction: 'ltr',
    keyboard: 'keyman:tamil',
    keyboardRef: { kind: 'keyman', id: 'tamil' },
  });
  // region-ignored borrows fontFiles alongside font, direction and keyboard
  assert.deepStrictEqual(resolveWritingSystem('ta-IN', frontMatter).fontFiles, {
    path: 'fonts/',
    regular: 'NotoSansTamil-Regular.ttf',
    bold: 'NotoSansTamil-Bold.ttf',
    italic: 'NotoSansTamil-Italic.ttf',
    'bold-italic': 'NotoSansTamil-BoldItalic.ttf',
  });
  // regular is required: without it, fontFiles is ignored
  assert.strictEqual(resolveWritingSystem('tr', frontMatter).fontFiles, undefined);
});

test('nested inline flow map parses font-files identically to block map', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'writing-systems:',
    '  ta: { font: Noto Sans Tamil, font-files: { path: fonts/, regular: R.ttf, bold: B.ttf }, keyboard: keyman:tamil }',
    '---',
    '',
    '[தமிழ்]{.v}',
    '',
  ].join('\n');
  assert.deepStrictEqual(check(src), []);
  const { frontMatter } = parseFrontMatter(src);
  assert.deepStrictEqual(resolveWritingSystem('ta', frontMatter), {
    tag: 'ta',
    font: 'Noto Sans Tamil',
    fontFiles: {
      path: 'fonts/',
      regular: 'R.ttf',
      bold: 'B.ttf',
    },
    direction: 'ltr',
    keyboard: 'keyman:tamil',
    keyboardRef: { kind: 'keyman', id: 'tamil' },
  });
});
