// When the Current box leaves a block open, or closes one, the page shows the file as it will be opened again.
import assert from 'node:assert/strict';
import test from 'node:test';

import { redo, undo } from 'prosemirror-history';
import { NodeSelection, Selection } from 'prosemirror-state';

import { parseFwmd } from '../dist/core.js';
import { open } from './_operate.mjs';
import { sameNode } from './_same-node.mjs';

const shown = (doc) => {
  const blocks = [];
  doc.forEach((n) => blocks.push(`${n.type.name}:${n.attrs.raw || n.textContent}`));
  return blocks;
};
const gloss = '```{.gloss}\n\\tx ab\n\\ge cd\n```';
const rest = '\n\nafter\n\nlast\n';

/** The editor on `source`, with the box of its first block of `type` open. */
function openBox(source, type) {
  const h = open(source);
  let pos = null;
  h.view.state.doc.forEach((node, at) => {
    if (pos === null && node.type.name === type) pos = at;
  });
  const { doc } = h.view.state;
  const selection = doc.nodeAt(pos).isAtom ? NodeSelection.create(doc, pos) : Selection.near(doc.resolve(pos + 1));
  h.view.dispatch(h.view.state.tr.setSelection(selection));
  h.editor.setMode('current');
  return h;
}
const box = (h) => h.container.querySelector('.fwmd-current-source-input');

const cases = [
  ['a code fence left open', `one\n\n\`\`\`\ncode\n\`\`\`${rest}`, 'code_block', (t) => `${t}Z`],
  ['a gloss left open', `${gloss}${rest}`, 'gloss_block', (t) => `${t}Z`],
  ['a fence removed', `\`\`\`\ncode\n\`\`\`${rest}`, 'code_block', () => '```\ncode'],
  ['a comment left open', `one${rest}`, 'paragraph', () => '<!-- x'],
  ['a tag left open', `one${rest}`, 'paragraph', () => '<pre>'],
  ['a code fence closed', `one\n\n\`\`\`\ncode${rest}`, 'code_block', (t) => t.replace('code\n', 'code\n```\n')],
  ['a div closed', `::: note\nin${rest}`, 'fenced_div', (t) => t.replace('in\n', 'in\n:::\n')],
  ['a comment closed', `<!-- x${rest}`, 'raw_html_block', (t) => t.replace('x', 'x -->')],
];

for (const eol of ['\n', '\r\n']) {
  for (const [name, source, type, edit] of cases) {
    test(`${name} in the box: the page shows the file, and one Undo restores both (${JSON.stringify(eol)})`, () => {
      const original = source.replaceAll('\n', eol);
      const h = openBox(original, type);
      try {
        const before = shown(h.view.state.doc);
        h.typeIn(box(h), edit(box(h).value));
        h.editor.setMode('rich');
        const text = h.text();
        const after = shown(h.view.state.doc);
        assert.notEqual(text, original);
        assert.deepEqual(after, shown(parseFwmd(text).doc), JSON.stringify(text));
        assert.ok(undo(h.view.state, h.view.dispatch));
        assert.equal(h.text(), original);
        assert.deepEqual(shown(h.view.state.doc), before);
        assert.ok(redo(h.view.state, h.view.dispatch));
        assert.equal(h.text(), text);
        assert.deepEqual(shown(h.view.state.doc), after);
      } finally {
        h.destroy();
      }
    });
  }
}

test('a save while a fence is half typed keeps the box, its caret and what follows', () => {
  const h = openBox(`one\n\n\`\`\`\ncode\n\`\`\`${rest}`, 'code_block');
  try {
    h.typeIn(box(h), '```\ncode\n``');
    box(h).focus();
    box(h).setSelectionRange(11, 11);
    const text = h.editor.getText();
    assert.equal(text, `one\n\n\`\`\`\ncode\n\`\`${rest}`);
    assert.equal(box(h).value, text.slice(5, -1));
    assert.equal(box(h).selectionStart, 11);
    sameNode(h.document.activeElement, box(h));
    h.typeIn(box(h), box(h).value.replace('code\n``', 'code\n```'));
    h.editor.setMode('rich');
    assert.equal(h.text(), `one\n\n\`\`\`\ncode\n\`\`\`${rest}`);
    assert.deepEqual(shown(h.view.state.doc), shown(parseFwmd(h.text()).doc));
    assert.equal(h.view.state.doc.childCount, 4);
  } finally {
    h.destroy();
  }
});

test('Down from a box that took in the blocks below stays in the box', () => {
  const h = openBox(`\`\`\`\ncode\n\`\`\`${rest}`, 'code_block');
  try {
    h.typeIn(box(h), '```\ncode');
    box(h).focus();
    box(h).setSelectionRange(8, 8);
    h.pressKey(box(h), 'ArrowDown');
    sameNode(h.document.activeElement, box(h));
    assert.equal(box(h).value, `\`\`\`\ncode${rest}`.trimEnd());
  } finally {
    h.destroy();
  }
});

test('a div left open in the box is closed again, so the file stays as it was', () => {
  const original = `::: note\nin\n:::${rest}`;
  const h = openBox(original, 'fenced_div');
  try {
    h.typeIn(box(h), '::: note\nin');
    h.editor.setMode('rich');
    assert.equal(h.text(), original);
    assert.deepEqual(shown(h.view.state.doc), shown(parseFwmd(original).doc));
  } finally {
    h.destroy();
  }
});
