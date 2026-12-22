import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { history, undo } from 'prosemirror-history';
import { EditorState } from 'prosemirror-state';

import {
  detectMergeConflict,
  fwmdSchema,
  parseFwmd,
  serializeFwmd,
} from '@fwmd/editor/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const fixturesDir = path.join(repoRoot, 'fixtures');
const srcDir = path.resolve(__dirname, '../src');

function collectFixtureInputs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFixtureInputs(full, out);
    else if (entry.name === 'input.md') out.push(full);
  }
  return out.sort();
}

function applyChanges(text, changes) {
  let out = text;
  const sorted = [...changes].sort((a, b) => b.from - a.from);
  for (const c of sorted) {
    out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  }
  return out;
}

function findTextOffset(doc, needle) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isText && node.text) {
      const idx = node.text.indexOf(needle);
      if (idx >= 0) {
        found = pos + idx;
        return false;
      }
    }
    return true;
  });
  return found;
}

function collectTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(full, out);
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

test('0. Headless boundary: src/ has zero vscode, node:*, or react imports', () => {
  const files = collectTsFiles(srcDir);
  assert.ok(files.length >= 10);
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    const rel = path.relative(srcDir, f);
    assert.equal(/\bfrom\s+['"](?:vscode|node:[^'"]+|react)['"]/.test(content), false, `Forbidden import in ${rel}`);
    assert.equal(/\brequire\(['"](?:vscode|node:[^'"]+|react)['"]\)/.test(content), false, `Forbidden require in ${rel}`);
  }
});

test('1 & 2a. All fixtures parse without throwing and untouched round-trip is 100% byte-identical', () => {
  const inputs = collectFixtureInputs(fixturesDir);
  assert.ok(inputs.length >= 50, `Expected >=50 fixtures, found ${inputs.length}`);
  for (const file of inputs) {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = parseFwmd(raw);
    assert.equal(parsed.ok, true, `Failed to parse ${path.relative(repoRoot, file)}`);
    const serialized = serializeFwmd(parsed.doc, parsed);
    assert.equal(
      serialized.markdown,
      raw,
      `Round-trip mismatch on ${path.relative(repoRoot, file)}`,
    );
    assert.equal(serialized.blockChanges.length, 0);
  }
  console.log(`  [spike] Parsed and byte-identical round-tripped ${inputs.length} fixtures`);
});

test('2b. Torture-test document with BOM, CRLF, extension attrs, motif fences, gloss, nested divs, and edge cases round-trips byte-identically', () => {
  const torture =
    '\uFEFF' +
    [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      'record: motif-9876',
      'writing-systems:',
      '  ar: {direction: rtl, font: Scheherazade New}',
      '---',
      '',
      'Plain text with &#x20; entity, \\*escaped\\* stars, and [ndapalita]{.v bold=on custom-style=Heading p6=foo}.',
      '',
      '* bullet one',
      '* bullet two',
      '',
      '|  form  |  gloss  |',
      '|:-------|--------:|',
      '|  palit |  buy    |',
      '',
      '```motif-query',
      'SELECT * FROM lexicon WHERE headword = "palit"',
      '```',
      '',
      '```{.gloss #ex-valid}',
      '\\tx-seh  ndapalita',
      '\\mb-seh  nda- pa- lit -a',
      '\\ge-en   1SG- PST- buy -FV',
      '\\ft-en   \'I bought (it).\'',
      '```',
      '',
      '```{.gloss #ex-invalid}',
      'not a tier line',
      '```',
      '',
      ':::: {.example #ex-grp}',
      '',
      '::: {lang=ar dir=rtl}',
      '',
      'مرحبا [بكم]{lang=ar}.',
      '',
      ':::',
      '',
      '```{.gloss #ex-sub}',
      '\\tx-seh  mwana',
      '\\ft-en   \'child\'',
      '```',
      '',
      '::::',
      '',
      'See [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.',
      '',
      '[ref-link]: https://example.org "Reference"',
      '',
      'Trailing paragraph with [ref-link] and no trailing newline',
    ].join('\r\n');

  const parsed = parseFwmd(torture);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.hasBom, true);
  assert.equal(parsed.eol, '\r\n');

  const serialized = serializeFwmd(parsed.doc, parsed);
  assert.equal(serialized.markdown, torture);
  assert.equal(serialized.blockChanges.length, 0);

  // Empty & front-matter-only docs
  for (const edge of ['', '   \n\n', '---\nfwmd: 1\n---\n', '---\r\nfwmd: 1\r\n---', '\uFEFF---\r\nfwmd: 1\r\n---\r\n']) {
    const p = parseFwmd(edge);
    assert.equal(p.ok, true);
    const s = serializeFwmd(p.doc, p);
    assert.equal(s.markdown, edge);
  }
});

