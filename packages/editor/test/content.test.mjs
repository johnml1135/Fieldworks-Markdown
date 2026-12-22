/** Editing a block keeps everything the edit did not touch (#55). */
import assert from 'node:assert/strict';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { fwmdSyntax } from 'markdown-it-fwmd';
import { joinBackward, splitBlock } from 'prosemirror-commands';
import { EditorState, TextSelection } from 'prosemirror-state';
import { addColumnAfter, deleteColumn, deleteRow } from 'prosemirror-tables';
import { fwmdSchema, parseFwmd, serializeFwmd } from '../dist/index.js';
import { repoMarkdown } from './_random.mjs';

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

function type(source, behind, text = 'Zq') {
  const { parsed, state } = load(source);
  return serializeFwmd(state.tr.insertText(text, after(state.doc, behind)).doc, parsed).markdown;
}

/** Each row of the issue: source, the text typed after, and the source after typing there. */
const ROWS = {
  'definition above the edited paragraph': ['intro\n\n[d]: http://a.org/a\n\nsee [the docs][d] now\n', 'now'],
  'unused definitions': ['one\n\n[a]: /a\n[b]: /b\n\ntwo\n', 'two'],
  'definition at the top': ['[d]: http://a.org/a\n\nsee [d] now\n', 'now'],
  'one-word footnote before the edited paragraph': ['claim[^1].\n\n[^1]: Ibid.\n\nnext para\n', 'next'],
  'footnote mark': ['claim[^1] here\n\n[^1]: The full note text.\n', 'here'],
  'footnote text': ['claim[^1] here\n\n[^1]: The full note text.\n', 'full'],
  'cells beyond the header': ['| a | b |\n|---|---|\n| 1 | 2 | 3 |\n', '2'],
  'first of the cells beyond the header': ['| a | b |\n|---|---|\n| 1 | 2 | 3 |\n', '1'],
  'task box': ['- [ ] todo item\n- [x] done item\n', 'todo'],
  'second task box': ['- [ ] todo item\n- [x] done item\n', 'done'],
  alert: ['> [!NOTE]\n> Take care.\n', 'care'],
  'bold around code': ['x **see `code` now** y\n', 'now'],
  'italic around code': ['*a `b` c*\n', 'c'],
  'escaped entity': ['x &amp;copy; y\n', 'y'],
  'escaped parenthesis in a URL': ['[x](http://a.org/b\\(c) now\n', 'now'],
  'nested tight list': ['- a\n  - b\n  - c\n- d\n', 'b'],
  'hard wrapped lines': ['alpha beta\ngamma delta\nepsilon\n', 'gamma'],
  'underscore emphasis': ['an _em_ and __strong__ word\n', 'word'],
  'inside underscore emphasis': ['an _em_ word\n', 'em'],
  'reference link': ['see [the docs][d] now\n\n[d]: /u "T"\n', 'now'],
  'inside a reference link': ['see [the docs][d] now\n\n[d]: /u "T"\n', 'doc'],
  'non-ASCII URL': ['see [x](./தமிழ்.md) now\n', 'now'],
  'table padding': ['| A    |    B |\n|:-----|-----:|\n| one  |    2 |\n', 'one'],
  setext: ['Sub title\n---\n\nbody\n', 'Sub'],
  'closing hashes': ['## Title ##\n', 'Title'],
  'ordered markers': ['3) three\n4) four\n', 'three'],
  'quoted lazy line': ['> quoted line\nlazy continuation\n', 'lazy'],
  'CRLF and BOM': ['\uFEFF# T\r\n\r\npara one\r\npara two\r\n', 'two'],
};

for (const [name, [source, behind]] of Object.entries(ROWS)) {
  test(`typing changes only what is typed: ${name}`, () => {
    const at = source.indexOf(behind, name === 'footnote text' ? source.indexOf(']:') : 0) + behind.length;
    assert.equal(type(source, behind), source.slice(0, at) + 'Zq' + source.slice(at));
  });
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
  assert.ok(split.includes('[d]: /u') && split.includes('[e]: /e') && split.includes('[a][d]'), split);
  const { parsed, state } = load(source);
  const second = state.doc.child(0).nodeSize + 1;
  let next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, second)));
  joinBackward(next, (tr) => (next = next.apply(tr)));
  const joined = serializeFwmd(next.doc, parsed).markdown;
  assert.equal(next.doc.childCount, 1);
  assert.ok(joined.includes('[d]: /u') && joined.includes('[e]: /e') && joined.includes('[a][d]'), joined);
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
  assert.equal(serializeFwmd(tr.doc, parsed).markdown, '| a | b |\n|---|---|\n| 1 | two |\n');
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

const md = new MarkdownIt({ html: true, linkify: false }).use(fwmdSyntax);
const html = (s) => md.render(s).replace(/\s+/g, ' ');
const MARK = 'Zqxj';

/** Types in every `every`th textblock of `text`, one edit at a time, and says which edits changed something else. */
function editBlocks(name, text, every, seen = { blocks: 0, edits: 0 }) {
  const { parsed, state } = load(text);
  const before = serializeFwmd(state.doc, parsed);
  assert.equal(before.markdown, text, name);
  const failures = [];
  // Every textblock: cells, items and quoted lines as much as paragraphs.
  state.doc.descendants((node, pos) => {
    // Not a block of one space in a language: what is typed there takes the space's place in the span.
    if (!node.isTextblock || !node.textContent.trim() || !node.firstChild.isText) return true;
    if (seen.blocks++ % every) return false;
    // at the end of a footnote definition: in its label it would rightly change what the references show
    const at = node.type.name === 'note_def' ? pos + node.nodeSize - 1 : pos + 1 + Math.ceil(node.firstChild.nodeSize / 2);
    const out = serializeFwmd(state.tr.insertText(MARK, at).doc, parsed);
    seen.edits++;
    const removed = out.markdown.replace(MARK, '');
    if (removed !== text) failures.push(`${name} at ${pos}: text changed`);
    else if (html(out.markdown).replace(MARK, '').replace(/\s+/g, ' ') !== html(text)) {
      failures.push(`${name} at ${pos}: rendering changed`);
    }
    return false;
  });
  return failures;
}

test('one edit in any block of the repository Markdown leaves all other text and rendering as it was', () => {
  const extra = Object.values(ROWS).map(([text], i) => ({ name: `row ${i}`, text }));
  // Every textblock in CI, every fifth by default.
  const every = Math.max(1, Math.round(1000 / Number(process.env.FWMD_FUZZ_SEEDS ?? 200)));
  const seen = { blocks: 0, edits: 0 };
  const failures = [];
  // Left out: a fence line that is no fence, so Pandoc sticks its attributes to the backticks. An edited span that
  // was stuck to text is written in brackets.
  const skip = 'fixtures/l2-check-gloss-bad-value/input.md';
  const files = repoMarkdown().filter((f) => f.name !== skip);
  for (const { name, text } of [...files, ...extra]) failures.push(...editBlocks(name, text, every, seen));
  const { edits } = seen;
  assert.deepEqual(failures.slice(0, 5), [], `${failures.length} of ${edits} edits`);
  assert.ok(edits > 500 / every, `${edits} edits`);
});
