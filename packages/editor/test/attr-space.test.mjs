// A `{...}` that marks only a space, or is written straight after its text, stays as the author typed it while
// the text beside it is edited.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { NodeSelection, TextSelection } from 'prosemirror-state';

import { toggleCodeBlock } from '../dist/index.js';
import { open } from './_operate.mjs';

const PLACES = {
  paragraph: (t) => t,
  item: (t) => `- ${t}`,
  quote: (t) => `> ${t}`,
  cell: (t) => `| h |\n| --- |\n| ${t} |`,
};

/** Runs `act` on an editor holding `source`; checks that Undo gives `source` back exactly and Redo the result. */
function after(source, act) {
  const h = open(source);
  try {
    const { view } = h;
    const at = (word, offset = 0) => {
      let found = -1;
      view.state.doc.descendants((node, pos) => {
        const i = found < 0 && node.isText ? node.text.indexOf(word) : -1;
        if (i >= 0) found = pos + i + offset;
      });
      assert.ok(found >= 0, `${word} not in the document`);
      return found;
    };
    const select = (from, to = from) =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    const key = (name, opts) => h.pressKey(h.pmEl(), name, opts);
    act({
      h,
      view,
      at,
      select,
      key,
      // the caret at the very end of the block that holds `word`, then typing
      end: (word) => select(view.state.doc.resolve(at(word)).end()),
      type: (text) => {
        for (const c of text) view.dispatch(view.state.tr.insertText(c));
      },
      remove: (word) => (select(at(word), at(word, word.length)), view.dispatch(view.state.tr.deleteSelection())),
    });
    const out = h.text();
    const attrLines = () => view.dom.querySelectorAll('.fwmd-attr-space').length;
    const shown = attrLines();
    if (out !== source) {
      for (let i = 0; i < 40 && h.text() !== source; i++) key('z', { ctrlKey: true });
      assert.equal(h.text(), source, 'Undo');
      for (let i = 0; i < 40 && h.text() !== out; i++) key('y', { ctrlKey: true });
      assert.equal(h.text(), out, 'Redo');
    }
    return { out, shown };
  } finally {
    h.destroy();
  }
}

const ROWS = [
  ['typing at the end goes before the {...}', 'Bonjour {lang=fr}', (e) => (e.end('Bonjour'), e.type('!!')), 'Bonjour!! {lang=fr}'],
  [
    'typing a space and a word at the end goes before the {...}',
    'Bonjour {lang=fr}',
    (e) => (e.end('Bonjour'), e.type(' ami')),
    'Bonjour ami {lang=fr}',
  ],
  ['one Backspace at the end only selects the {...}', 'Bonjour {#k lang=fr}', (e) => (e.end('Bonjour'), e.key('Backspace')), 'Bonjour {#k lang=fr}'],
  [
    'a second Backspace deletes it',
    'Bonjour {lang=fr}',
    (e) => (e.end('Bonjour'), e.key('Backspace'), e.key('Backspace')),
    'Bonjour',
  ],
  [
    'Delete before it selects it first',
    'Bonjour {lang=fr}',
    (e) => (e.select(e.at('Bonjour', 7)), e.key('Delete')),
    'Bonjour {lang=fr}',
  ],
  ['text typed after word.{...} stays outside it', 'word.{lang=fr}', (e) => (e.end('.'), e.type(' next')), 'word[.]{lang=fr} next'],
  ['text typed after word{...} stays outside it', 'word{lang=fr}', (e) => (e.end('word'), e.type(' next')), '[word]{lang=fr} next'],
  ['deleting the whole text takes the {...} with it', 'Bonjour {lang=fr}', (e) => e.remove('Bonjour'), ''],
  ['Enter before the {...} leaves it with its text', 'Bonjour {lang=fr}', (e) => (e.select(e.at('Bonjour', 7)), e.key('Enter')), null],
  ['Enter at the end leaves it with its text', 'Bonjour {lang=fr}', (e) => (e.end('Bonjour'), e.key('Enter')), null],
];

