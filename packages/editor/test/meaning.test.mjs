/**
 * A file saved by the Rich editor still means what it meant. Only meaning is compared, never our style, so these hold
 * for any writer (see `write` in _meaning.mjs). Pandoc's half is conformance/test_writer_meaning.py.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { EditorState } from 'prosemirror-state';

import { fwmdSchema } from '../dist/core.js';
import { corpus, gitHubMarks, KNOWN, parse, places, rewrite, seen, typeAt, TYPED, UNSEEN, wordsGone, write } from './_meaning.mjs';

const docs = corpus();

/** Exactly the known faults: a new one fails, and so does one that is gone, to be taken off the list. */
function onlyKnown(check, failures) {
  const known = Object.keys(KNOWN[check] ?? {});
  assert.deepEqual(failures.filter((f) => !known.includes(f)), [], `new faults of "${check}"`);
  assert.deepEqual(known.filter((f) => !failures.includes(f)), [], `"${check}" now passes these: take them off meaning-known-faults.json`);
}

test('1. open without editing: every byte the same', () => {
  const changed = [];
  // Nothing but white space or front matter is a document too.
  const edges = ['', '   \n\n', '---\nfwmd: 1\n---\n', '---\r\nfwmd: 1\r\n---'].map((text) => ({ name: JSON.stringify(text), text }));
  for (const { name, text } of [...docs, ...edges]) {
    for (const source of [text, `\uFEFF${text.replace(/\r?\n/g, '\r\n')}`]) {
      const parsed = parse(source);
      if (write(parsed.doc, parsed) !== source) changed.push(name);
    }
  }
  onlyKnown('open', changed);
});

test('2. every block written: the same HTML, GitHub marks readable, and a second writing changes nothing', () => {
  const rendering = [];
  const marks = [];
  const twice = [];
  for (const { name, text } of docs) {
    const out = rewrite(text);
    if (seen(out) !== seen(text)) rendering.push(name);
    if (gitHubMarks(out) !== gitHubMarks(text)) marks.push(name);
    if (rewrite(out) !== out) twice.push(name);
  }
  onlyKnown('rewrite', rendering);
  onlyKnown('rewriteMarks', marks);
  onlyKnown('twice', twice);
});

test('3. a word typed in any textblock changes only that word', () => {
  const failures = { typedRendering: [], typedWords: [], typedBlocks: [], typedMarks: [] };
  let edits = 0;
  for (const { name, text } of docs) {
    const parsed = parse(text);
    const was = seen(text);
    for (const place of places(parsed.doc)) {
      const out = write(typeAt(parsed.doc, place.at), parsed);
      const without = out.replace(TYPED, '');
      const id = `${name}: ${place.name}`;
      edits++;
      if (!out.includes(TYPED) || seen(out).replaceAll(TYPED, '') !== was) failures.typedRendering.push(id);
      if (wordsGone(text, without).length) failures.typedWords.push(id);
      if (gitHubMarks(without) !== gitHubMarks(text)) failures.typedMarks.push(id);
      // The other top-level blocks are still there byte for byte, in order.
      let from = 0;
      const lf = out.replace(/\r\n/g, '\n');
      const kept = parsed.blockEntries.every((entry, i) => {
        if (i === place.top) return true;
        const found = lf.indexOf(entry.raw, from);
        from = found + entry.raw.length;
        return found >= 0;
      });
      if (!kept) failures.typedBlocks.push(id);
    }
  }
  assert.ok(edits > 1000, `${edits} edits`);
  for (const [check, found] of Object.entries(failures)) onlyKnown(check, found);
});

test('4. what renders to nothing stays in the file exactly once after an edit beside it', () => {
  const failures = [];
  const extra = fwmdSchema.node('paragraph', null, fwmdSchema.text(TYPED));
  for (const [name, [source, ...kept]] of Object.entries(UNSEEN)) {
    const parsed = parse(source);
    const { doc } = parsed;
    // Typing in each textblock, and a new paragraph after each top-level block.
    const edited = places(doc).map((p) => typeAt(doc, p.at));
    let at = 0;
    doc.forEach((node) => edited.push(EditorState.create({ doc }).tr.insert((at += node.nodeSize), extra).doc));
    for (const next of edited) {
      const out = write(next, parsed).replace(TYPED, '');
      for (const part of kept) if (out.split(part).length !== 2) failures.push(`${name}: ${part}`);
    }
  }
  onlyKnown('unseen', [...new Set(failures)]);
});
