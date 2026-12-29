const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// './ws' must not reach markdown-it, directly or through another module of the package.
function importsOf(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/(?:from\s+|require\()\s*['"]([^'"]+)['"]/g)) {
    if (m[1].startsWith('.')) importsOf(path.resolve(path.dirname(file), m[1].endsWith('.js') ? m[1] : m[1] + '.js'), seen);
    else seen.add(m[1]);
  }
  return seen;
}

for (const kind of ['esm', 'cjs']) {
  for (const mod of ['ws.js', 'gloss.js']) {
    test(`dist/${kind}/${mod} imports no markdown-it`, () => {
      const all = [...importsOf(path.resolve(__dirname, '..', 'dist', kind, mod))];
      assert.deepStrictEqual(all.filter((x) => !x.startsWith('/')), []);
    });
  }
}

test('the exports map resolves ".", "./ws", "./check", "./gloss" and "./runs" for require and import', async () => {
  for (const sub of ['', '/ws', '/check', '/gloss', '/runs']) {
    const name = 'markdown-it-fwmd' + sub;
    const viaRequire = require(name);
    const viaImport = await import(name);
    assert.deepStrictEqual(Object.keys(viaRequire).sort(), Object.keys(viaImport).filter((k) => k !== 'default' || sub === '').sort().filter((k) => k !== 'module.exports'));
  }
  assert.strictEqual(typeof require('markdown-it-fwmd/ws').resolveWritingSystem, 'function');
  assert.strictEqual(typeof require('markdown-it-fwmd/check').check, 'function');
  assert.strictEqual(typeof require('markdown-it-fwmd/runs').readBlock, 'function');
  const glossMod = require('markdown-it-fwmd/gloss');
  for (const fn of ['validTag', 'wordsOfLine', 'morphsOfToken', 'parseGloss', 'parseGlossDetailed']) {
    assert.strictEqual(typeof glossMod[fn], 'function');
  }
  const rootMod = require('markdown-it-fwmd');
  for (const fn of ['trackPositions', 'checkSegments', 'placeLines', 'alignLine', 'cellsOf', 'same', 'noteLabelEnd', 'noteKey']) {
    assert.strictEqual(typeof rootMod[fn], 'function');
  }
});

test('the internals shared with runs are not part of check or gloss', () => {
  const found = { ...require('markdown-it-fwmd/check'), ...require('markdown-it-fwmd/gloss') };
  for (const name of ['checkTokens', 'checkFrontMatter', 'sortByLine', 'readGlossTiers']) {
    assert.strictEqual(found[name], undefined, name);
  }
  const parsed = found.parseGlossDetailed('\\tx-seh a\n');
  assert.deepStrictEqual(Object.keys(parsed.gloss.tiers[0]).includes('textStart'), false);
});

test('./gloss.css resolves and styles gloss tables and containers', () => {
  const cssPath = require.resolve('markdown-it-fwmd/gloss.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  for (const sel of ['.example', '.example-member', 'table.gloss', 'pre.gloss-invalid']) {
    assert.ok(css.includes(sel), sel);
  }
});
