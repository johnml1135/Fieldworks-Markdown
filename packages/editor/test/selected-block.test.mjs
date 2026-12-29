/** The editor never selects a block the writer did not choose, and no letter removes a block (#245). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { redo, undo } from 'prosemirror-history';
import { NodeSelection } from 'prosemirror-state';
import { open } from './_operate.mjs';

const BLOCKS = {
  'raw HTML': '<div>x</div>',
  'an example': '```{.gloss}\n\\tx  a\n\\mb  a\n\\ge  b\n```',
  'a rule': '***',
};
const PLACES = {
  alone: (b) => `${b}\n`,
  first: (b) => `${b}\n\nTail.\n`,
  last: (b) => `Pre.\n\n${b}\n`,
  between: (b) => `Pre.\n\n${b}\n\nTail.\n`,
};

/** The blocks that hold no text, each as it stands. */
function atoms(h) {
  const found = [];
  h.view.state.doc.descendants((node) => {
    if (node.isBlock && node.isAtom) found.push(JSON.stringify(node.toJSON()));
  });
  return found;
}

/** As a browser does: a handler may take the letter, and otherwise it goes in at the selection. */
function type(h, text) {
  const before = atoms(h);
  const { view } = h;
  const { from, to } = view.state.selection;
  const insert = () => view.state.tr.insertText(text);
  if (!view.someProp('handleTextInput', (f) => f(view, from, to, text, insert))) view.dispatch(insert());
  const after = atoms(h);
  for (const block of before) assert.ok(after.includes(block), `the letter removed a block: ${h.text()}`);
}

const select = (h) => {
  let at = null;
  h.view.state.doc.descendants((node, pos) => {
    if (node.isBlock && node.isAtom) at ??= pos;
  });
  h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, at)));
};

for (const [what, block] of Object.entries(BLOCKS)) {
  for (const [where, place] of Object.entries(PLACES)) {
    const source = place(block);
    // Opening puts the caret at the start, so only a block that stands there is at risk.
    if (source.startsWith(block)) {
      test(`a letter after opening keeps ${what}, ${where}`, () => {
        const h = open(source);
        assert.ok(!(h.view.state.selection instanceof NodeSelection), 'no block is selected');
        type(h, 'q');
        assert.match(h.text(), /q/);
        h.destroy();
      });
    }
    test(`a letter after a jump keeps ${what}, ${where}`, () => {
      const h = open(source);
      h.editor.revealRange(source.indexOf(block));
      assert.ok(!(h.view.state.selection instanceof NodeSelection), 'no block is selected');
      type(h, 'q');
      assert.match(h.text(), /q/);
      undo(h.view.state, h.view.dispatch);
      type(h, 'r');
      undo(h.view.state, h.view.dispatch);
      redo(h.view.state, h.view.dispatch);
      undo(h.view.state, h.view.dispatch);
      type(h, 's');
      h.destroy();
    });
    test(`a letter after a click does nothing at ${what}, ${where}`, () => {
      const h = open(source);
      select(h);
      const before = h.view.state.doc;
      type(h, 'q');
      assert.ok(h.view.state.doc.eq(before), h.text());
      h.destroy();
    });
  }
}

// Backspace may remove or select a block; the letter after it must not.
for (const [what, above] of [
  ['raw HTML', '<p>pre</p>'],
  ['an example', BLOCKS['an example']],
  ['a rule', 'Alpha.\n\n***'],
  ['a table', '| a | b |\n| --- | --- |\n| one | two |'],
  ['a list', '- one\n- two'],
  ['text', 'Alpha.'],
]) {
  for (const tail of ['', '\nTail.\n']) {
    test(`jump, Backspace, letter: no block goes, ${what} above${tail ? ', text after' : ''}`, () => {
      const source = `${above}\n\n<div>x</div>\n${tail}`;
      const h = open(source);
      h.editor.revealRange(source.indexOf('<div>x'));
      h.pressKey(null, 'Backspace');
      type(h, 'q');
      undo(h.view.state, h.view.dispatch);
      type(h, 'r');
      h.destroy();
    });
  }
}

// A footnote definition is edited as its source, so a letter at its start would break its label.
for (const [name, source, jumpTo] of [
  ['a jump, only a definition after', 'A[^a].\n\n<div>x</div>\n\n[^a]: note\n', '<div>'],
  ['opening, only a definition after', '***\n\n[^a]: note\n', null],
  ['opening, text after the definition', '***\n\n[^a]: note\n\nA[^a].\n', null],
  ['opening, only a definition in the file', '[^a]: note\n', null],
  ['opening, a definition first', '[^a]: note\n\nA[^a].\n', null],
]) {
  test(`the label of a footnote stays: ${name}`, () => {
    const h = open(source);
    if (jumpTo) h.editor.revealRange(source.indexOf(jumpTo));
    assert.ok(!(h.view.state.selection instanceof NodeSelection), 'no block is selected');
    type(h, 'q');
    assert.match(h.text(), /q/);
    assert.match(h.text(), /^\[\^a\]: note$/m);
    h.destroy();
  });
}

test('a jump holds the range the host asked for', () => {
  const source = 'Pre.\n\n<div>x</div>\n\nTail.\n';
  const seen = [];
  const h = open(source, { onViewStateChange: (state) => seen.push(state) });
  h.editor.revealRange(source.indexOf('<div>'), source.indexOf('</div>'));
  const state = h.editor.getViewState();
  assert.deepEqual([state.anchor, state.head], [source.indexOf('<div>'), source.indexOf('</div>')]);
  h.destroy();
});