test('3. Single-word edit via EditorState + Transaction + prosemirror-history undo', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '* Untouched bullet 1',
    '* Untouched bullet 2',
    '',
    'The verb [ndapalita]{.v bold=on custom-style=Verb} means [to buy]{.a} in [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.',
    '',
    '|  untouched  |  table  |',
    '|-------------|---------|',
    '|  cell       |  pad    |',
    '',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);

  let state = EditorState.create({
    schema: fwmdSchema,
    doc: parsed.doc,
    plugins: [history()],
  });

  // Edit "means" -> "signifies" inside the middle paragraph
  const pos = findTextOffset(state.doc, 'means');
  assert.ok(pos > 0);
  const tr = state.tr.insertText('signifies', pos, pos + 'means'.length);
  state = state.apply(tr);

  const edited = serializeFwmd(state.doc, parsed);
  assert.notEqual(edited.markdown, src);
  assert.equal(edited.blockChanges.length, 1);
  assert.equal(applyChanges(src, edited.blockChanges), edited.markdown);

  // Untouched blocks stay byte-for-byte identical
  assert.ok(edited.markdown.includes('* Untouched bullet 1\n* Untouched bullet 2'));
  assert.ok(edited.markdown.includes('|  untouched  |  table  |\n|-------------|---------|\n|  cell       |  pad    |'));
  // Edited block preserves .v, .a, extraAttrs, guid=
  assert.ok(
    edited.markdown.includes(
      'The verb [ndapalita]{.v bold=on custom-style=Verb} signifies [to buy]{.a} in [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.',
    ),
  );
  // Narrow change covers at most the edited paragraph
  assert.ok(edited.blockChanges[0].insert.length < 40);

  // Undo restores exact original string byte-for-byte
  let undoneState = state;
  const didUndo = undo(state, (undoTr) => {
    undoneState = state.apply(undoTr);
  });
  assert.equal(didUndo, true);

  const afterUndo = serializeFwmd(undoneState.doc, edited);
  assert.equal(afterUndo.markdown, src);
  assert.equal(applyChanges(edited.markdown, afterUndo.blockChanges), src);
});

test('4. Insert and delete blocks keep all remaining untouched blocks byte-for-byte identical', () => {
  const src = [
    '* First list item (star bullet)',
    '',
    '|  custom  |  padding  |',
    '|----------|-----------|',
    '|  a       |  b        |',
    '',
    'Final [word]{.v p6=42} here.',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);

  let state = EditorState.create({ schema: fwmdSchema, doc: parsed.doc });

  // Insert a new paragraph before block 0
  const newPara = fwmdSchema.nodes.paragraph.create(null, fwmdSchema.text('Inserted lead paragraph.'));
  state = state.apply(state.tr.insert(0, newPara));
  const afterInsert = serializeFwmd(state.doc, parsed);

  assert.ok(afterInsert.markdown.startsWith('Inserted lead paragraph.\n\n* First list item (star bullet)'));
  assert.ok(afterInsert.markdown.includes('|  custom  |  padding  |'));
  assert.ok(afterInsert.markdown.includes('Final [word]{.v p6=42} here.'));
  assert.equal(applyChanges(src, afterInsert.blockChanges), afterInsert.markdown);

  // Delete the middle table block
  let tableFrom = -1;
  let tableTo = -1;
  state.doc.forEach((child, offset) => {
    if (child.type.name === 'table') {
      tableFrom = offset;
      tableTo = offset + child.nodeSize;
    }
  });
  assert.ok(tableFrom >= 0);
  state = state.apply(state.tr.delete(tableFrom, tableTo));
  const afterDelete = serializeFwmd(state.doc, afterInsert);

  assert.equal(
    afterDelete.markdown,
    'Inserted lead paragraph.\n\n* First list item (star bullet)\n\nFinal [word]{.v p6=42} here.',
  );
  assert.equal(applyChanges(afterInsert.markdown, afterDelete.blockChanges), afterDelete.markdown);
});

