const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { check } = require('markdown-it-fwmd/check');

const ROOT = resolve(__dirname, '..', '..', '..');
const SCRIPT = resolve(ROOT, 'scripts', 'build-conformance-bundle.mjs');
const BUNDLE_PATH = resolve(ROOT, 'conformance', 'bundle.json');

test('conformance/bundle.json is in sync with fixtures/', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--check'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr || r.stdout);
});

test('conformance/bundle.json metadata and entries are valid and directly consumable by check()', () => {
  const bundle = JSON.parse(readFileSync(BUNDLE_PATH, 'utf8'));
  assert.strictEqual(bundle.schemaVersion, 1);
  assert.strictEqual(typeof bundle.specVersion, 'string');
  assert.ok(bundle.specVersion.length > 0);
  assert.ok(Array.isArray(bundle.fixtures));
  assert.strictEqual(bundle.fixtureCount, bundle.fixtures.length);
  assert.ok(bundle.fixtures.length > 0);

  let prevId = '';
  let checkedDiagCount = 0;
  let checkedCleanCount = 0;
  for (const f of bundle.fixtures) {
    assert.strictEqual(typeof f.id, 'string');
    assert.ok(prevId < f.id, `fixtures not sorted by code unit: ${prevId} >= ${f.id}`);
    prevId = f.id;
    assert.match(f.level, /^l[0-3]$/);
    assert.strictEqual(typeof f.markdown, 'string');

    if (f.expectedDiagnostics !== undefined) {
      const st = f.status?.['check-markdown-it-fwmd'] ?? 'pass';
      if (st === 'untested') continue;
      const actual = check(f.markdown).map((d) => {
        const out = { severity: d.severity, code: d.code, line: d.line };
        if (d.column !== undefined) out.column = d.column;
        if (d.endColumn !== undefined) out.endColumn = d.endColumn;
        return out;
      });
      const projected = actual
        .map((a, i) => {
          const exp = f.expectedDiagnostics[i];
          if (!exp) return a;
          const out = {};
          for (const k of Object.keys(a)) if (k in exp) out[k] = a[k];
          return out;
        });
      if (st === 'xfail') {
        assert.notDeepStrictEqual(projected, f.expectedDiagnostics, `xfail case now passes, update fixtures/status.yaml: ${f.id}`);
      } else {
        assert.deepStrictEqual(projected, f.expectedDiagnostics, `diagnostic mismatch for ${f.id}`);
      }
      checkedDiagCount++;
    } else if (!f.id.includes('-check-')) {
      assert.deepStrictEqual(check(f.markdown), [], `expected clean check() for ${f.id}`);
      checkedCleanCount++;
    }
  }
  assert.ok(checkedDiagCount > 0);
  assert.ok(checkedCleanCount > 0);
});
