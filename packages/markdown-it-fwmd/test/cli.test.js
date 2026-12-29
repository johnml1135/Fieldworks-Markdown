const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const CLI = resolve(__dirname, '..', 'dist', 'cjs', 'cli.js');

function runCli(args, input) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
  });
}

function parseJsonLines(text) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l));
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'fwmd-cli-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('single file render escapes raw HTML by default and passes it through with --html', () => {
  withTempDir((dir) => {
    const file = join(dir, 'doc.md');
    writeFileSync(file, 'Hello <span>world</span> [a]{lang=en}\n', 'utf8');

    const safe = runCli([file]);
    assert.strictEqual(safe.status, 0, safe.stderr);
    assert.ok(safe.stdout.includes('&lt;span&gt;world&lt;/span&gt;'), safe.stdout);
    assert.ok(safe.stdout.includes('lang="en"'), safe.stdout);
    assert.ok(safe.stdout.includes('>a</span>'), safe.stdout);

    const raw = runCli(['--html', file]);
    assert.strictEqual(raw.status, 0, raw.stderr);
    assert.ok(raw.stdout.includes('<span>world</span>'), raw.stdout);
  });
});

test('single file --check emits backwards-compatible JSON lines without file field and exits 0/1', () => {
  withTempDir((dir) => {
    const clean = join(dir, 'clean.md');
    writeFileSync(clean, '---\nfwmd: 1\n---\n\n[ok]{lang=en}\n', 'utf8');
    const rClean = runCli(['--check', clean]);
    assert.strictEqual(rClean.status, 0);
    assert.strictEqual(rClean.stdout, '');
    assert.strictEqual(rClean.stderr, '');

    const warnOnly = join(dir, 'warn.md');
    writeFileSync(warnOnly, '---\nfwmd: 1\nwriting-systems:\n  en: {font: Charis SIL}\n---\n\n[u]{lang=pt}\n', 'utf8');
    const rWarn = runCli(['--check', warnOnly]);
    assert.strictEqual(rWarn.status, 0);
    const wDiags = parseJsonLines(rWarn.stderr);
    assert.strictEqual(wDiags.length, 1);
    assert.strictEqual(wDiags[0].file, undefined);
    assert.strictEqual(wDiags[0].severity, 'warning');
    assert.strictEqual(wDiags[0].code, 'fwmd.ws.undeclared');
    assert.strictEqual(wDiags[0].line, 7);
    assert.strictEqual(wDiags[0].endLine, undefined);
    assert.strictEqual(typeof wDiags[0].column, 'number');
    assert.strictEqual(typeof wDiags[0].endColumn, 'number');
    assert.strictEqual(typeof wDiags[0].message, 'string');

    const bad = join(dir, 'bad.md');
    writeFileSync(bad, '[x]{lang=a_b}\n', 'utf8');
    const rBad = runCli(['--check', bad]);
    assert.strictEqual(rBad.status, 1);
    const bDiags = parseJsonLines(rBad.stderr);
    assert.strictEqual(bDiags.length, 1);
    assert.strictEqual(bDiags[0].file, undefined);
    assert.strictEqual(bDiags[0].severity, 'error');
    assert.strictEqual(bDiags[0].code, 'fwmd.lang.invalid-tag');
  });
});

test('--check emits endLine for multi-line diagnostics', () => {
  withTempDir((dir) => {
    const file = join(dir, 'empty-example.md');
    writeFileSync(
      file,
      ['---', 'fwmd: 1', '---', '', '::: {.example #ex-empty}', 'No gloss here.', ':::', ''].join('\n'),
      'utf8',
    );
    const r = runCli(['--check', file]);
    assert.strictEqual(r.status, 1);
    const diags = parseJsonLines(r.stderr);
    assert.strictEqual(diags.length, 1);
    assert.strictEqual(diags[0].code, 'fwmd.example.empty');
    assert.strictEqual(diags[0].line, 5);
    assert.strictEqual(diags[0].endLine, 7);
    assert.strictEqual(diags[0].column, undefined);
  });
});

