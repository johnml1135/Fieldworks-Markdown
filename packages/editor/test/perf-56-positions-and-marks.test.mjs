import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';

import { EditorState } from 'prosemirror-state';

import {
  diagnosticsPlugin,
  diagnosticsPluginKey,
  getDiagnosticsAtPos,
  parseFwmd,
  serializeFwmd,
  setDiagnosticsMeta,
  wsDecorationsPlugin,
} from '../dist/index.js';

const FIXTURES_ROOT = join(import.meta.dirname, '..', '..', '..', 'fixtures');

function walkMd(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMd(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out.sort();
}

test('parseFwmd({ positions: false }) produces identical doc JSON and block metadata across all fixtures', () => {
  const files = walkMd(FIXTURES_ROOT);
  assert.ok(files.length > 0, 'expected repo fixtures');

  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const rel = relative(FIXTURES_ROOT, file);
    const withPos = parseFwmd(src, undefined, { positions: true });
    const noPos = parseFwmd(src, undefined, { positions: false });
    assert.equal(noPos.ok, withPos.ok, `ok mismatch on ${rel}`);
    if (!withPos.ok || !noPos.ok) continue;

    assert.deepEqual(noPos.doc.toJSON(), withPos.doc.toJSON(), `doc JSON mismatch on ${rel}`);
    assert.deepEqual(noPos.meta, withPos.meta, `meta mismatch on ${rel}`);
    assert.equal(noPos.trailingSep, withPos.trailingSep, `trailingSep mismatch on ${rel}`);
    assert.deepEqual(noPos.references, withPos.references, `references mismatch on ${rel}`);
    assert.equal(noPos.blockEntries.length, withPos.blockEntries.length, `blockEntries length mismatch on ${rel}`);
    for (let i = 0; i < withPos.blockEntries.length; i++) {
      const a = withPos.blockEntries[i];
      const b = noPos.blockEntries[i];
      assert.equal(b.pmFrom, a.pmFrom, `pmFrom mismatch on ${rel}[${i}]`);
      assert.equal(b.pmTo, a.pmTo, `pmTo mismatch on ${rel}[${i}]`);
      assert.equal(b.mdNormFrom, a.mdNormFrom, `mdNormFrom mismatch on ${rel}[${i}]`);
      assert.equal(b.mdNormTo, a.mdNormTo, `mdNormTo mismatch on ${rel}[${i}]`);
      assert.equal(b.raw, a.raw, `raw mismatch on ${rel}[${i}]`);
    }
  }
});

test('parseFwmd({ positions: false }) matches { positions: true } on tricky inline tokens and CRLF+BOM', () => {
  const samples = [
    '\uFEFF---\r\ntitle: T\r\n---\r\n\r\nA \\^literal\\^ and \\~sub\\~ with &amp; and \\*esc\\*.\r\n',
    'Spaces {.g} {lang=it} here.\n',
    'Hi [^a\\]b] after.\n\n[^a\\]b]: Note body.\n',
    '[click][ref] and [span]{.v lang="fr"} plus *em*{.x}.\n\n[ref]: https://example.com\n',
    'Hard break\\\n  with indent and {.a} attr.\n',
    '| A | B |\n| --- | --- |\n| \\*x\\* &amp; y | ~z~ ^w^ |\n',
  ];
  for (const src of samples) {
    const a = parseFwmd(src);
    const b = parseFwmd(src, undefined, { positions: false });
    assert.ok(a.ok && b.ok);
    assert.deepEqual(b.doc.toJSON(), a.doc.toJSON(), `doc mismatch for ${JSON.stringify(src)}`);

    // Even when parsed with positions: false, lazy sourceMap fallback stays accurate.
    const needle = a.doc.textBetween(0, a.doc.content.size, '\n', ' ');
    if (needle.includes('after')) {
      const idx = src.indexOf('after');
      assert.equal(b.sourceMap.mdToPm(idx), a.sourceMap.mdToPm(idx));
    }
  }
});

