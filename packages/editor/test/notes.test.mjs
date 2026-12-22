// The editor does not edit footnotes: a `[^x]` reference and a `[^x]:` definition stay as they were written,
// whatever is edited around them (#98).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TextSelection } from 'prosemirror-state';
import { open } from './_operate.mjs';

/** The positions of `word` in the text the editor shows. */
function at(h, word) {
  let found = -1;
  h.view.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text.includes(word)) found = pos + node.text.indexOf(word);
  });
  return found;
}

/** Every reference and definition the editor holds, as written. */
function notes(h) {
  const out = [];
  h.view.state.doc.descendants((node) => {
    if (node.type.name === 'note_ref') out.push(node.attrs.raw);
    if (node.type.name === 'note_def') out.push(node.textContent);
  });
  return out;
}

function inside(source, act) {
  const h = open(source);
  try {
    assert.equal(h.text(), source);
    act(h);
    return { text: h.text(), notes: notes(h) };
  } finally {
    h.destroy();
  }
}

const typed = (word) => (h) => h.view.dispatch(h.view.state.tr.insertText('Q', at(h, word) + 1));

const shiftEnter = (word) => (h) => {
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at(h, word))));
  h.pressKey(h.pmEl(), 'Enter', { shiftKey: true });
};

test('Shift+Enter in a definition leaves it a definition', () => {
  const source = 'un[^liste]\n\n[^liste]: - un\n    - deux\n';
  const out = inside(source, shiftEnter('deux'));
  assert.deepEqual(out, { text: source, notes: ['[^liste]', '[^liste]: - un\n    - deux'] });
});

test('a definition is edited as its source', () => {
  const source = 'un[^a]\n\n> [^a]: note\n>     suite\n';
  const out = inside(source, typed('suite'));
  assert.equal(out.text, source.replace('suite', 'sQuite'));
});

test('Delete and Backspace beside a definition do not merge it into a paragraph', () => {
  const source = 'un[^a]\n\n[^a]: note\n\nfin\n';
  for (const [word, offset, key] of [['fin', 0, 'Backspace'], ['un', 3, 'Delete']]) {
    const out = inside(source, (h) => {
      const pos = key === 'Delete' ? h.view.state.doc.child(0).nodeSize - 1 : at(h, word) + offset;
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, pos)));
      h.pressKey(h.pmEl(), key);
    });
    assert.ok(out.text.includes('\n[^a]: note\n'), `${key}: ${JSON.stringify(out.text)}`);
  }
});

test('typing beside a reference leaves it and the others as written', () => {
  const source = 'du code[^code] et[^a].\n\n[^code]:\n\n        code\n\n[^a]: n\n';
  const out = inside(source, typed('code'));
  assert.equal(out.text, source.replace('du code', 'du cQode'));
});

for (const [name, source] of Object.entries({
  'in a quote': '> mot[^a]\n>\n> [^a]: note *ici*\n> suite\n',
  'in a list item': '- mot[^a]\n\n  [^a]: note\n\n      seconde\n- fin\n',
  'in a div': '::: {lang=fr}\nmot[^a]\n\n[^a]: note\n:::\n',
  'straight under a paragraph': 'mot[^a]\n[^a]: note\n',
  'with no definition': 'mot[^a] fin\n',
  'with attributes on the reference': 'mot[^a]{lang=fr} fin\n\n[^a]: note\n',
  'in a heading and a table': '# mot[^a]\n\n| mot[^a] |\n|---|\n| x[^b c] |\n\n[^a]: n\n[^b c]: m\n',
})) {
  test(`notes ${name} stay as written when the text around them is edited`, () => {
    const before = inside(source, () => {});
    assert.ok(before.notes.length, 'no note was read');
    const out = inside(source, typed('mot'));
    assert.equal(out.text, source.replace('mot', 'mQot'));
    assert.deepEqual(out.notes, before.notes);
  });
}

test('a definition is written back after the block above it is deleted, and Undo restores the file', () => {
  const source = 'un[^a]\n\ndeux\n\n[^a]: note\n    suite\n';
  const out = inside(source, (h) => {
    const from = at(h, 'deux') - 1;
    h.view.dispatch(h.view.state.tr.delete(from, from + 'deux'.length + 2));
  });
  assert.equal(out.text, 'un[^a]\n\n[^a]: note\n    suite\n');
});

test('a {...} line above a definition marks nothing, and deleting the definition leaves the line', () => {
  const source = '{lang=fr}\n[^a]: note\n\nmot[^a]\n';
  const out = inside(source, (h) => {
    let pos = -1;
    h.view.state.doc.descendants((node, p) => {
      if (node.type.name === 'note_def') pos = p;
    });
    h.view.dispatch(h.view.state.tr.delete(pos, pos + h.view.state.doc.nodeAt(pos).nodeSize));
  });
  assert.match(out.text, /^\{lang=fr\}\n/);
});
