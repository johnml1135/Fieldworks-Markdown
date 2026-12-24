// What is left of #67: lists a removal leaves side by side stay two, and a break that is not saved is not shown.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { NodeSelection, TextSelection } from 'prosemirror-state';

import { parseFwmd } from '../dist/index.js';
import { open } from './_operate.mjs';

const blocks = (doc) => {
  const out = [];
  doc.forEach((node) => out.push(node.type.name));
  return out;
};

const startOf = (doc, index) => {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return pos;
};

function removeBlock(h, index) {
  const { view } = h;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, startOf(view.state.doc, index))));
  h.pressKey(h.pmEl(), 'Backspace');
}

/** The file after `act` in LF and CRLF, that it reads as what is shown, and that one Undo restores it. */
function check(source, act, expected) {
  for (const eol of ['\n', '\r\n']) {
    const h = open(source.replaceAll('\n', eol));
    try {
      act(h);
      assert.equal(h.text(), expected.replaceAll('\n', eol));
      assert.deepEqual(blocks(parseFwmd(h.text()).doc), blocks(h.view.state.doc), 'reads as shown');
      h.pressKey(h.pmEl(), 'z', { ctrlKey: true });
      assert.equal(h.text(), source.replaceAll('\n', eol), 'one Undo');
    } finally {
      h.destroy();
    }
  }
}

describe('a removal between two lists', () => {
  for (const [name, between] of [['a heading', '## T'], ['a paragraph', 'words']]) {
    test(`of ${name} keeps them two`, () => {
      check(`- a\n\n${between}\n\n- b\n`, (h) => removeBlock(h, 1), '- a\n\n<!-- -->\n\n- b\n');
    });
  }

  test('of a heading between numbered lists keeps them two', () => {
    check('1. a\n\n## T\n\n1. b\n', (h) => removeBlock(h, 1), '1. a\n\n<!-- -->\n\n1. b\n');
  });

  test('of a heading in a quote keeps them two', () => {
    const h = open('> - a\n>\n> ## T\n>\n> - b\n');
    try {
      const { view } = h;
      let at = -1;
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading') at = pos;
      });
      view.dispatch(view.state.tr.delete(at, at + view.state.doc.nodeAt(at).nodeSize));
      assert.equal(h.text(), '> - a\n>\n> <!-- -->\n>\n> - b\n');
    } finally {
      h.destroy();
    }
  });

  /** Empties the block between the lists, leaving the caret in it, then does `then`. */
  const empty = (h, then) => {
    const { view } = h;
    const from = startOf(view.state.doc, 1);
    const to = from + view.state.doc.child(1).nodeSize;
    view.dispatch(view.state.tr.delete(from + 1, to - 1));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from + 1)));
    then?.(h);
  };
  const lists = (h) => blocks(parseFwmd(h.text()).doc).filter((name) => name === 'bullet_list').length;
  for (const [name, between, then] of [
    ['a heading emptied', '## T', null],
    ['an emptied heading made a paragraph', '## T', (h) => h.pressKey(h.pmEl(), '0', { ctrlKey: true, altKey: true, code: 'Digit0' })],
    ['a paragraph emptied', 'words', null],
  ]) {
    test(`${name} does not join them`, () => {
      for (const eol of ['\n', '\r\n']) {
        const source = `- a\n\n${between}\n\n- b\n`.replaceAll('\n', eol);
        const h = open(source);
        try {
          empty(h, then);
          assert.equal(lists(h), 2, JSON.stringify(h.text()));
          assert.equal(blocks(h.view.state.doc).filter((n) => n === 'bullet_list').length, 2);
          for (let i = 0; i < 4 && h.text() !== source; i++) h.pressKey(h.pmEl(), 'z', { ctrlKey: true });
          assert.equal(h.text(), source, 'Undo');
        } finally {
          h.destroy();
        }
      }
    });
  }

  test('of a paragraph that holds only a picture keeps them two', () => {
    check('- a\n\n## T\n\n![](x.png)\n\n- b\n', (h) => removeBlock(h, 1), '- a\n\n![](x.png)\n\n- b\n');
    check('- a\n\n![](x.png)\n\n- b\n', (h) => removeBlock(h, 1), '- a\n\n<!-- -->\n\n- b\n');
  });

  test('leaves an item ended in a list, which splits it, without a comment', () => {
    const h = open('- a\n- b\n');
    try {
      const { view } = h;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
      h.pressKey(h.pmEl(), 'Enter');
      h.pressKey(h.pmEl(), 'Enter');
      assert.ok(!h.text().includes('<!--'), JSON.stringify(h.text()));
    } finally {
      h.destroy();
    }
  });

  test('of that comment joins them, as the file then does', () => {
    check('- a\n\n<!-- -->\n\n- b\n', (h) => removeBlock(h, 1), '- a\n- b\n');
  });

  test('adds nothing where the file keeps the lists apart itself', () => {
    check('- a\n\nT\n\n* b\n', (h) => removeBlock(h, 1), '- a\n\n* b\n');
  });

  test('replacing emphasized text between two lists with a space keeps them two', () => {
    const h = open('- a\n\n*x*\n\n- b\n');
    try {
      const { view } = h;
      let pPos = -1;
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'paragraph' && node.textContent === 'x') pPos = pos;
      });
      assert.ok(pPos >= 0);
      view.dispatch(view.state.tr.insertText(' ', pPos + 1, pPos + 2));
      assert.ok(h.text().includes('<!-- -->'), JSON.stringify(h.text()));
      assert.equal(lists(h), 2, JSON.stringify(h.text()));
    } finally {
      h.destroy();
    }
  });
});

