// A new footnote is written in Rich: by the "Insert footnote" command, or by typing `[^a]` and `[^a]:`.
import assert from 'node:assert/strict';
import test from 'node:test';

import { redo, undo } from 'prosemirror-history';
import { NodeSelection, TextSelection } from 'prosemirror-state';

import { parseFwmd } from '../dist/core.js';
import { open } from './_operate.mjs';

const shown = (doc) => {
  const blocks = [];
  // The space after an empty note's colon, where the typing starts, is not read back.
  doc.forEach((n) => blocks.push(n.toString().replace(/(\]:) "\)$/, '$1")')));
  return blocks;
};

function run(source, act, eol = '\n', host = {}) {
  const h = open(source.replaceAll('\n', eol), host);
  try {
    const { view } = h;
    /** Puts the caret after `word`. */
    const after = (word) => {
      let found = -1;
      view.state.doc.descendants((node, pos) => {
        const i = found < 0 && node.isText ? node.text.indexOf(word) : -1;
        if (i >= 0) found = pos + i + word.length;
      });
      assert.ok(found >= 0, `${word} not in the document`);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, found)));
    };
    const type = (text) => {
      for (const c of text) {
        const { from, to } = view.state.selection;
        if (!view.someProp('handleTextInput', (f) => f(view, from, to, c))) view.dispatch(view.state.tr.insertText(c));
      }
    };
    const search = (from = h.pmEl()) => {
      h.pressKey(from, '/', { altKey: true, code: 'Slash' });
      const input = h.document.querySelector('.fwmd-menu-search-input');
      h.typeIn(input, 'footnote');
      return [...h.document.querySelectorAll('.fwmd-menu-search-item')].find((row) =>
        row.textContent.startsWith('Insert footnote'),
      );
    };
    const insert = () => {
      const row = search();
      assert.ok(row, 'Insert footnote is not offered');
      row.click();
    };
    const read = () => {
      const text = h.text();
      assert.deepEqual(shown(view.state.doc), shown(parseFwmd(text).doc), JSON.stringify(text));
      assert.equal(text.replaceAll(eol, '').includes('\n'), false, 'mixed line ends');
      return text.replaceAll(eol, '\n');
    };
    return act({ h, view, after, type, search, insert, read });
  } finally {
    h.destroy();
  }
}

for (const eol of ['\n', '\r\n']) {
  const name = JSON.stringify(eol);

  test(`Insert footnote adds a reference and a note with the next free number, undone in one step (${name})`, () => {
    const source = 'One two.\n\n[^1]: first\n\nAfter [^3] notes.\n';
    run(source, ({ view, after, type, insert, read }) => {
      after('One');
      insert();
      type('new note');
      assert.equal(read(), 'One[^2] two.\n\n[^1]: first\n\n[^2]: new note\n\nAfter [^3] notes.\n');
    }, eol);
    run(source, ({ view, after, insert, read }) => {
      after('One');
      insert();
      const made = read();
      assert.equal(made.replace('[^2]: \n', '[^2]:\n'), 'One[^2] two.\n\n[^1]: first\n\n[^2]:\n\nAfter [^3] notes.\n');
      assert.ok(undo(view.state, view.dispatch));
      assert.equal(read(), source);
      assert.ok(redo(view.state, view.dispatch));
      assert.equal(read(), made);
    }, eol);
  });

  test(`with no definition yet, the new one ends the document (${name})`, () => {
    run('A list:\n\n- item\n', ({ after, type, insert, read }) => {
      after('item');
      insert();
      type('note');
      assert.equal(read(), 'A list:\n\n- item[^1]\n\n[^1]: note\n');
    }, eol);
  });

  test(`typed \`[^a]\` is a reference only where \`[^a]:\` is defined (${name})`, () => {
    run('Word here.\n\n[^a]: note\n', ({ view, after, type, read }) => {
      after('Word');
      type('[^a]');
      assert.equal(read(), 'Word[^a] here.\n\n[^a]: note\n');
      assert.ok(undo(view.state, view.dispatch));
      assert.equal(view.state.doc.textContent.startsWith('Word[^a here.'), true);
    }, eol);
    run('Match here.\n\n[^a]: note\n', ({ after, type, read, view }) => {
      after('Match');
      type(' [^a-z] and [^b]');
      assert.equal(view.state.doc.child(0).textContent, 'Match [^a-z] and [^b] here.');
      assert.equal(view.state.doc.child(0).childCount, 1);
      read();
    }, eol);
  });

  test(`a line that starts with \`[^a]:\` becomes a definition (${name})`, () => {
    run('Text.\n\nnote text\n', ({ view, type, read }) => {
      let at = 0;
      view.state.doc.forEach((node, pos) => {
        if (node.textContent === 'note text') at = pos + 1;
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
      type('[^n]: ');
      assert.equal(view.state.doc.child(1).type.name, 'note_def');
      assert.equal(read(), 'Text.\n\n[^n]: note text\n');
      assert.ok(undo(view.state, view.dispatch));
      assert.equal(view.state.doc.child(1).type.name, 'paragraph');
    }, eol);
    run('Text.\n\nx\n', ({ after, type, view }) => {
      after('x');
      type('[^n]: ');
      assert.equal(view.state.doc.child(1).type.name, 'paragraph');
    }, eol);
  });
}

test('the slash menu offers Insert footnote, and one Undo takes the note back', () => {
  run('Word\n', ({ h, view, after, type, read }) => {
    after('Word');
    type(' /foot');
    h.pressKey(h.pmEl(), 'Enter');
    assert.equal(read().replace('[^1]: \n', '[^1]:\n'), 'Word [^1]\n\n[^1]:\n');
    assert.ok(undo(view.state, view.dispatch));
    assert.equal(view.state.doc.childCount, 1);
  }, '\n', { controls: 'more' });
});

test('the command is not offered where a reference cannot stand', () => {
  const source = '---\nfwmd: 1\nvernacular: swh\n---\n\n```\ncode\n```\n\nSome `inline` and [link](x).\n\n'
    + '```{.gloss}\n\\tx ab\n\\mb ab\n\\ge cd\n```\n\n[^a]: note\n';
  run(source, ({ h, view, after, search, read, type }) => {
    for (const word of ['cod', 'inli', 'lin', 'not']) {
      after(word);
      assert.equal(search(), undefined, word);
      h.pressKey(h.document.querySelector('.fwmd-menu-search-input'), 'Escape');
    }
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)));
    after('Some');
    const cell = h.pmEl().querySelector('[data-fwmd-cell="ge"]');
    cell.tabIndex = 0; // jsdom does not focus contenteditable
    cell.focus();
    assert.equal(search(cell)?.getAttribute('aria-disabled'), 'true', 'gloss cell');
    h.pressKey(h.document.querySelector('.fwmd-menu-search-input'), 'Escape');
    let gloss = -1;
    view.state.doc.forEach((node, pos) => {
      if (node.type.name === 'gloss_block') gloss = pos;
    });
    view.focus();
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, gloss)));
    assert.equal(search(), undefined, 'gloss selected');
    h.pressKey(h.document.querySelector('.fwmd-menu-search-input'), 'Escape');
    // Code keeps what is typed.
    after('inli');
    type('[^a]');
    assert.match(read(), /`inli\[\^a\]ne`/);
  });
});

