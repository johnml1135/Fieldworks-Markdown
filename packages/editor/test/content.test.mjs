/** Editing a block keeps what the edit did not remove: definitions, cells and text (#55). */
import assert from 'node:assert/strict';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { joinBackward, splitBlock } from 'prosemirror-commands';
import { EditorState, TextSelection } from 'prosemirror-state';
import { addColumnAfter, deleteColumn, deleteRow } from 'prosemirror-tables';
import { fwmdSchema, parseFwmd, serializeFwmd } from '../dist/index.js';

function load(source) {
  const parsed = parseFwmd(source);
  assert.equal(parsed.ok, true);
  return { parsed, state: EditorState.create({ schema: fwmdSchema, doc: parsed.doc }) };
}

/** The position just after the first `text` in the document. */
function after(doc, text) {
  let found = null;
  doc.descendants((node, pos) => {
    const at = node.isText ? node.text.indexOf(text) : -1;
    if (found === null && at >= 0) found = pos + at + text.length;
  });
  assert.notEqual(found, null, `no "${text}" in the document`);
  return found;
}

test('typing in a document that holds only definitions keeps them', () => {
  const source = '[n]: /n\n\n[m]: /m';
  const { parsed, state } = load(source);
  const out = serializeFwmd(state.tr.insertText('w', 1).doc, parsed).markdown;
  assert.ok(out.includes('[n]: /n\n\n[m]: /m'));
  assert.equal(parseFwmd(out).doc.textContent, 'w');
});

function run(source, behind, command) {
  const { parsed, state } = load(source);
  let next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, after(state.doc, behind))));
  assert.equal(command(next, (tr) => (next = next.apply(tr))), true);
  return serializeFwmd(next.doc, parsed);
}

test('splitting and joining paragraphs keeps definitions and links', () => {
  const source = 'see [a][d] here\n\n[d]: /u\n\nsecond one\n\n[e]: /e\n';
  const split = run(source, 'see', splitBlock).markdown;
  assert.ok(split.includes('[d]: /u') && split.includes('[e]: /e') && split.includes('[a](/u)'), split);
  const { parsed, state } = load(source);
  const second = state.doc.child(0).nodeSize + 1;
  let next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, second)));
  joinBackward(next, (tr) => (next = next.apply(tr)));
  const joined = serializeFwmd(next.doc, parsed).markdown;
  assert.equal(next.doc.childCount, 1);
  assert.ok(joined.includes('[d]: /u') && joined.includes('[e]: /e') && joined.includes('[a](/u)'), joined);
});

test('removing a block keeps the definitions around it', () => {
  const source = 'one\n\n[a]: /a\n\ntwo\n\n[b]: /b\n\nthree\n';
  const { parsed, state } = load(source);
  const from = state.doc.child(0).nodeSize;
  const out = serializeFwmd(state.tr.delete(from, from + state.doc.child(1).nodeSize).doc, parsed).markdown;
  assert.ok(out.includes('[a]: /a') && out.includes('[b]: /b') && !out.includes('two'), out);
});

test('a heading put in a table cell keeps its text, not its marker', () => {
  const { parsed, state } = load('| a | b |\n|---|---|\n| 1 | two |\n');
  const at = after(state.doc, 'two');
  const tr = state.tr.setBlockType(at, at, fwmdSchema.nodes.heading, { level: 2 });
  assert.equal(serializeFwmd(tr.doc, parsed).markdown, '| a | b |\n| --- | --- |\n| 1 | two |\n');
});

test('emptying a nested item does not turn the text above it into a heading', () => {
  const { parsed, state } = load('- a\n  - b\n  - c\n');
  const at = after(state.doc, 'b');
  const out = serializeFwmd(state.tr.delete(at - 1, at).doc, parsed).markdown;
  assert.equal(parseFwmd(out).doc.firstChild.type.name, 'bullet_list', out);
  assert.equal(new MarkdownIt().render(out).includes('<h2>'), false, out);
});

for (const [name, command] of Object.entries({ addColumnAfter, deleteColumn, deleteRow })) {
  test(`${name} on a table with extra cells keeps them`, () => {
    const source = '| a | b |\n|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 |\n';
    const { parsed, state } = load(source);
    let next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, after(state.doc, '4'))));
    command(next, (tr) => (next = next.apply(tr)));
    const out = serializeFwmd(next.doc, parsed);
    assert.ok(out.markdown.includes('3'), out.markdown);
  });
}
