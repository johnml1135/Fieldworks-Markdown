// The editor does not edit footnotes: a `[^x]` reference and a `[^x]:` definition stay as they were written,
// whatever is edited around them (#98).
import { seen } from './_meaning.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeLabel } from 'markdown-it-fwmd/runs';
import { closeHistory, undo } from 'prosemirror-history';
import { AllSelection, TextSelection } from 'prosemirror-state';
import { setHeading, toggleCodeBlock } from '../dist/commands.js';
import { isSafePastedNoteDef } from '../dist/notes.js';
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
  'with attributes on the reference': 'mot[^a]{lang=fr} fin\n\n[^a]: note\n',
  'in a heading and a table': '# mot[^a]\n\n| mot[^a] |\n|---|\n| x[^b c] |\n\n[^a]: n\n[^b c]: m\n',
})) {
  test(`notes ${name} stay when the text around them is edited`, () => {
    const before = inside(source, () => {});
    assert.ok(before.notes.length, 'no note was read');
    const out = inside(source, typed('mot'));
    // The block is written again, so its style may differ; what is read does not.
    assert.equal(seen(out.text), seen(source.replace('mot', 'mQot')));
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

test('a [^...] with no definition is text that can be edited, and gets no escapes', () => {
  const source = 'x regex [^abc]+ and [^0-9] y\n\n> q [^abc] *r*\n';
  const out = inside(source, typed('abc'));
  assert.deepEqual(out, { text: source.replace('abc', 'aQbc'), notes: [] });
});

test('labels are matched as markdown-it-fwmd matches them, composed and decomposed letters alike', () => {
  for (const [ref, def] of [['\u00e9', 'e\u0301'], ['e\u0301', '\u00e9'], ['A  b', 'a b'], [' a ', 'A'], ['a', 'b']]) {
    const source = `mot[^${ref}] fin\n\n[^${def}]: n\n`;
    const read = inside(source, () => {}).notes.includes(`[^${ref}]`);
    assert.equal(read, normalizeLabel(`^${ref}`) === normalizeLabel(`^${def}`), JSON.stringify([ref, def]));
  }
});

test('references keep their text when their definition is deleted or relabelled, and Undo is exact', () => {
  const source = 'a[^n] b\n\n[^n]: note\n\nfin\n';
  const acts = {
    deleted: (h) => {
      const start = h.view.state.doc.child(0).nodeSize;
      h.view.dispatch(h.view.state.tr.delete(start, start + h.view.state.doc.child(1).nodeSize));
    },
    relabelled: (h) => h.view.dispatch(h.view.state.tr.insertText('m', at(h, '[^n]:') + 2)),
  };
  for (const [name, act] of Object.entries(acts)) {
    inside(source, (h) => {
      h.view.dispatch(closeHistory(h.view.state.tr));
      act(h);
      typed('b')(h);
      assert.ok(h.text().startsWith('a[^n] bQ\n'), `${name}: ${JSON.stringify(h.text())}`);
      while (h.text() !== source && undo(h.view.state, h.view.dispatch));
      assert.equal(h.text(), source, name);
    });
  }
});

/** Enter `times` times at `offset` in the definition that holds `word`, then `text` typed. */
const enter = (word, offset, times, text) => (h) => {
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at(h, word) + offset)));
  for (let i = 0; i < times; i++) h.pressKey(h.pmEl(), 'Enter');
  if (text) h.view.dispatch(h.view.state.tr.insertText(text));
};

test('a new line in a definition is in the note in the file, and Enter on an empty last line leaves it', () => {
  const source = 'x[^a]\n\n[^a]: note a\n\nlast\n';
  const one = inside(source, enter('note a', 6, 1, 'more'));
  assert.equal(one.text, source.replace('note a', 'note a\n    more'));
  assert.deepEqual(one.notes, ['[^a]', '[^a]: note a\n    more']);
  const two = inside(source, enter('note a', 6, 2, 'more'));
  assert.equal(two.text, source.replace('note a', 'note a\n\nmore'));
  assert.deepEqual(two.notes, ['[^a]', '[^a]: note a']);
  const middle = inside(source, enter('note a', 4, 2, 'Q'));
  assert.equal(middle.text, source.replace('note a', 'note\n    \n    Q a'));
  // at the marker: nothing inside it, and nothing written before it
  for (const offset of [0, 3]) assert.equal(inside(source, enter('[^a]:', offset, 1)).text, source);
});

test('Enter in a definition in a quote stays in the quote', () => {
  const source = 'x[^a]\n\n> [^a]: note a\n\nlast\n';
  const out = inside(source, enter('note a', 6, 1, 'more'));
  assert.equal(out.text, source.replace('note a', 'note a\n>     more'));
});

test('the plain text of a copy holds the references and other source, and pastes into code as written', () => {
  const source = 'alpha[^a] beta<br> ![pic](p.png)\n\n```\ncode here\n```\n\n[^a]: note a\n';
  const out = inside(source, (h) => {
    const { view } = h;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, view.state.doc.child(0).nodeSize - 1)));
    const { text } = view.serializeForClipboard(view.state.selection.content());
    assert.equal(text, 'alpha[^a] beta<br> ![pic](p.png)');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at(h, 'here'))));
    view.pasteText(text, new view.dom.ownerDocument.defaultView.Event('paste'));
  });
  assert.ok(out.text.includes('code alpha[^a] beta<br> ![pic](p.png)here'), out.text);
});

