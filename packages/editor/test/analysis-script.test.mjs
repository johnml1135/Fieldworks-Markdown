import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFwmdEditorState,
  diagnosticsPluginKey,
  parseFwmd,
  setDiagnosticsMeta,
} from '../dist/index.js';

/** Whether cSpell on a Cyrillic word of analysis-language prose is hidden: it is when the analysis writing system is Latin. */
function hidden(analysis, ws) {
  const front = [analysis && `analysis: ${analysis}`, ws && `writing-systems:\n  ${analysis}: ${ws}`].filter(Boolean);
  const src = ['---', 'fwmd: 1', ...front, '---', '', 'Слово.'].join('\n');
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  const from = src.indexOf('Слово');
  let state = createFwmdEditorState(parsed.doc, { ignoreDiagnosticSourcesInVernacular: ['cSpell'] });
  state = state.apply(
    state.tr.setMeta(setDiagnosticsMeta, {
      version: 1,
      sourceMap: parsed.sourceMap,
      diagnostics: [{ from, to: from + 5, severity: 'info', message: 'Unknown word.', source: 'cSpell' }],
    }),
  );
  return diagnosticsPluginKey.getState(state).decorations.find().length === 0;
}

test('the analysis script comes from the tag, else from the writing-system data', () => {
  const latin = { en: true, ru: false, sr: false, 'sr-Latn': true, ka: false, hy: false, am: false,
    zh: false, az: true, 'az-IR': false, 'uz-Cyrl': false, qaa: true };
  const got = Object.fromEntries(Object.keys(latin).map((tag) => [tag, hidden(tag)]));
  assert.deepEqual(got, latin);
  assert.equal(hidden(undefined), true, 'no analysis language');
});

test('a declared right-to-left direction makes the analysis non-Latin unless the tag writes Latn', () => {
  assert.equal(hidden('qaa', '{direction: rtl}'), false);
  assert.equal(hidden('en', '{direction: rtl}'), false);
  assert.equal(hidden('en-Latn', '{direction: rtl}'), true);
});