test('stdin (-) works in render, --html, and --check modes', () => {
  const md = 'Hi <b>there</b> [x]{lang=en}\n';
  const rRender = runCli(['-'], md);
  assert.strictEqual(rRender.status, 0, rRender.stderr);
  assert.ok(rRender.stdout.includes('&lt;b&gt;there&lt;/b&gt;'), rRender.stdout);

  const rHtml = runCli(['--html', '-'], md);
  assert.strictEqual(rHtml.status, 0, rHtml.stderr);
  assert.ok(rHtml.stdout.includes('<b>there</b>'), rHtml.stdout);

  const rCheck = runCli(['--check', '-'], '[x]{lang=a_b}\n');
  assert.strictEqual(rCheck.status, 1);
  const diags = parseJsonLines(rCheck.stderr);
  assert.strictEqual(diags.length, 1);
  assert.strictEqual(diags[0].file, undefined);
  assert.strictEqual(diags[0].code, 'fwmd.lang.invalid-tag');

  const rCheckNamed = runCli(['--check', '--with-filename', '-'], '[x]{lang=a_b}\n');
  assert.strictEqual(rCheckNamed.status, 1);
  assert.strictEqual(parseJsonLines(rCheckNamed.stderr)[0].file, '-');
});

test('batch mode checks multiple inputs, attaches file field, and exits 1 if any has an error', () => {
  withTempDir((dir) => {
    const clean = join(dir, 'a.md');
    const warn = join(dir, 'b.md');
    const err = join(dir, 'c.md');
    writeFileSync(clean, '[ok]{lang=en}\n', 'utf8');
    writeFileSync(warn, '---\nwriting-systems:\n  en: {font: Charis SIL}\n---\n\n[u]{lang=fr}\n', 'utf8');
    writeFileSync(err, '[bad]{lang=a_b}\n', 'utf8');

    const rNoErr = runCli(['--check', clean, warn]);
    assert.strictEqual(rNoErr.status, 0);
    const d1 = parseJsonLines(rNoErr.stderr);
    assert.strictEqual(d1.length, 1);
    assert.strictEqual(d1[0].file, warn);
    assert.strictEqual(d1[0].code, 'fwmd.ws.undeclared');

    const rWithErr = runCli(['--check', clean, warn, err]);
    assert.strictEqual(rWithErr.status, 1);
    const d2 = parseJsonLines(rWithErr.stderr);
    assert.deepStrictEqual(
      d2.map((d) => [d.file, d.code, d.severity]),
      [
        [warn, 'fwmd.ws.undeclared', 'warning'],
        [err, 'fwmd.lang.invalid-tag', 'error'],
      ],
    );

    // Mixed file + stdin in batch mode
    const rMix = runCli(['--check', clean, '-'], '[s]{lang=x_y}\n');
    assert.strictEqual(rMix.status, 1);
    const dMix = parseJsonLines(rMix.stderr);
    assert.deepStrictEqual(dMix.map((d) => [d.file, d.code]), [['-', 'fwmd.lang.invalid-tag']]);

    // --with-filename on single file
    const rSingle = runCli(['--check', '--with-filename', warn]);
    assert.strictEqual(rSingle.status, 0);
    assert.strictEqual(parseJsonLines(rSingle.stderr)[0].file, warn);
  });
});

test('--ignore suppresses codes (repeatable, comma-separated, =) and updates exit status', () => {
  const src = [
    '---',
    'fwmd: 1',
    'writing-systems:',
    '  en: {font: Charis SIL}',
    '---',
    '',
    '[u]{lang=pt} [bad]{lang=a_b} [v]{.v}',
    '',
  ].join('\n');

  const rAll = runCli(['--check', '-'], src);
  assert.strictEqual(rAll.status, 1);
  assert.deepStrictEqual(
    parseJsonLines(rAll.stderr).map((d) => d.code),
    ['fwmd.ws.undeclared', 'fwmd.lang.invalid-tag', 'fwmd.lang.no-vernacular'],
  );

  const rSome = runCli(['--check', '--ignore', 'fwmd.ws.undeclared', '--ignore=fwmd.lang.invalid-tag', '-'], src);
  assert.strictEqual(rSome.status, 1);
  assert.deepStrictEqual(
    parseJsonLines(rSome.stderr).map((d) => d.code),
    ['fwmd.lang.no-vernacular'],
  );

  const rNone = runCli(
    ['--check', '--ignore', 'fwmd.ws.undeclared, fwmd.lang.invalid-tag', '--ignore', 'fwmd.lang.no-vernacular', '-'],
    src,
  );
  assert.strictEqual(rNone.status, 0);
  assert.strictEqual(rNone.stderr, '');
});

