'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseGlossDetailed } = require('../dist/cjs/gloss.js');

const A = '3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31';
const base = '\\tx-seh  ab\n\\mb-seh  a-b\n\\ge-en   x-y\n';

test('\\sn parses one sense per morpheme and is kept as a tier', () => {
  const r = parseGlossDetailed(`${base}\\sn      ${A} *`, { vernacular: 'seh', analysis: 'en' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.gloss.snmorphs, [A, '*']);
  assert.ok(r.gloss.tiers.some((t) => t.marker === 'sn'));
});

test('\\sn errors: count, GUID, suffix', () => {
  const d = { vernacular: 'seh', analysis: 'en' };
  assert.equal(parseGlossDetailed(`${base}\\sn      ${A}`, d).reason, 'misaligned');
  assert.equal(parseGlossDetailed(`${base}\\sn      ${A} xyz`, d).code, 'fwmd.gloss.bad-guid');
  assert.equal(parseGlossDetailed(`${base}\\sn-en   ${A} *`, d).code, 'fwmd.gloss.bad-line');
});