test('diagnosticsPlugin per-block placement, filtering, hover, and quick-fix map match expected behavior on >64 blocks', () => {
  const blocks = [];
  for (let i = 0; i < 40; i++) {
    blocks.push(
      `## Heading ${i}\n\n` +
        `Plain word${i} and [vernacular${i}]{.v lang="fr"} and Tamil தமிழ்${i}.\n\n` +
        `::: {.example .v}\nInside vernacular div ${i}\n:::\n\n` +
        `\`\`\`gloss\n\\tx tx${i}\n\\mb mb${i}\n\\ge ge${i}\n\\ft ft${i}\n\`\`\`\n\n` +
        `<div class="note">raw ${i}</div>\n\n` +
        `---\n\n` +
        `[^n${i}]: Footnote ${i}.\n`,
    );
  }
  const src = `---\ntitle: Marks\nwritingSystems:\n  v:\n    tag: fr\n  a:\n    tag: en\n---\n\n${blocks.join('\n')}`;
  const parsed = parseFwmd(src);
  assert.ok(parsed.ok);
  assert.ok(parsed.doc.childCount > 100);

  const findDiag = (needle, opts = {}) => {
    const from = src.indexOf(needle);
    assert.ok(from >= 0, `missing needle: ${needle}`);
    return {
      from,
      to: opts.point ? from : from + needle.length,
      severity: opts.severity ?? 'warning',
      message: `msg:${needle}`,
      source: opts.source ?? 'spellcheck',
      code: opts.code ?? needle,
    };
  };

  const diagnostics = [
    // Front matter: fwmd allowed, spellcheck suppressed (when filter on) and whole-block skipped (when filter off)
    findDiag('title: Marks', { source: 'fwmd', code: 'fm-fwmd' }),
    findDiag('title: Marks', { source: 'spellcheck', code: 'fm-spell' }),
    // Plain analysis words (kept in both modes)
    findDiag('word0', { source: 'spellcheck', code: 'plain-0' }),
    findDiag('word15', { source: 'spellcheck', code: 'plain-15' }),
    findDiag('word39', { source: 'spellcheck', code: 'plain-39' }),
    // Point diagnostic inside textblock
    findDiag('Heading 20', { point: true, source: 'fwmd', code: 'pt-h20' }),
    // Vernacular span (suppressed by spellcheck filter, kept by fwmd)
    findDiag('vernacular10', { source: 'spellcheck', code: 'vspan-spell' }),
    findDiag('vernacular10', { source: 'fwmd', code: 'vspan-fwmd' }),
    // Non-Latin script in default Latin analysis (suppressed by spellcheck filter)
    findDiag('தமிழ்12', { source: 'spellcheck', code: 'tamil-spell' }),
    // Vernacular fenced div (suppressed by spellcheck filter)
    findDiag('Inside vernacular div 5', { source: 'spellcheck', code: 'vdiv-spell' }),
    // Gloss block (top-level node deco; suppressed by spellcheck filter)
    findDiag('tx25', { source: 'spellcheck', code: 'gloss-spell' }),
    findDiag('tx25', { source: 'fwmd', code: 'gloss-fwmd' }),
    // Raw HTML block (skipped unless source === 'fwmd')
    findDiag('raw 7', { source: 'spellcheck', code: 'html-spell' }),
    findDiag('raw 7', { source: 'fwmd', code: 'html-fwmd' }),
    // EOF point diagnostic
    { from: src.length, to: src.length, severity: 'info', message: 'eof', source: 'fwmd', code: 'eof' },
  ];

  // Cross-block inline diagnostic spanning from word1 into Heading 2
  const crossFrom = src.indexOf('word1 ');
  const crossTo = src.indexOf('Heading 2') + 'Heading 2'.length;
  diagnostics.push({ from: crossFrom, to: crossTo, severity: 'error', message: 'cross', source: 'fwmd', code: 'cross-inline' });
  // Cross-block spellcheck diagnostic spanning plain word3 into vernacular3 (must be suppressed when filter on)
  const crossSpellFrom = src.indexOf('word3 ');
  const crossSpellTo = src.indexOf('vernacular3') + 'vernacular3'.length;
  diagnostics.push({ from: crossSpellFrom, to: crossSpellTo, severity: 'warning', message: 'cross-spell', source: 'spellcheck', code: 'cross-spell' });
  // Cross-block spellcheck diagnostic spanning Heading 4 across a vernacular div into Heading 5 (multi-block suppression)
  const crossDivFrom = src.indexOf('Heading 4');
  const crossDivTo = src.indexOf('Heading 5') + 'Heading 5'.length;
  diagnostics.push({ from: crossDivFrom, to: crossDivTo, severity: 'warning', message: 'cross-div-spell', source: 'spellcheck', code: 'cross-div-spell' });

  const stateNoFilter = EditorState.create({
    doc: parsed.doc,
    plugins: [wsDecorationsPlugin({}), diagnosticsPlugin({ ignoreDiagnosticSourcesInVernacular: [] })],
  }).apply(
    EditorState.create({
      doc: parsed.doc,
      plugins: [wsDecorationsPlugin({}), diagnosticsPlugin({ ignoreDiagnosticSourcesInVernacular: [] })],
    }).tr.setMeta(setDiagnosticsMeta, { diagnostics, version: 1, sourceMap: parsed.sourceMap }),
  );
  const rawCodes = new Set(diagnosticsPluginKey.getState(stateNoFilter).decorations.find().map((d) => d.spec.diagnostic.code));
  assert.ok(rawCodes.has('fm-fwmd'));
  assert.ok(!rawCodes.has('fm-spell'));
  assert.ok(!rawCodes.has('html-spell'));
  assert.ok(rawCodes.has('html-fwmd'));
  assert.ok(rawCodes.has('gloss-spell'));
  assert.ok(rawCodes.has('gloss-fwmd'));
  assert.ok(rawCodes.has('vspan-spell'));
  assert.ok(rawCodes.has('vdiv-spell'));
  assert.ok(rawCodes.has('tamil-spell'));
  assert.ok(rawCodes.has('plain-0') && rawCodes.has('plain-15') && rawCodes.has('plain-39'));
  assert.ok(rawCodes.has('pt-h20'));
  assert.ok(rawCodes.has('cross-inline'));
  assert.ok(rawCodes.has('cross-spell'));
  assert.ok(rawCodes.has('cross-div-spell'));
  assert.ok(!rawCodes.has('eof'));

  const baseFiltered = EditorState.create({
    doc: parsed.doc,
    plugins: [wsDecorationsPlugin({}), diagnosticsPlugin({ ignoreDiagnosticSourcesInVernacular: ['spellcheck'] })],
  });
  const stateFiltered = baseFiltered.apply(
    baseFiltered.tr.setMeta(setDiagnosticsMeta, { diagnostics, version: 1, sourceMap: parsed.sourceMap }),
  );
  const filteredCodes = new Set(diagnosticsPluginKey.getState(stateFiltered).decorations.find().map((d) => d.spec.diagnostic.code));
  assert.ok(filteredCodes.has('fm-fwmd'));
  assert.ok(filteredCodes.has('plain-0') && filteredCodes.has('plain-15') && filteredCodes.has('plain-39'));
  assert.ok(filteredCodes.has('pt-h20'));
  assert.ok(filteredCodes.has('vspan-fwmd'));
  assert.ok(filteredCodes.has('gloss-fwmd'));
  assert.ok(filteredCodes.has('html-fwmd'));
  assert.ok(filteredCodes.has('cross-inline'));
  assert.ok(!filteredCodes.has('cross-spell'));
  assert.ok(!filteredCodes.has('cross-div-spell'));
  assert.ok(!filteredCodes.has('vspan-spell'));
  assert.ok(!filteredCodes.has('vdiv-spell'));
  assert.ok(!filteredCodes.has('tamil-spell'));
  assert.ok(!filteredCodes.has('gloss-spell'));

  // Hover lookup finds plain-15 exactly at its PM range
  const word15Range = parsed.sourceMap.mdRangeToPm(src.indexOf('word15'), src.indexOf('word15') + 'word15'.length);
  const hovered = getDiagnosticsAtPos(stateFiltered, word15Range.from, word15Range.from);
  assert.ok(hovered.some((h) => h.diagnostic.code === 'plain-15'));

  // Quick-fix edit maps later decorations forward accurately
  const editState = stateFiltered.apply(stateFiltered.tr.insertText('LONGER_REPLACEMENT', word15Range.from, word15Range.to));
  const delta = 'LONGER_REPLACEMENT'.length - 'word15'.length;
  const word39Range = parsed.sourceMap.mdRangeToPm(src.indexOf('word39'), src.indexOf('word39') + 'word39'.length);
  const movedHits = getDiagnosticsAtPos(editState, word39Range.from + delta, word39Range.from + delta);
  assert.ok(movedHits.some((h) => h.diagnostic.code === 'plain-39'));
});