test('5. Merge conflict detection refuses outside fences and ignores inside fenced code blocks', () => {
  const conflict1 = '---\nfwmd: 1\n---\n\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n';
  assert.equal(detectMergeConflict(conflict1), 5);
  const res1 = parseFwmd(conflict1);
  assert.equal(res1.ok, false);
  if (!res1.ok) {
    assert.equal(res1.reason, 'merge-conflict');
    assert.equal(res1.line, 5);
  }

  const insideFence = [
    '# Documentation',
    '',
    '```diff',
    '<<<<<<< HEAD',
    'foo',
    '=======',
    'bar',
    '>>>>>>> main',
    '```',
    '',
    '~~~~',
    '=======',
    '~~~~',
    '',
    'Clean paragraph.',
  ].join('\n');
  assert.equal(detectMergeConflict(insideFence), null);
  const res2 = parseFwmd(insideFence);
  assert.equal(res2.ok, true);
  if (res2.ok) {
    assert.equal(serializeFwmd(res2.doc, res2).markdown, insideFence);
  }

  const setextH1 = 'Heading\n=======\n\nBody text.\n';
  assert.equal(detectMergeConflict(setextH1), null);
  const res3 = parseFwmd(setextH1);
  assert.equal(res3.ok, true);
  if (res3.ok) {
    assert.equal(serializeFwmd(res3.doc, res3).markdown, setextH1);
  }
});