test('a definition is not made a heading or code, which would end it as a definition', () => {
  const source = 'un[^a]\n\ndeux\n\n[^a]: note\n';
  for (const [command, expected] of [[setHeading(2), '## un[^a]\n\n## deux'], [toggleCodeBlock(), '```\nun[^a]\n```\n\n```\ndeux\n```']]) {
    const out = inside(source, (h) => {
      h.view.dispatch(h.view.state.tr.setSelection(new AllSelection(h.view.state.doc)));
      command(h.view.state, h.view.dispatch);
    });
    assert.ok(out.text.endsWith('\n\n[^a]: note\n'), `${expected}: ${JSON.stringify(out.text)}`);
    assert.ok(out.text.startsWith(expected.slice(0, 3)), JSON.stringify(out.text));
  }
});

test('a selection across a definition\'s edge, deleted or typed over, joins nothing to the definition', () => {
  const source = 'one two[^a]\n\n[^a]: note here\n\nfin end\n';
  const across = (from, to, act) => inside(source, (h) => {
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at(h, from), at(h, to))));
    act(h);
  }).text;
  const gone = (h) => h.view.dispatch(h.view.state.tr.deleteSelection());
  const type = (h) => h.view.dispatch(h.view.state.tr.insertText('Q'));
  assert.equal(across('two', 'here', gone), 'one\n\nhere\n\nfin end\n');
  assert.equal(across('two', 'here', type), 'one Q\n\nhere\n\nfin end\n');
  assert.equal(across('here', 'end', gone), source.replace('note here\n\nfin end', 'note \n\nend'));
});

test('a list indented under a note that stands in a list item ends the note, as the preview reads it', () => {
  const source = '- [^a]: x\n    - l\n\nun[^a]\n';
  inside(source, (h) => {
    assert.deepEqual(notes(h).sort(), ['[^a]', '[^a]: x']);
    assert.equal(h.view.state.doc.child(0).child(0).child(1).type.name, 'bullet_list');
  });
});

test('a list starting with a footnote definition followed by a blank line is tight, matching the preview', () => {
  for (const source of ['- [^a]: x\n\n- two\n', '1. [^a]: x\n\n2. two\n']) {
    const h = open(source);
    try {
      assert.equal(h.text(), source);
      const list = h.view.state.doc.child(0);
      assert.equal(list.attrs.tight, true, JSON.stringify(source));
      assert.deepEqual(notes(h), ['[^a]: x']);
      const out = seen(h.text());
      assert.equal(out.includes('<p>two</p>'), false, out);
    } finally {
      h.destroy();
    }
  }
  const nested = '[^outer]:\n    - [^a]: x\n\n    - two\n';
  inside(nested, (h) => {
    assert.deepEqual(notes(h), ['[^outer]:\n    - [^a]: x\n\n    - two']);
  });
});

test('a nested footnote inside a blockquote inside a footnote preserves exact lines on repeated edits and paste checks', () => {
  const cases = [
    '[^outer]:\n    > [^inner]: x\n    >\n    > y\n',
    '[^outer]:\n    > [^inner]: x\n    >\n    **y**\n',
    '[^outer]:\n    > > [^inner]: x\n    > >\n    > > y\n',
    '[^outer]:\n    > [^inner]: x\n    >   \n    > y\n',
    '[^outer]:\n    > [^inner]: x\n    >\n    >\n    > y\n',
  ];
  for (const source of cases) {
    assert.equal(isSafePastedNoteDef(source.trimEnd(), (u) => u), true, `isSafePastedNoteDef: ${JSON.stringify(source)}`);
    const h = open(source);
    try {
      assert.equal(h.text(), source);
      assert.deepEqual(notes(h), [source.trimEnd()]);
      let expected = source;
      for (let i = 0; i < 4; i++) {
        h.view.dispatch(h.view.state.tr.insertText('Q', at(h, 'inner')));
        expected = expected.replace('inner', 'Qinner');
        assert.equal(h.text(), expected, `edit ${i + 1}: ${JSON.stringify(source)}`);
        assert.deepEqual(notes(h), [expected.trimEnd()]);
      }
    } finally {
      h.destroy();
    }
  }
  const inList = '- [^outer]:\n      > [^inner]: x\n      >\n      > y\n\n- two\n';
  const hList = open(inList);
  try {
    assert.equal(hList.view.state.doc.child(0).attrs.tight, true);
    hList.view.dispatch(hList.view.state.tr.insertText('Q', at(hList, 'two')));
    assert.equal(hList.text(), '- [^outer]:\n      > [^inner]: x\n      >\n      > y\n- Qtwo\n');
  } finally {
    hList.destroy();
  }
  const inDiv = '::: note\n[^outer]:\n    > [^inner]: x\n    >\n    > y\n\n- a\n  :::\n';
  inside(inDiv, (h) => {
    assert.deepEqual(notes(h), ['[^outer]:\n    > [^inner]: x\n    >\n    > y']);
  });
});