test('diagnosticsPlugin handles >64 child blocks inside a single fenced_div recursively', () => {
  const paras = [];
  for (let i = 0; i < 80; i++) {
    paras.push(`Paragraph alpha${i} inside div.`);
  }
  const src = `::: {.note}\n${paras.join('\n\n')}\n:::\n`;
  const parsed = parseFwmd(src);
  assert.ok(parsed.ok);
  assert.equal(parsed.doc.childCount, 1);

  const diags = [0, 10, 25, 40, 55, 79].flatMap((i) => {
    const needle = `alpha${i}`;
    const from = src.indexOf(needle);
    return [
      { from, to: from + needle.length, severity: 'warning', message: needle, source: 'fwmd', code: `a${i}` },
      { from, to: from + needle.length, severity: 'info', message: `${needle}-2`, source: 'fwmd', code: `b${i}` },
      { from, to: from + needle.length, severity: 'error', message: `${needle}-3`, source: 'fwmd', code: `c${i}` },
    ];
  });
  assert.ok(diags.length > 16);

  const base = EditorState.create({
    doc: parsed.doc,
    plugins: [wsDecorationsPlugin({}), diagnosticsPlugin()],
  });
  const loaded = base.apply(base.tr.setMeta(setDiagnosticsMeta, { diagnostics: diags, version: 1, sourceMap: parsed.sourceMap }));
  const placed = diagnosticsPluginKey.getState(loaded).decorations.find();
  assert.equal(placed.length, diags.length);
  const lastRange = parsed.sourceMap.mdRangeToPm(src.indexOf('alpha79'), src.indexOf('alpha79') + 'alpha79'.length);
  assert.equal(getDiagnosticsAtPos(loaded, lastRange.from, lastRange.from).length, 3);
});

test('serializeFwmd works identically when misread/asShown use positions: false', () => {
  const src = 'First paragraph.\n\nSecond paragraph with *em* text.\n\nThird paragraph.\n';
  const parsed = parseFwmd(src);
  assert.ok(parsed.ok);
  const st = EditorState.create({ doc: parsed.doc });
  const pos = src.indexOf('First') + 1 + 5;
  const edited = st.tr.insertText(' edited', pos).doc;
  const ser = serializeFwmd(edited, parsed);
  assert.equal(ser.rewritten.length, 0);
  assert.ok(ser.markdown.startsWith('First edited paragraph.'));
  assert.ok(ser.markdown.includes('Second paragraph with *em* text.'));
});
