// A `#` heading cannot hold a line break, so the editor never shows one there (#98, seed 8).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TextSelection } from 'prosemirror-state';
import { open } from './_operate.mjs';

function edited(source, pos, act) {
  const h = open(source);
  try {
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, pos)));
    act(h);
    const breaks = [];
    h.view.state.doc.descendants((node) => {
      if (node.type.name === 'hard_break') breaks.push(node);
    });
    return { text: h.text(), breaks: breaks.length };
  } finally {
    h.destroy();
  }
}

const shiftEnter = (h) => h.pressKey(h.pmEl(), 'Enter', { shiftKey: true });

test('Shift+Enter in a heading does what Enter does', () => {
  const source = '## Hello world\n';
  const at = 1 + 'Hello wo'.length;
  const out = edited(source, at, shiftEnter);
  assert.deepEqual(out, edited(source, at, (h) => h.pressKey(h.pmEl(), 'Enter')));
  assert.equal(out.breaks, 0);
  assert.match(out.text, /^## Hello wo\n\n(## )?rld\n$/);
});

test('a line break joined into a heading is shown as the space that is written', () => {
  // `one`, a break and `two` below the heading, joined up into it
  const out = edited('# H\n\none\\\ntwo\n', 4, (h) => h.pressKey(h.pmEl(), 'Backspace'));
  assert.equal(out.breaks, 0);
  assert.equal(out.text, '# Hone two\n');
});

test('a table cell is one line too: Shift+Enter does nothing there, and a pasted break is a space', () => {
  const source = '| one two | b |\n| --- | --- |\n';
  const out = edited(source, 8, shiftEnter);
  assert.deepEqual(out, { text: source, breaks: 0 });
  const pasted = edited(source, 8, (h) => h.view.pasteHTML('<p>x<br>y</p>', new h.view.dom.ownerDocument.defaultView.Event('paste')));
  assert.equal(pasted.breaks, 0);
  assert.match(pasted.text, /^\| one x ?ytwo \| b \|\n/);
});