for (const [place, wrap] of Object.entries(PLACES)) {
  describe(`in a ${place}`, () => {
    for (const [name, text, act, expected] of ROWS) {
      test(name, () => {
        const { out } = after(wrap(text), act);
        assert.ok(!out.includes('[ ]{'), out);
        if (expected === null) {
          assert.ok(out.includes(text), out);
          assert.equal(out.match(/\{/g).length, 1, out);
        } else if (expected) assert.equal(out, wrap(expected));
        else assert.ok(!out.includes('{'), out);
      });
    }
  });
}

describe('a {...} that marks only a space', () => {
  test('shows as a piece of its own, not editable', () => {
    const { shown } = after('Bonjour {lang=fr}', () => {});
    assert.equal(shown, 1);
  });

  test('keeps every block written after the space, and a line break before them', () => {
    for (const source of ['Bonjour {#k}{lang=fr}', 'Bonjour {#k} {lang=fr}', 'Bonjour\n{lang=fr}', '- Bonjour\n  {lang=fr}']) {
      const { out } = after(source, (e) => (e.select(e.at('Bonjour')), e.type('A ')));
      assert.equal(out, source.replace('Bonjour', 'A Bonjour'));
    }
  });

  test('is not taken for a selection that typing replaces until it is chosen', () => {
    after('Bonjour {lang=fr}', (e) => assert.ok(!(e.view.state.selection instanceof NodeSelection)));
  });

  test('gives a heading its id but not a language its text did not have', () => {
    const { out, shown } = after('Bonjour {#k lang=fr}', (e) => (e.end('Bonjour'), e.key('1', { ctrlKey: true, altKey: true, code: 'Digit1' })));
    assert.equal(out, '# Bonjour {#k}');
    assert.equal(shown, 0);
  });
});

test('a line of blocks apart from each other is kept whole, as a line that marks nothing', () => {
  for (const source of ['{.g} {lang=it}\n\nfin', '- {.g} {lang=it}\n- fin']) {
    const { out } = after(source, (e) => (e.select(e.at('fin')), e.type('A ')));
    assert.equal(out, source.replace('fin', 'A fin'));
  }
  const h = open('{.g} {lang=it}\n\nfin');
  try {
    assert.equal(h.view.state.doc.firstChild.type.name, 'attr_line');
    assert.equal(h.view.dom.querySelectorAll('[lang="it"]').length, 0);
  } finally {
    h.destroy();
  }
});

/** Copies `[from, to)` and pastes it into a new paragraph after `fin`. */
function copyAfter(e, from, to) {
  const html = e.view.serializeForClipboard(e.view.state.doc.slice(from, to)).dom.innerHTML;
  e.end('fin');
  e.key('Enter');
  e.view.pasteHTML(html, new (e.view.dom.ownerDocument.defaultView.Event)('paste'));
}

describe('a pasted copy does not repeat an id', () => {
  const firstBlocks = (e, n) => {
    let size = 0;
    for (let i = 0; i < n; i++) size += e.view.state.doc.child(i).nodeSize;
    return size;
  };
  for (const [name, source, blocks, copy] of [
    ['a {...} holding only the id goes', 'Bonjour {#k}\n\nfin', 1, 'Bonjour'],
    ['only the braces that held the id go', 'Bonjour {#k} {lang=fr}\n\nfin', 1, 'Bonjour {lang=fr}'],
    ['the rest of the braces stays', 'Bonjour {lang=fr #k}\n\nfin', 1, 'Bonjour {lang=fr}'],
    ['a line holding only the id goes', '{#t}\nBonjour\n\nfin', 2, 'Bonjour'],
    ['a line keeps what else it says', '{#t lang=fr}\nBonjour\n\nfin', 2, '{lang=fr}\n\nBonjour'],
  ]) {
    test(name, () => {
      const { out } = after(source, (e) => copyAfter(e, 0, firstBlocks(e, blocks)));
      assert.equal(out, `${source}\n\n${copy}`);
    });
  }
});

describe('removing a {...} line above an indented block leaves what the block says', () => {
  const removeLine = (e) => {
    let line = null;
    e.view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'attr_line') line = [pos, pos + node.nodeSize];
    });
    e.view.dispatch(e.view.state.tr.delete(...line));
  };
  for (const [name, block, expected] of [
    ['an indented fence', '  ```\n  x\n    y\n  ```', '```\nx\n  y\n```'],
    ['a fence indented less than its code', '  ~~~\n x\n    y\n  ~~~', '~~~\nx\n  y\n~~~'],
    ['an indented list', '  * b\n\n    c', '* b\n\n  c'],
  ]) {
    test(name, () => {
      const { out } = after(`- a\n\n{lang=fr}\n\n${block}`, removeLine);
      assert.ok(out.endsWith(expected), JSON.stringify(out));
    });
  }
});