test('--vernacular, --analysis, and --host-ws pass hostWs to check() and render', () => {
  const checkSrc = [
    '---',
    'fwmd: 1',
    'writing-systems:',
    '  de: {font: Doulos SIL}',
    '---',
    '',
    '[v]{lang=seh} [a]{lang=en} [h]{lang=fr} [u]{lang=pt}',
    '',
  ].join('\n');

  const rCheck = runCli(
    ['--check', '--vernacular', 'seh', '--analysis=en', '--host-ws', '{"fr":{"font":"Charis SIL"}}', '-'],
    checkSrc,
  );
  assert.strictEqual(rCheck.status, 0);
  assert.deepStrictEqual(
    parseJsonLines(rCheck.stderr).map((d) => [d.code, d.line, d.message.includes('pt')]),
    [['fwmd.ws.undeclared', 7, true]],
  );

  // --vernacular must not overwrite properties from --host-ws for the same tag
  const renderSrc = '[hello]{lang=seh}\n';
  const rRender = runCli(
    ['--host-ws', '{"seh":{"font":"Custom Seh","direction":"rtl"}}', '--vernacular', 'seh', '-'],
    renderSrc,
  );
  assert.strictEqual(rRender.status, 0, rRender.stderr);
  assert.ok(rRender.stdout.includes('lang="seh"'), rRender.stdout);
  assert.ok(rRender.stdout.includes('dir="rtl"'), rRender.stdout);
  assert.ok(rRender.stdout.includes("font-family: 'Custom Seh'"), rRender.stdout);
});

test('-- allows filenames starting with a dash', () => {
  withTempDir((dir) => {
    const file = join(dir, '-weird.md');
    writeFileSync(file, '[ok]{lang=en}\n', 'utf8');
    const r = runCli(['--check', '--', file]);
    assert.strictEqual(r.status, 0, r.stderr);
  });
});

test('usage errors and I/O errors exit with code 2', () => {
  const cases = [
    [],
    ['--check'],
    ['--unknown', 'a.md'],
    ['--check', '--html', 'a.md'],
    ['--check', '--ignore'],
    ['--check', '--ignore', ' , '],
    ['--check', '--vernacular'],
    ['--check', '--analysis', ''],
    ['--check', '--host-ws'],
    ['--check', '--host-ws', '{not json}'],
    ['--check', '--host-ws', '[]'],
    ['--check', '--host-ws', '{"seh":"bad"}'],
    ['--check', '--host-ws', '{"seh":{"font":123}}'],
    ['--check', '--host-ws', '{"seh":{"name":true}}'],
    ['--check', '--host-ws', '{"seh":{"keyboard":[]}}'],
    ['--check', '--host-ws', '{"seh":{"direction":42}}'],
    ['--check', '--host-ws', '{"seh":{"direction":"up"}}'],
    ['--host-ws', '{"seh":{"font":123}}', '-'],
    ['--check', '--host-ws', '{"__proto__":{"font":"Evil"}}'],
    ['--check', '--host-ws', '{"constructor":{}}'],
    ['--check', '--vernacular', '__proto__'],
    ['--check', '--analysis', 'prototype'],
    ['--check', '-', '-'],
    ['a.md', 'b.md'],
    ['--with-filename', 'a.md'],
    ['--ignore', 'fwmd.ws.undeclared', 'a.md'],
    ['--check', '/nonexistent/fwmd-cli-missing-file.md'],
    ['/nonexistent/fwmd-cli-missing-file.md'],
  ];
  for (const args of cases) {
    const r = runCli(args, '');
    assert.strictEqual(r.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${r.status} (stderr: ${r.stderr})`);
    assert.ok(r.stderr.length > 0, `expected error message on stderr for ${JSON.stringify(args)}`);
  }
});
