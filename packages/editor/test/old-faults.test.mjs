// Old editing faults found by random tests, https://github.com/johnml1135/Fieldworks-Markdown/issues/98. A fault
// that is still there has a test that expects today's wrong output, so it fails when the fault is fixed: then
// expect the right one. The numbers are the seeds that found them.
import assert from 'node:assert/strict';
import test from 'node:test';

import { TextSelection } from 'prosemirror-state';

import { open } from './_operate.mjs';

/** The text after `act`, which gets the position of a word in the document. */
function after(source, act) {
  const h = open(source);
  try {
    const at = (word) => {
      let found = -1;
      h.view.state.doc.descendants((node, pos) => {
        if (found < 0 && node.isText && node.text.includes(word)) found = pos + node.text.indexOf(word);
      });
      assert.ok(found >= 0, `${word} not in the document`);
      return found;
    };
    const caret = (pos) => h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, pos)));
    act({ view: h.view, at, caret, key: (name, opts) => h.pressKey(h.pmEl(), name, opts) });
    return h.text();
  } finally {
    h.destroy();
  }
}

test('#98, seed 94: Enter before indented code after a link definition keeps the blank line, in a fence', () => {
  const out = after('[d]: http://a.org/x "T"\n\n    indented', (e) => (e.caret(e.at('indented')), e.key('Enter')));
  assert.equal(out, '[d]: http://a.org/x "T"\n\n```\n\nindented\n```');
});

test('#98, seed 18: Enter before indented code after front matter keeps the blank line, in a fence', () => {
  const out = after('---\nfwmd: 1\n---\n\n    indented\n\nabc', (e) => (e.caret(e.at('indented')), e.key('Enter')));
  assert.equal(out, '---\nfwmd: 1\n---\n\n```\n\nindented\n```\n\nabc');
});

test('#98, seed 29: deleting the only word of a sub-item leaves the paragraph above it a paragraph', () => {
  const out = after('- \n\n  a\n  - b\n- c\n', (e) => e.view.dispatch(e.view.state.tr.delete(e.at('b'), e.at('b') + 1)));
  assert.equal(out, '- \n\n  a\n\n  -\n- c\n');
});

test('#98, seed 44: Enter on a ::: line in a code block inside a div lengthens the div fence', () => {
  const source = '::: {lang=ar}\n\n````\n```\n::: note\n`````\n\n:::';
  const out = after(source, (e) => (e.caret(e.at('::: note') + 3), e.key('Enter')));
  assert.equal(out, ':::: {lang=ar}\n\n````\n```\n:::\n note\n`````\n\n::::');
});

test('#98, seed 143: Shift+Enter before a list, heading or quote marker starts none', () => {
  for (const [rest, written] of [['- two', '\\- two'], ['# two', '\\# two'], ['1. two', '1\\. two'], ['> two', '\\> two']]) {
    const out = after(`one ${rest}`, (e) => (e.caret(e.at(rest)), e.key('Enter', { shiftKey: true })));
    assert.equal(out, `one   \n${written}`);
  }
});

// Seed 103. A `{...}` line, a paragraph or a short indented line is kept out of the list; indented code is not.
test('#98, seed 103: deleting what stands between a list and indented code fences the code', () => {
  const out = after('- a\n\nx\n\n    code\n', (e) => {
    const from = e.at('x') - 1;
    e.view.dispatch(e.view.state.tr.delete(from, from + 3));
  });
  assert.equal(out, '- a\n\n```\ncode\n```\n');
});

test('deleting what stands between a footnote definition and indented code fences the code', () => {
  const out = after('t[^a]\n\n[^a]: n\n\nx\n\n    code\n', (e) => {
    const from = e.at('x') - 1;
    e.view.dispatch(e.view.state.tr.delete(from, from + 3));
  });
  assert.equal(out, 't[^a]\n\n[^a]: n\n\n```\ncode\n```\n');
});

// White space at the start of a paragraph says nothing, and written there it can change what the line means.
test('#67: a space typed before a list item keeps the list below it nested', () => {
  for (const space of [' ', '\t', '    ']) {
    for (const eol of ['\n', '\r\n']) {
      const source = ['- one', '- two', '  - three'].join(eol);
      const out = after(source, (e) => e.view.dispatch(e.view.state.tr.insertText(space, e.at('two'))));
      assert.equal(out, source, JSON.stringify(space));
    }
  }
});

test('#67: space typed before a paragraph makes it no code block, and a marker after it starts nothing', () => {
  for (const [typed, written] of [['    ', 'two'], ['\t', 'two'], [' # ', '\\# two'], ['  - ', '\\- two']]) {
    const out = after('one\n\ntwo', (e) => e.view.dispatch(e.view.state.tr.insertText(typed, e.at('two'))));
    assert.equal(out, `one\n\n${written}`, JSON.stringify(typed));
  }
});