describe('Enter with text selected before the {...}', () => {
  for (const [place, wrap] of Object.entries(PLACES)) {
    if (place === 'cell') continue;
    test(`in a ${place} leaves it with the text that stays`, () => {
      const { out, shown } = after(wrap('Bonjour {#k lang=fr}'), (e) => (e.select(e.at('jour'), e.at('jour', 4)), e.key('Enter')));
      assert.ok(out.startsWith(wrap('Bon {#k lang=fr}')), JSON.stringify(out));
      assert.equal(shown, 1);
    });
  }

  test('typing then goes to the new line', () => {
    const { out } = after('Bonjour {#k lang=fr}', (e) => (e.select(e.at('jour'), e.at('jour', 4)), e.key('Enter'), e.type('ami')));
    assert.equal(out, 'Bon {#k lang=fr}\n\nami');
  });

  test('takes it along when the whole text is selected', () => {
    const { out } = after('Bonjour {lang=fr}\n\nfin', (e) => (e.select(e.at('Bonjour'), e.at('Bonjour', 7)), e.key('Enter')));
    assert.ok(!out.includes('{'), out);
  });
});

test('a paragraph made a code block and back keeps the id and language of its {...}', () => {
  const toggle = (e) => toggleCodeBlock()(e.view.state, e.view.dispatch);
  for (const [place, wrap] of Object.entries(PLACES)) {
    if (place === 'cell') continue;
    const source = wrap('Bonjour {#k lang=fr}');
    const code = after(source, (e) => (e.select(e.at('Bonjour')), toggle(e))).out;
    assert.match(code, /\{#k lang=fr\}\n([> ]*\n)?[> ]*```/, `${place}: ${code}`);
    const back = after(source, (e) => (e.select(e.at('Bonjour')), toggle(e), toggle(e))).out;
    assert.match(back, /\{#k lang=fr\}/, place);
    assert.ok(back.includes('Bonjour') && !back.includes('```'), back);
  }
});

test('a block of blocks that starts a line stays when the text after it is edited', () => {
  const cases = [
    ['{lang=fr} texte\n', '{lang=fr} texte!\n'],
    ['{lang=fr}{.g} texte\n', '{lang=fr}{.g} texte!\n'],
    ['{lang=fr}texte\n', '{lang=fr}texte!\n'],
    ['une\n{lang=fr} texte\n', 'une\n{lang=fr} texte!\n'],
    ['- {lang=fr} texte\n', '- {lang=fr} texte!\n'],
    ['> {lang=fr} texte\n', '> {lang=fr} texte!\n'],
    ['## {#h} texte\n', '## {#h} texte!\n'],
    ['| h |\n| --- |\n| {lang=fr} texte |\n', '| h |\n| --- |\n| {lang=fr} texte! |\n'],
    ['une\\\n{lang=fr} texte\n', 'une\\\n{lang=fr} texte!\n'],
    ['*{lang=fr} texte*\n', '*{lang=fr} texte!*\n'],
    ['**{lang=fr} texte**\n', '**{lang=fr} texte!**\n'],
    ['[{lang=fr} texte]{.g}\n', '[{lang=fr} texte!]{.g}\n'],
    ['[{lang=fr} un texte la](u)\n', '[{lang=fr} un texte! la](u)\n'],
  ];
  for (const [source, saved] of cases) {
    const h = open(source);
    try {
      let at;
      h.view.state.doc.descendants((node, pos) => {
        if (node.isText && node.text.includes('texte')) at = pos + node.text.indexOf('texte') + 'texte'.length;
      });
      h.view.dispatch(h.view.state.tr.insertText('!', at));
      assert.equal(h.text(), saved, JSON.stringify(source));
    } finally {
      h.destroy();
    }
  }
});