test('5b. Edited table preserves column alignment colons while untouched tables stay byte-identical', () => {
  const src = [
    '|  untouched  |  right  |',
    '|:------------|--------:|',
    '|  a          |  b      |',
    '',
    '| L | C | R | N |',
    '|:---|:---:|---:|---|',
    '| 1 | 2 | 3 | 4 |',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const pos = findTextOffset(parsed.doc, '2');
  assert.ok(pos > 0);
  const state = EditorState.create({ schema: fwmdSchema, doc: parsed.doc });
  const tr = state.tr.insertText('two', pos, pos + 1);
  const next = state.apply(tr);
  const serialized = serializeFwmd(next.doc, parsed);

  assert.ok(serialized.markdown.startsWith('|  untouched  |  right  |\n|:------------|--------:|\n|  a          |  b      |'));
  // The edited table keeps the delimiter row as its author wrote it.
  assert.ok(serialized.markdown.includes('| L | C | R | N |\n|:---|:---:|---:|---|\n| 1 | two | 3 | 4 |'));
});

test('6. SourceMap accuracy across RTL Arabic, Tamil, .v/.a/lang=, guid= links, bold, emoji/surrogates, CRLF + BOM, and post-edit shifting', () => {
  const src =
    '\uFEFF' +
    [
      '---',
      'fwmd: 1',
      'vernacular: seh',
      'analysis: en',
      '---',
      '',
      'First paragraph to edit.',
      '',
      'Arabic [مرحبا]{lang=ar dir=rtl} Tamil [தமிழ்]{lang=ta} **bold** emoji 👋🏽 [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.',
    ].join('\r\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  const map0 = parsed.sourceMap;

  const targets = ['مرحبا', 'தமிழ்', 'bold', '👋🏽', 'palit', '.'];
  for (const needle of targets) {
    const pmFrom = findTextOffset(parsed.doc, needle);
    // Avoid matching '.' in "First paragraph to edit." by searching in block 2 for '.'
    let targetPm = pmFrom;
    if (needle === '.') {
      const lastChildOffset = parsed.doc.child(0).nodeSize + parsed.doc.child(1).nodeSize;
      const lastChild = parsed.doc.child(2);
      const localIdx = lastChild.textContent.lastIndexOf('.');
      assert.ok(localIdx >= 0);
      targetPm = lastChildOffset + 1 + localIdx;
    }
    assert.ok(targetPm > 0, `Could not find "${needle}" in PM doc`);

    const mdRange = map0.pmRangeToMd(targetPm, targetPm + needle.length);
    assert.equal(src.slice(mdRange.from, mdRange.to), needle, `pmRangeToMd mismatch for "${needle}"`);

    const backPm = map0.mdRangeToPm(mdRange.from, mdRange.to);
    assert.deepEqual(backPm, { from: targetPm, to: targetPm + needle.length }, `mdRangeToPm mismatch for "${needle}"`);

    const lc = map0.offsetToLineChar(mdRange.from);
    assert.equal(lc.line, 8);
    assert.equal(map0.lineCharToOffset(lc.line, lc.character), mdRange.from);
  }

  // Now edit block 1 ("First paragraph to edit." -> "First paragraph was edited cleanly.")
  let state = EditorState.create({ schema: fwmdSchema, doc: parsed.doc });
  const editPos = findTextOffset(state.doc, 'to edit');
  state = state.apply(state.tr.insertText('was edited cleanly', editPos, editPos + 'to edit'.length));
  const serialized = serializeFwmd(state.doc, parsed);
  const map1 = serialized.sourceMap;

  // Verify downstream block shifted accurately in CRLF + BOM output
  for (const needle of ['مرحبا', 'தமிழ்', 'bold', '👋🏽', 'palit']) {
    const pmFrom = findTextOffset(serialized.doc, needle);
    const mdRange = map1.pmRangeToMd(pmFrom, pmFrom + needle.length);
    assert.equal(
      serialized.markdown.slice(mdRange.from, mdRange.to),
      needle,
      `Post-edit pmRangeToMd mismatch for "${needle}"`,
    );
    const backPm = map1.mdRangeToPm(mdRange.from, mdRange.to);
    assert.deepEqual(backPm, { from: pmFrom, to: pmFrom + needle.length });
  }

  // Container blocks & nested spans: fenced_div, blockquote, list_item, table, nested ws
  const containerSrc = [
    '::: {lang=ar dir=rtl}',
    '',
    'Nested [outer [inner]{.v}]{lang=en} text.',
    '',
    ':::',
    '',
    '> Quoted [word]{.a}.',
    '',
    '- List [item]{.v} here',
    '',
    '| col1 | col2 |',
    '|------|------|',
    '| [cell]{.v} | val |',
  ].join('\n');
  const cp = parseFwmd(containerSrc);
  assert.equal(cp.ok, true);
  const cm = cp.sourceMap;
  for (const needle of ['outer ', 'inner', 'word', 'item', 'cell', 'val']) {
    const pmFrom = findTextOffset(cp.doc, needle);
    assert.ok(pmFrom > 0, `Could not find "${needle}" in container doc`);
    const mdRange = cm.pmRangeToMd(pmFrom, pmFrom + needle.length);
    assert.equal(containerSrc.slice(mdRange.from, mdRange.to), needle, `Container pmRangeToMd mismatch for "${needle}"`);
    assert.deepEqual(cm.mdRangeToPm(mdRange.from, mdRange.to), { from: pmFrom, to: pmFrom + needle.length });
  }

  // Editing paragraph with nested spans preserves nested span syntax
  let cState = EditorState.create({ schema: fwmdSchema, doc: cp.doc });
  const outerPos = findTextOffset(cState.doc, 'text.');
  cState = cState.apply(cState.tr.insertText('edited.', outerPos, outerPos + 'text.'.length));
  const cSer = serializeFwmd(cState.doc, cp);
  assert.ok(cSer.markdown.includes('Nested [outer [inner]{.v}]{lang=en} edited.'));
});

test('7. Large-document performance benchmark (full 1 MB with FWMD_BENCH=1)', () => {
  const header = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    'writing-systems:',
    '  seh: {name: Sena, font: Charis SIL, direction: ltr}',
    '  ar: {name: Arabic, font: Scheherazade New, direction: rtl}',
    '  ta: {name: Tamil, font: Noto Serif Tamil, direction: ltr}',
    '---',
    '',
  ].join('\n');

  const section = [
    '## Section Heading',
    '',
    'In Sena [ndapalita]{.v} means [I bought]{.a}, compare Arabic [مرحبا بكم]{lang=ar dir=rtl} and Tamil [தமிழ் இலக்கணம்]{lang=ta} with **bold** and [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.',
    '',
    '- List item with [mwana]{.v} and *emphasis*',
    '- Second item with `inline-code` and [mbuzi]{.v}',
    '',
    '```{.gloss}',
    '\\tx-seh  ndapalita',
    '\\mb-seh  nda- pa- lit -a',
    '\\ge-en   1SG- PST- buy -FV',
    '\\ft-en   \'I bought (it).\'',
    '```',
    '',
  ].join('\n');

  const targetBytes = process.env.FWMD_BENCH === '1' ? 1_020_000 : 120_000;
  const minBytes = process.env.FWMD_BENCH === '1' ? 1_000_000 : 100_000;
  const chunks = [header];
  let totalBytes = Buffer.byteLength(header, 'utf8');
  while (totalBytes < targetBytes) {
    chunks.push(section);
    totalBytes += Buffer.byteLength(section, 'utf8');
  }
  const bigDoc = chunks.join('\n');
  assert.ok(Buffer.byteLength(bigDoc, 'utf8') >= minBytes);

  const t0 = performance.now();
  const parsed = parseFwmd(bigDoc);
  const parseMs = performance.now() - t0;
  assert.equal(parsed.ok, true);

  const t1 = performance.now();
  const untouched = serializeFwmd(parsed.doc, parsed);
  const untouchedSerializeMs = performance.now() - t1;
  assert.equal(untouched.markdown, bigDoc);

  // Measure median of 10 edits across middle/end paragraphs
  const editTimes = [];
  let curState = EditorState.create({ schema: fwmdSchema, doc: parsed.doc });
  let curPrev = parsed;
  const childCount = parsed.doc.childCount;
  const sampleTargets = [];
  for (let i = Math.floor(childCount / 2); i < childCount && sampleTargets.length < 10; i++) {
    if (parsed.doc.child(i).type.name === 'paragraph') {
      let pmOffset = 0;
      for (let j = 0; j < i; j++) pmOffset += parsed.doc.child(j).nodeSize;
      sampleTargets.push(pmOffset + 3);
    }
  }
  assert.equal(sampleTargets.length, 10);

  for (let k = 0; k < sampleTargets.length; k++) {
    const pos = sampleTargets[k] + k; // each prior edit inserts 1 char 'x'
    curState = curState.apply(curState.tr.insertText('x', pos, pos));
    const ts = performance.now();
    const res = serializeFwmd(curState.doc, curPrev);
    editTimes.push(performance.now() - ts);
    assert.equal(res.blockChanges.length, 1);
    curPrev = res;
  }
  editTimes.sort((a, b) => a - b);
  const singleEditSerializeMs = (editTimes[4] + editTimes[5]) / 2;

  // 100 SourceMap lookups across blocks
  const map = curPrev.sourceMap;
  const allParagraphPositions = [];
  let runningPm = 0;
  for (let i = 0; i < curPrev.doc.childCount; i++) {
    const ch = curPrev.doc.child(i);
    if (ch.type.name === 'paragraph') {
      allParagraphPositions.push(runningPm + 5);
    }
    runningPm += ch.nodeSize;
  }
  const lookupPmPositions = [];
  const lookupCount = Math.min(100, allParagraphPositions.length);
  const step = Math.max(1, Math.floor(allParagraphPositions.length / lookupCount));
  for (let i = 0; i < allParagraphPositions.length && lookupPmPositions.length < lookupCount; i += step) {
    lookupPmPositions.push(allParagraphPositions[i]);
  }
  assert.equal(lookupPmPositions.length, lookupCount);

  const mdOffsets = [];
  const t2 = performance.now();
  for (const pm of lookupPmPositions) {
    mdOffsets.push(map.pmToMd(pm));
  }
  const pmToMdMs = performance.now() - t2;

  const t3 = performance.now();
  for (let i = 0; i < mdOffsets.length; i++) {
    const back = map.mdToPm(mdOffsets[i]);
    assert.equal(back, lookupPmPositions[i]);
  }
  const mdToPmMs = performance.now() - t3;

  console.log(
    `  [spike] 1MB benchmark (${(Buffer.byteLength(bigDoc, 'utf8') / 1024).toFixed(1)} KiB, ${parsed.doc.childCount} top blocks):`,
    {
      parseMs: +parseMs.toFixed(2),
      untouchedSerializeMs: +untouchedSerializeMs.toFixed(2),
      singleEditSerializeMs: +singleEditSerializeMs.toFixed(2),
      pmToMdMs: +pmToMdMs.toFixed(2),
      mdToPmMs: +mdToPmMs.toFixed(2),
      lookups: lookupPmPositions.length,
    },
  );
});

test('8. A picture with no guid and a picture with a guid both keep path, caption and attributes through parse and serialise', () => {
  const sources = [
    '![A hut](pictures/hut.jpg)\n',
    '![A hut](pictures/hut.jpg){guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}\n',
    'Inline ![A well](pictures/well.png "Well"){.wide} here.\n',
  ];
  for (const src of sources) {
    const parsed = parseFwmd(src);
    assert.equal(parsed.ok, true);
    let img = null;
    parsed.doc.descendants((n) => {
      if (n.type.name === 'image') img = n;
    });
    assert.ok(img, `image node kept: ${src}`);
    assert.ok(img.attrs.src.startsWith('pictures/'));
    assert.ok(img.attrs.alt);
    // untouched: source reused
    assert.equal(serializeFwmd(parsed.doc, parsed).markdown, src);
    // rebuilt blocks carry no source origin, so the image serialiser itself must reproduce the text
    const rebuilt = parsed.doc.type.create(
      parsed.doc.attrs,
      parsed.doc.content.content.map((b) => b.type.create(b.attrs, b.content, b.marks)),
    );
    assert.equal(serializeFwmd(rebuilt, parsed).markdown, src);
  }
});

test('8b. Editing a neighbouring paragraph leaves picture lines byte-identical', () => {
  const pics = '![A *small* hut](pictures/hut.jpg){.wide width=50%}\n\n![A hut](pictures/hut.jpg){guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}\n';
  const parsed = parseFwmd(`First paragraph.\n\n${pics}`);
  assert.equal(parsed.ok, true);
  const kids = parsed.doc.content.content.slice();
  kids[0] = kids[0].type.create(kids[0].attrs, fwmdSchema.text('Changed.'));
  const edited = parsed.doc.type.create(parsed.doc.attrs, kids);
  assert.equal(serializeFwmd(edited, parsed).markdown, `Changed.\n\n${pics}`);
  // and with the picture paragraphs rebuilt too, the image serialiser gives the same text
  const rebuilt = parsed.doc.type.create(
    parsed.doc.attrs,
    kids.map((b) => b.type.create(b.attrs, b.content, b.marks)),
  );
  assert.equal(serializeFwmd(rebuilt, parsed).markdown, `Changed.\n\n${pics}`);
});