test('a read-only editor takes no footnote', () => {
  run('Word\n\n[^a]: note\n', ({ h, after, type, search, read }) => {
    h.editor.setEditable(false);
    after('Word');
    assert.equal(search(), undefined);
    type('[^a]');
    assert.equal(read(), 'Word\n\n[^a]: note\n');
  });
});

for (const [where, source] of [
  ['an unclosed div', 'Word\n\n::: note\nin\n'],
  ['a quoted definition', '> Word\n>\n> [^1]: quoted\n\nafter\n'],
  ['a definition with a continuation', 'Word\n\n[^1]: first\n\n    second\n\nafter\n'],
  ['a table', '| Word |\n|---|\n| b |\n'],
  ['a heading', '# Word\n'],
  ['no final line end', 'Word'],
]) {
  test(`a new footnote in a file with ${where} is read back as shown, and undone exactly`, () => {
    run(source, ({ h, view, after, type, insert, read }) => {
      after('Word');
      insert();
      type('note');
      const text = read();
      assert.match(text, /Word\[\^\d\]/);
      assert.match(text, /\[\^\d\]: note/);
      while (undo(view.state, view.dispatch));
      assert.equal(h.text(), source);
    });
  });
}

// A reference that comes to start a block, directly before a `:`, must not be written as a definition.
const DEF = '\n\n[^a]: note\n';
for (const [where, before] of [
  ['a paragraph', ''],
  ['a list item', '- '],
  ['a quote', '> '],
  ['a div', '::: x\n'],
  ['a second line', 'un\\\n'],
]) {
  for (const eol of ['\n', '\r\n']) {
    const end = where === 'a div' ? '\n:::' : '';
    test(`a reference that starts ${where} before a colon stays a reference (${JSON.stringify(eol)})`, () => {
      // By Insert footnote.
      run(`${before}: colon first${end}\n`, ({ view, insert, read }) => {
        let at = -1;
        view.state.doc.descendants((node, pos) => {
          if (at < 0 && node.isText && node.text.includes(':')) at = pos + node.text.indexOf(':');
        });
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
        insert();
        assert.match(read(), /\[\^1\]\\: colon first/);
      }, eol);
      // By deleting the words between them.
      run(`${before}mot[^a]: colon${end}${DEF}`, ({ view, read }) => {
        let at = -1;
        view.state.doc.descendants((node, pos) => {
          if (at < 0 && node.isText && node.text.includes('mot')) at = pos + node.text.indexOf('mot');
        });
        view.dispatch(view.state.tr.delete(at, at + 3));
        assert.match(read(), /\[\^a\]\\: colon/);
      }, eol);
      // By putting a reference before the colon, as a paste or drag does, after up to three spaces.
      for (const indent of ['', '   ']) {
        run(`${before}: colon${end}${DEF}`, ({ h, view, read }) => {
          let at = -1;
          view.state.doc.descendants((node, pos) => {
            if (at < 0 && node.isText && node.text.includes(':')) at = pos + node.text.indexOf(':');
          });
          const { schema } = view.state;
          const ref = schema.nodes.note_ref.create({ raw: '[^a]' });
          view.dispatch(view.state.tr.insert(at, indent ? [schema.text(indent), ref] : ref));
          // The spaces are not read back, as before this change.
          const text = indent ? h.text() : read();
          assert.match(text, /\[\^a\]\\: colon/);
          const blocks = shown(parseFwmd(text).doc).join(' ');
          assert.match(blocks, /note_ref, ": colon"/);
          assert.equal(blocks.match(/note_def/g).length, 1);
        }, eol);
      }
    });
  }
}

test('a definition the user wrote, and a colon after a reference in mid-line, are left as they are', () => {
  run(`see[^a]: this${DEF}`, ({ after, type, read }) => {
    after('this');
    type('!');
    assert.equal(read(), `see[^a]: this!${DEF}`);
  });
  run(`[^a]\\: typed${DEF}`, ({ after, type, read }) => {
    after('typed');
    type('!');
    assert.equal(read(), `[^a]\\: typed!${DEF}`);
  });
});