describe('a line break at the edge of a paragraph', () => {
  const unsaved = (h) => h.pmEl().querySelectorAll('br.fwmd-unsaved-break').length;
  for (const [where, pos, typed] of [['end', 4, 'one\\\nX\n\ntwo\n'], ['start', 1, 'Xone\n\ntwo\n']]) {
    test(`at the ${where} is shown while the caret is there, and not after`, () => {
      const h = open('one\n\ntwo\n');
      try {
        const { view } = h;
        const to = (at) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
        to(pos);
        h.pressKey(h.pmEl(), 'Enter', { shiftKey: true });
        assert.equal(h.text(), 'one\n\ntwo\n');
        assert.equal(unsaved(h), 0);
        to(view.state.doc.content.size - 1);
        assert.equal(unsaved(h), 1);
        to(pos + 1);
        assert.equal(unsaved(h), 0);
        view.dispatch(view.state.tr.insertText('X'));
        to(view.state.doc.content.size - 1);
        assert.equal(h.text(), typed);
        assert.equal(unsaved(h), where === 'start' ? 1 : 0);
      } finally {
        h.destroy();
      }
    });
  }
});

describe('typing again between two lists that an emptied paragraph left', () => {
  /** The caret at the end of the paragraph that says `words`. */
  const caretAfter = (h, words) => {
    const { view } = h;
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === words) at = pos + 1 + node.content.size;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
  };
  const rubOut = (h, times) => {
    for (let i = 0; i < times; i++) {
      const { from } = h.view.state.selection;
      h.view.dispatch(h.view.state.tr.delete(from - 1, from));
    }
  };
  const type = (h, words) => {
    for (const ch of words) h.view.dispatch(h.view.state.tr.insertText(ch));
  };
  /** Undoes or redoes until the file is `wanted`, and says whether it got there. */
  const step = (h, key, wanted) => {
    for (let i = 0; i < 12 && h.text() !== wanted; i++) h.pressKey(h.pmEl(), key, { ctrlKey: true });
    return h.text();
  };
  const run = (source, act, expected) => {
    for (const eol of ['\n', '\r\n']) {
      const [before, after] = [source, expected].map((t) => t.replaceAll('\n', eol));
      const h = open(before);
      try {
        act(h);
        assert.equal(h.text(), after);
        assert.equal(step(h, 'z', before), before, 'Undo');
        assert.equal(step(h, 'y', after), after, 'Redo');
      } finally {
        h.destroy();
      }
    }
  };
  const retype = (h) => {
    caretAfter(h, 'old');
    rubOut(h, 3);
    assert.ok(h.text().includes('<!-- -->'), 'kept apart while empty');
    type(h, 'new');
  };

  test('takes the comment away again', () => {
    run('- a\n\nold\n\n- b\n', retype, '- a\n\nnew\n\n- b\n');
  });

  test('takes it away in a quote too', () => {
    run('> - a\n>\n> old\n>\n> - b\n', retype, '> - a\n>\n> new\n>\n> - b\n');
  });

  test('takes it away when a block is put where the empty paragraph was', () => {
    run(
      '- a\n\nold\n\n- b\n',
      (h) => {
        caretAfter(h, 'old');
        rubOut(h, 3);
        const { view } = h;
        const at = view.state.selection.from - 1;
        const heading = view.state.schema.nodes.heading.create({ level: 2 }, view.state.schema.text('T'));
        view.dispatch(view.state.tr.replaceWith(at, at + 2, heading));
      },
      '- a\n\n## T\n\n- b\n',
    );
  });

  for (const [where, source, expected] of [
    ['before', '- a\n\nwords\n\n<!-- -->\n\n- b\n', '- a\n\nwordsX\n\n<!-- -->\n\n- b\n'],
    ['after', '- a\n\n<!-- -->\n\nwords\n\n- b\n', '- a\n\n<!-- -->\n\nwordsX\n\n- b\n'],
  ]) {
    test(`leaves a comment the file had with text ${where} it`, () => {
      run(
        source,
        (h) => {
          caretAfter(h, 'words');
          type(h, 'X');
        },
        expected,
      );
    });
  }
});
