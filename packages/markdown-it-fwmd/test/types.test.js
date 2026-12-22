const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('the types of every published entry compile for ES modules and CommonJS, libraries checked', () => {
  const tsc = require.resolve('typescript/bin/tsc');
  const files = ['entries.mts', 'entries.cts'].map((f) => path.join(__dirname, 'types', f));
  const args = ['--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2022', '--types', 'node', ...files];
  const r = spawnSync(process.execPath, [tsc, ...args], { encoding: 'utf8', cwd: path.join(__dirname, '..') });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});
