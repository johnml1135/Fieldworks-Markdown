// A `{...}` line stays where it is, and attributes the editor writes itself go in a span, which
// Pandoc and the other readers all take as the language of the text.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { lift } from 'prosemirror-commands';
import { closeHistory, redo, undo } from 'prosemirror-history';
import { toggleHeaderRow } from 'prosemirror-tables';
import { NodeSelection, TextSelection } from 'prosemirror-state';

import { toggleBlockquote, toggleBulletList, toggleOrderedList, toggleCodeBlock } from '../dist/index.js';

import { open } from './_operate.mjs';
import MarkdownIt from 'markdown-it';
import fwmd from 'markdown-it-fwmd';

const pasteEvent = (view) => new view.dom.ownerDocument.defaultView.Event('paste');

/** The text after `act` on an editor holding `source`. */
function after(source, act) {
  const h = open(source);
  try {
    const at = (word, offset = 0) => {
      let found = -1;
      h.view.state.doc.descendants((node, pos) => {
        const i = found < 0 && node.isText ? node.text.indexOf(word) : -1;
        if (i >= 0) found = pos + i + offset;
      });
      assert.ok(found >= 0, `${word} not in the document`);
      return found;
    };
    const select = (from, to = from) =>
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, from, to)));
    const key = (name, opts) => h.pressKey(h.pmEl(), name, opts);
    act({
      h,
      at,
      select,
      key,
      type: (word, offset, text) => h.view.dispatch(h.view.state.tr.insertText(text, at(word, offset))),
      end: (word) => select(at(word, word.length)),
      start: (word) => select(at(word)),
      paragraph: () => key('0', { ctrlKey: true, altKey: true, code: 'Digit0' }),
    });
    return h.text();
  } finally {
    h.destroy();
  }
}

describe('attributes the editor writes itself', () => {
  const cases = [
    ['a heading made a paragraph', '# Titre {lang=fr}', (e) => (e.start('Titre'), e.paragraph()), '[Titre]{lang=fr}'],
    ['a heading with an id made a paragraph', '# Titre {#t}', (e) => (e.start('Titre'), e.paragraph()), '[Titre]{#t}'],
    ['a code block made a paragraph', '``` {lang=fr}\nbonjour\n```', (e) => (e.start('bonjour'), e.paragraph()), '[bonjour]{lang=fr}'],
    ['lifted out of a div', '::: {lang=fr}\nBonjour\n:::', (e) => (e.start('Bonjour'), e.key('Backspace')), '[Bonjour]{lang=fr}'],
    ['lifted out of a .v div', '::: {.v}\nBonjour\n:::', (e) => (e.start('Bonjour'), e.key('Backspace')), '[Bonjour]{.v}'],
    [
      'the last item lifted out of a list with a line above',
      '{lang=fr}\n- Bonjour\n- monde',
      (e) => (e.start('monde'), e.key('Tab', { shiftKey: true })),
      '{lang=fr}\n- Bonjour\n\n[monde]{lang=fr}',
    ],
    [
      'Enter in the middle of a span',
      '[Bonjour monde]{lang=fr}',
      (e) => (e.start('monde'), e.key('Enter')),
      '[Bonjour]{lang=fr}\n\n[monde]{lang=fr}',
    ],
    [
      'a list item split',
      '- [Bonjour monde]{lang=fr}',
      (e) => (e.start('monde'), e.key('Enter')),
      '- [Bonjour]{lang=fr}\n- [monde]{lang=fr}',
    ],
    [
      'a whole block copied and pasted',
      '[Bonjour]{lang=fr}\n\nfin',
      (e) => {
        const { view } = e.h;
        const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.child(0).nodeSize));
        e.end('fin');
        view.pasteHTML(dom.innerHTML, pasteEvent(view));
      },
      '[Bonjour]{lang=fr}\n\nfin\n\n[Bonjour]{lang=fr}',
    ],
    [
      'HTML pasted from another FWMD view',
      'fin',
      (e) => (e.end('fin'), e.key('Enter'), e.h.view.pasteHTML('<p lang="fr" data-fwmd-attrs=\'{"lang":"fr"}\'>Bonjour</p>', pasteEvent(e.h.view))),
      'fin\n\n[Bonjour]{lang=fr}',
    ],
    ['spans inside nest', '# a [b]{lang=de} {lang=fr}', (e) => (e.start('a '), e.paragraph()), '[a [b]{lang=de}]{lang=fr}'],
  ];
  for (const [name, source, act, expected] of cases) {
    test(name, () => assert.equal(after(source, act), expected));
  }

  test('a paragraph written with the end form keeps it while its text changes', () => {
    assert.equal(after('Bonjour monde {lang=fr}', (e) => e.type('monde', 0, 'le ')), 'Bonjour le monde {lang=fr}');
    assert.equal(after('- Bonjour {lang=fr}\n- b', (e) => e.type('jour', 0, '-')), '- Bon-jour {lang=fr}\n- b');
    assert.equal(after('> Bonjour {lang=fr}', (e) => e.type('jour', 0, '-')), '> Bon-jour {lang=fr}');
  });

  test('an emptied paragraph writes nothing', () => {
    const text = after('a\n\n[b]{lang=fr}\n\nc', (e) =>
      e.h.view.dispatch(e.h.view.state.tr.delete(e.at('b'), e.at('b', 1))),
    );
    assert.equal(text, 'a\n\nc');
  });
});

describe('a line of only {...}', () => {
  const x = (word) => (e) => e.type(word, word.length, '!');
  const cases = [
    ['typing in the heading below', '{lang=fr}\n# Titre', x('Titre'), '{lang=fr}\n# Titre!'],
    ['typing in the list below', '{lang=fr}\n- Titre', x('Titre'), '{lang=fr}\n- Titre!'],
    ['typing in the table below', '{lang=fr}\n| Titre |\n| --- |', x('Titre'), '{lang=fr}\n| Titre! |\n| --- |'],
    ['typing in the quote below', '{lang=fr}\n> Titre', x('Titre'), '{lang=fr}\n> Titre!'],
    ['typing in the fence below', '{lang=fr}\n```\nTitre\n```', x('Titre'), '{lang=fr}\n```\nTitre!\n```'],
    ['typing above, before a line and a heading', 'xx\n\n{lang=fr}\n# Titre', x('xx'), 'xx!\n\n{lang=fr}\n# Titre'],
    ['typing above a line that ends the document', 'autre\n\n{lang=fr}', x('autre'), 'autre!\n\n{lang=fr}'],
    ['a line nobody can read', '{foo}\n\nautre', x('autre'), '{foo}\n\nautre!'],
    ['inside a quote', '> {lang=fr}\n> # Titre', x('Titre'), '> {lang=fr}\n> # Titre!'],
    ['inside a div', '::: note\n{lang=fr}\n# Titre\n:::', x('Titre'), '::: {.note}\n\n{lang=fr}\n# Titre!\n\n:::'],
    ['Enter above it', 'xx\n\n{lang=fr}\n# Titre', (e) => (e.end('xx'), e.key('Enter')), 'xx\n\n{lang=fr}\n# Titre'],
    ['Backspace at the start of the block below', '{lang=fr}\n# Titre', (e) => (e.start('Titre'), e.key('Backspace')), '{lang=fr}\n# Titre'],
    ['Delete at the end of the block above', 'xx\n\n{lang=fr}\n# Titre', (e) => (e.end('xx'), e.key('Delete')), 'xx[Titre]{lang=fr}'],
    [
      'Enter and Backspace at the start of the block below',
      '{lang=fr}\n# Titre',
      (e) => (e.start('Titre'), e.key('Enter'), e.key('Backspace')),
      '{lang=fr}\n# Titre',
    ],
    [
      'the block below made a paragraph',
      '{lang=fr}\n# Titre',
      (e) => (e.start('Titre'), e.paragraph()),
      '{lang=fr}\nTitre',
    ],
    [
      'the block below removed',
      'xx\n\n{lang=fr}\n# Titre',
      (e) => {
        const { view } = e.h;
        const size = view.state.doc.content.size;
        view.dispatch(view.state.tr.delete(size - view.state.doc.lastChild.nodeSize, size));
      },
      'xx',
    ],
    [
      'the block above removed',
      'xx\n\n{lang=fr}\n# Titre',
      (e) => e.h.view.dispatch(e.h.view.state.tr.delete(0, e.h.view.state.doc.child(0).nodeSize)),
      '{lang=fr}\n# Titre',
    ],
  ];
  for (const [name, source, act, expected] of cases) {
    test(name, () => assert.equal(after(source, act), expected));
  }

  test('deleting a line above a link definition leaves a blank one', () => {
    const text = after('- un\n\n{.v}\n[d]: http://a.example\n\nfin', (e) => {
      const { view } = e.h;
      const from = view.state.doc.child(0).nodeSize;
      view.dispatch(view.state.tr.delete(from, from + view.state.doc.child(1).nodeSize));
    });
    assert.equal(text, '- un\n\n[d]: http://a.example\n\nfin');
  });

  test('Backspace at the start of a block keeps its owning {...} attributes', () => {
    const text = after('{lang=fr}\n# Titre', (e) => (e.start('Titre'), e.key('Backspace'), e.key('Backspace')));
    assert.equal(text, '{lang=fr}\n# Titre');
  });
});

describe('a {...} line wherever it is', () => {
  const blocks = {
    heading: '## Titre',
    list: '- Titre\n- deux',
    table: '| Titre | b |\n| --- | --- |\n| c | d |',
    quote: '> Titre',
    fence: '```\nTitre\n```',
    paragraph: 'Titre',
  };
  const above = {
    'first in the file': '',
    'after front matter': '---\nfwmd: 1\nvernacular: seh\n---\n\n',
    'after link definitions': '[a]: http://a.example\n[b]: http://b.example\n\n',
    'after another block': 'Above it.\n\n',
    'after a list': '- Above\n\n',
    'after a table': '| Above |\n| --- |\n\n',
  };
  for (const [kind, block] of Object.entries(blocks)) {
    for (const [where, head] of Object.entries(above)) {
      const source = `${head}{lang=fr}\n${block}\n\nBelow it.\n`;
      test(`${kind}, the line ${where}`, () => {
        for (const word of ['Titre', 'Below', ...(where.startsWith('after a') && source.includes('Above') ? ['Above'] : [])]) {
          assert.equal(after(source, (e) => e.type(word, 1, 'x')), source.replace(word, `${word[0]}x${word.slice(1)}`), word);
        }
      });
    }
  }
});

describe('the block below a {...} line', () => {
  /** The language each top-level block is shown in. */
  const shown = (h) => {
    const out = [];
    h.view.state.doc.forEach((_node, pos) => out.push(h.view.nodeDOM(pos).getAttribute('lang')));
    return out;
  };
  for (const [kind, block] of Object.entries({
    heading: '## Titre',
    list: '- Titre',
    table: '| Titre |\n| --- |',
    quote: '> Titre',
    fence: '```\nTitre\n```',
    paragraph: 'Titre',
  })) {
    test(`a ${kind} carries the language of the line, until cleared`, () => {
      const h = open(`{lang=fr}\n${block}\n\nBelow.`);
      try {
        assert.deepEqual(shown(h), ['fr', null]);
        const first = h.view.state.doc.firstChild;
        h.view.dispatch(h.view.state.tr.setNodeMarkup(0, undefined, { ...first.attrs, lang: null, lineAbove: false }));
        assert.deepEqual(shown(h), [null, null]);
      } finally {
        h.destroy();
      }
    });
  }
});

describe('the caret never starts on a {...} line', () => {
  /** The text after typing `Z` with no click first. */
  const typed = (source, before = () => {}) => {
    const h = open(source);
    try {
      before(h);
      h.view.dispatch(h.view.state.tr.insertText('Z'));
      return h.text();
    } finally {
      h.destroy();
    }
  };
  const cases = [
    ['first in the file', '{lang=fr}\n# Titre\n', '{lang=fr}\n# ZTitre\n'],
    ['after front matter', '---\nfwmd: 1\n---\n\n{lang=fr}\n# Titre\n', '---\nfwmd: 1\n---\n\n{lang=fr}\n# ZTitre\n'],
    ['two lines first', '{lang=fr}\n\n{.x}\n\n# Titre\n', '{lang=fr}\n\n{.x}\n# ZTitre\n'],
    ['in a leading quote', '> {lang=fr}\n> # Titre\n', '> {lang=fr}\n> # ZTitre\n'],
    ['after a link definition', '[d]: /u\n\n{lang=fr}\n# Titre\n', '[d]: /u\n\n{lang=fr}\n# ZTitre\n'],
    ['in a leading div', '::: {.a}\n\n{lang=fr}\n# Titre\n\n:::\n', '::: {.a}\n\n{lang=fr}\n# ZTitre\n\n:::\n'],
    ['the only block', '{lang=fr}\n', '{lang=fr}\n\nZ\n'],
    ['two lines and no text', '{lang=fr}\n\n{.x}\n', '{lang=fr}\n\n{.x}\n\nZ\n'],
  ];
  for (const [name, source, expected] of cases) {
    test(name, () => assert.equal(typed(source), expected));
  }

  test('after an outside change', () => {
    const text = typed('a\n', (h) => h.editor.setText('{lang=fr}\n# Titre\n'));
    assert.equal(text.startsWith('{lang=fr}\n# '), true, text);
    assert.equal(text.replace('Z', ''), '{lang=fr}\n# Titre\n');
  });
});

test('a table whose {...} line stands below a definition does not write it twice', () => {
  const source = '|a|\n|-|\n\n[d]: /u\n\n{.x}\n';
  const text = after(source, (e) => (e.start('a'), toggleHeaderRow(e.h.view.state, e.h.view.dispatch)));
  assert.equal(text.match(/\{\.x\}/g).length, 1, text);
});

test('an outside change that takes away the caret’s text does not select the line', () => {
  for (const before of ['a\n\n{lang=fr}\n\n# Titre\n', 'a\n\n# Titre\n']) {
    const h = open(before);
    try {
      h.editor.setText('{lang=fr}\n\n# Titre\n');
      h.view.dispatch(h.view.state.tr.insertText('Z'));
      assert.ok(h.text().startsWith('{lang=fr}\n# '), `${JSON.stringify(before)} -> ${JSON.stringify(h.text())}`);
    } finally {
      h.destroy();
    }
  }
});

describe('a {...} line with a definition beside it', () => {
  const shown = (source) => {
    const h = open(source);
    try {
      return h.view.dom.querySelectorAll('[lang="ar"]').length > 0;
    } finally {
      h.destroy();
    }
  };
  // the renderer, which follows R-L1-18, is the reference
  const rendered = (source) => new MarkdownIt({ html: true }).use(fwmd).render(source).includes('lang="ar"');
  const sources = [
    '{lang=ar}\n\n[d]: http://a.example\n\nfin [d]',
    '{lang=ar}\n[d]: http://a.example\n\nfin [d]',
    '{lang=ar}\n\n[^d]: note\n\nfin',
    '[d]: http://a.example\n{lang=ar}\n\nfin [d]',
    '{lang=ar}\n\n<!-- c -->\n\nfin',
    '{lang=ar}\n[d]: http://a.example\nfin [d]',
    '[^d]: note\n{lang=ar}\n\nfin',
    '{lang=ar}\n\nfin\n\n[d]: http://a.example',
    '> {lang=ar}\n>\n> [d]: http://a.example\n>\n> fin [d]',
  ];
  for (const source of sources) {
    test(JSON.stringify(source), () => assert.equal(shown(source), rendered(source)));
  }
});

describe('a {...} line above an indented block between lists', () => {
  for (const [name, source, expected] of [
    ['another line', '- a\n\n{lang=fr}\n\n  {lang=it}\n\n- next\n', '- a\n\n{lang=fr}\n\n  {lang=it}\n\n- next\n'],
    ['a paragraph', '- a\n\n{lang=fr}\n\n  b\n', '- a\n\n{lang=fr}\n\n  b\n'],
  ]) {
    test(`keeps ${name} out of the list`, () => {
      const h = open(source);
      try {
        assert.equal(h.text(), expected);
        assert.equal(h.view.state.doc.child(0).type.name, 'bullet_list');
        assert.notEqual(h.view.state.doc.child(1).type.name, 'bullet_list');
      } finally {
        h.destroy();
      }
    });
  }
});

describe('a {...} line follows the block it marks (#97)', () => {
  /** Runs `act`, then checks that one Undo restores the file and Redo the result. */
  const follows = (source, act, expected) => {
    const h = open(source);
    try {
      const { view } = h;
      const at = (word) => {
        let found = -1;
        view.state.doc.descendants((node, pos) => {
          const i = found < 0 && node.isText ? node.text.indexOf(word) : -1;
          if (i >= 0) found = pos + i;
        });
        assert.ok(found >= 0, `${word} not in the document`);
        return found;
      };
      /** The position and node of the first block of this type. */
      const block = (type) => {
        let found = null;
        view.state.doc.descendants((node, pos) => {
          if (!found && node.type.name === type) found = { pos, node };
          return !found;
        });
        assert.ok(found, `no ${type}`);
        return found;
      };
      const select = (from, to = from) =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
      const node = (type) => view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, block(type).pos)));
      const key = (name, opts) => h.pressKey(h.pmEl(), name, opts);
      const copy = () => view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
      const paste = (htmlText) => view.pasteHTML(htmlText, pasteEvent(view));
      // the edit is one Undo step, apart from the loading of the file
      view.dispatch(closeHistory(view.state.tr));
      act({
        h,
        view,
        at,
        block,
        select,
        node,
        key,
        copy,
        paste,
        text: (word, length = word.length) => select(at(word), at(word) + length),
        start: (word) => select(at(word)),
        end: (word) => select(at(word) + word.length),
        remove: (type) => {
          const { pos, node: n } = block(type);
          view.dispatch(view.state.tr.delete(pos, pos + n.nodeSize));
        },
        press: (n, name, opts) => {
          for (let i = 0; i < n; i++) key(name, opts);
        },
        insert: (text) => view.dispatch(view.state.tr.insertText(text)),
        /** A block dragged to the end of the document. */
        dragToEnd: (type) => {
          node(type);
          const { slice } = view.serializeForClipboard(view.state.selection.content());
          view.dragging = { slice, move: true };
          const moved = view.someProp('transformPasted', (f) => f(slice, view)) ?? slice;
          const tr = view.state.tr.deleteSelection();
          view.dispatch(tr.replaceRange(tr.doc.content.size, tr.doc.content.size, moved));
          view.dragging = null;
        },
      });
      assert.equal(h.text(), expected);
      // one Undo per edit, however many keys made it
      let steps = 0;
      while (h.text() !== source && steps < 8 && undo(view.state, view.dispatch)) steps++;
      assert.equal(h.text(), source, 'Undo restores the file');
      while (steps-- > 0) redo(view.state, view.dispatch);
      assert.equal(h.text(), expected, 'Redo');
    } finally {
      h.destroy();
    }
  };
  const L = '{#k lang=fr}';
  const F = '{lang=fr}';
  const lined = {
    paragraph: ['paragraph', 'un'],
    heading: ['heading', '# un'],
    list: ['bullet_list', '- un\n- deux'],
    table: ['table', '| un |\n| --- |\n| c |'],
    quote: ['blockquote', '> un'],
    div: ['fenced_div', '::: note\nun\n:::'],
    gloss: ['gloss_block', '``` {.gloss}\n\\tx a\n\\ge b\n```'],
  };

  for (const [name, [type, text]] of Object.entries(lined)) {
    const source = `${L}\n${text}\n\nfin`;
    test(`deleting a ${name} deletes its line`, () => follows(source, (e) => e.remove(type), 'fin'));
    // A table is selected as its cells, which are copied while the table stays; the clipboard does not
    // yet keep the text of a gloss block.
    if (name === 'table' || name === 'gloss') {
      if (name === 'gloss') test(`a dragged ${name} takes its line along`, () => follows(source, (e) => e.dragToEnd(type), `fin\n\n${L}\n${text}`));
      continue;
    }
    test(`a dragged ${name} takes its line along`, () => follows(source, (e) => e.dragToEnd(type), `fin\n\n${L}\n${text}`));
    test(`a cut and pasted ${name} takes its line along`, () =>
      follows(
        source,
        (e) => {
          e.node(type);
          const clip = e.copy();
          e.view.dispatch(e.view.state.tr.deleteSelection());
          e.end('fin');
          e.paste(clip);
        },
        type === 'fenced_div' ? `fin\n\n::: {#k .note lang=fr}\n\nun\n\n:::` : `fin\n\n${L}\n${text}`,
      ));
    test(`a copied ${name} has the line without the id`, () =>
      follows(
        source,
        (e) => {
          e.node(type);
          const clip = e.copy();
          e.end('fin');
          e.paste(clip);
        },
        type === 'fenced_div' ? `${source}\n\n::: {.note lang=fr}\n\nun\n\n:::` : `${source}\n\n${F}\n${text}`,
      ));
  }

  test('copied cells of a whole table have its line without the id', () =>
    follows(
      '{#k lang=fr}\n| un |\n| --- |\n| c |\n\nfin',
      (e) => {
        e.node('table');
        const clip = e.copy();
        e.end('fin');
        e.paste(clip);
      },
      '{#k lang=fr}\n| un |\n| --- |\n| c |\n\nfin\n\n{lang=fr}\n| un |\n| --- |\n| c |',
    ));

  /** The word at the end of its block, deleted one character at a time. */
  const backspaces = (e, word) => {
    e.end(word);
    for (let i = 0; i < word.length; i++) {
      const { from } = e.view.state.selection;
      e.view.dispatch(e.view.state.tr.delete(from - 1, from));
    }
  };

  test('a paragraph emptied by single deletes leaves the block below alone, on screen and when saved', () => {
    const h = open(`${L}\nun\n\nfin`);
    try {
      const { view } = h;
      for (let at = 2; at > 0; at--) view.dispatch(view.state.tr.delete(at, at + 1));
      assert.equal(h.text(), 'fin');
      assert.equal(view.state.doc.firstChild.attrs.lang, 'fr', 'the empty paragraph is still French');
      h.editor.setText(`autre\n\n${h.text()}`);
      assert.equal(h.text(), 'autre\n\nfin', 'an outside change is applied as given');
    } finally {
      h.destroy();
    }
  });

  /** Changes what a box holds and leaves it, as a person would. */
  const fill = (e, selector, value) => {
    const box = e.h.pmEl().querySelector(selector);
    const event = (name) => new box.ownerDocument.defaultView.Event(name, { bubbles: true });
    box.focus();
    box.textContent = value;
    box.dispatchEvent(event('input'));
    box.dispatchEvent(event('blur'));
  };
  const put = (e, type, node) => {
    const { pos, node: old } = e.block(type);
    e.view.dispatch(e.view.state.tr.replaceRangeWith(pos, pos + old.nodeSize, node));
  };
  const gloss = '```{.gloss}\n\\tx  mwana\n\\mb  mw-ana\n\\ge  CL1-child\n\\ps  n-n\n```';

  const inPlace = [
    ['a gloss cell edited', `${L}\n${gloss}\n\nfin`, (e) => fill(e, '.fwmd-flex-tx .fwmd-flex-cell-input', 'nyumba'), `${L}\n${gloss.replace('mwana', 'nyumba').replace('mw-ana', 'mw-  ana').replace('CL1-child', 'CL1- child').replace('n-n', 'n-   n')}\n\nfin`],
    ['a gloss edited as source', `${L}\n${gloss}\n\nfin`, (e) => {
      e.h.pmEl().querySelector('.fwmd-gloss-raw-toggle').click();
      const box = e.h.pmEl().querySelector('.fwmd-gloss textarea');
      e.h.typeIn(box, box.value.replace('mwana', 'nyumba'));
      box.dispatchEvent(new box.ownerDocument.defaultView.Event('blur', { bubbles: true }));
    }, `${L}\n${gloss.replace('mwana', 'nyumba')}\n\nfin`],
    ['a word replaced in a paragraph', `${L}\nun deux\n\nfin`, (e) => (e.text('deux'), e.insert('trois')), `${L}\nun trois\n\nfin`],
    ['a word replaced in a heading', `${F}\n# un deux\n\nfin`, (e) => (e.text('deux'), e.insert('trois')), `${F}\n# un trois\n\nfin`],
    ['a word replaced in a list', `${L}\n- un deux\n- b\n\nfin`, (e) => (e.text('deux'), e.insert('trois')), `${L}\n- un trois\n- b\n\nfin`],
    ['a gloss given new attributes', `${L}\n${gloss}\n\nfin`, (e) => {
      const { pos, node } = e.block('gloss_block');
      e.view.dispatch(e.view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, raw: '\\tx  a' }));
    }, `${L}\n\`\`\`{.gloss}\n\\tx  a\n\`\`\`\n\nfin`],
    ['a paragraph replaced by another', `${L}\nun\n\nfin`, (e) => {
      const { schema } = e.view.state;
      put(e, 'paragraph', schema.nodes.paragraph.create(null, schema.text('deux')));
    }, `deux\n\nfin`],
    ['--- typed over the only letter', `${L}\nx\n\nfin`, (e) => {
      e.text('x');
      for (const c of '--- ') {
        const { from, to } = e.view.state.selection;
        if (!e.view.someProp('handleTextInput', (f) => f(e.view, from, to, c))) e.insert(c);
      }
    }, `${L}\n---\n\nfin`],
    ['a list made numbered', `${L}\n- un`, (e) => (e.start('un'), toggleOrderedList()(e.view.state, e.view.dispatch)), `${L}\n1. un`],
    ['a picture in a marked paragraph given a caption', `${L}\nun ![a](x.png)`, (e) => {
      const { pos, node } = e.block('image');
      e.view.dispatch(e.view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, alt: 'b' }));
    }, `${L}\nun ![b](x.png)`],
    ['the only block deleted', `${L}\nun`, (e) => e.remove('paragraph'), ''],
    ['a marked paragraph pasted into an empty cell', `${F}\nun\n\n| h |\n| --- |\n| x |`, (e) => {
      e.text('un');
      const clip = e.copy();
      e.view.dispatch(e.view.state.tr.deleteSelection());
      e.text('x');
      e.key('Backspace');
      e.paste(clip);
    }, '| h |\n| --- |\n| [un]{lang=fr} |'],
    ['a marked paragraph node pasted into an empty cell', `${F}\nun\n\n| h |\n| --- |\n| x |`, (e) => {
      e.node('paragraph');
      const clip = e.copy();
      e.text('x');
      e.key('Backspace');
      e.paste(clip);
    }, `${F}\nun\n\n| h |\n| --- |\n| [un]{lang=fr} |`],
    ['two marked paragraphs made a list', `{#a lang=fr}\nun\n\n{#b lang=de}\ndeux\n\nfin`, (e) => {
      e.select(e.at('un'), e.at('deux') + 4);
      toggleBulletList()(e.view.state, e.view.dispatch);
    }, '- {#a lang=fr}\n\n  un\n- {#b lang=de}\n\n  deux\n\nfin'],
    ['two marked paragraphs made a numbered list', `{#a lang=fr}\nun\n\n{#b lang=de}\ndeux`, (e) => {
      e.select(e.at('un'), e.at('deux') + 4);
      toggleOrderedList()(e.view.state, e.view.dispatch);
    }, '1. {#a lang=fr}\n\n   un\n2. {#b lang=de}\n\n   deux'],
    ['a plain and a marked paragraph made a list', `un\n\n{#b lang=de}\ndeux`, (e) => {
      e.select(e.at('un'), e.at('deux') + 4);
      toggleBulletList()(e.view.state, e.view.dispatch);
    }, '- un\n- {#b lang=de}\n\n  deux'],
    ['two marked paragraphs quoted', `{#a lang=fr}\nun\n\n{#b lang=de}\ndeux`, (e) => {
      e.select(e.at('un'), e.at('deux') + 4);
      toggleBlockquote()(e.view.state, e.view.dispatch);
    }, '> {#a lang=fr}\n> un\n>\n> {#b lang=de}\n> deux'],
  ];
  for (const [name, source, act, expected] of inPlace) {
    test(name, () => follows(source, act, expected));
  }

  const cases = [
    ['emptied in one edit', `${L}\nun deux\n\nfin`, (e) => (e.text('un deux'), e.key('Delete')), 'fin'],
    ['emptied by single Backspaces and typed in again', `${L}\nun\n\nfin`, (e) => {
      backspaces(e, 'un');
      e.insert('la');
    }, `${L}\nla\n\nfin`],
    ['all its text selected, deleted and typed again', `${L}\nun deux\n\nfin`, (e) => {
      e.text('un deux');
      e.key('Delete');
      e.insert('la');
    }, `${L}\nla\n\nfin`],
    // as an input method that swaps a word does it: one transaction deletes, the next inserts
    ['its word swapped in two steps', `{lang=fr}\nka\n\nfin`, (e) => {
      e.text('ka');
      e.view.dispatch(e.view.state.tr.deleteSelection());
      e.view.dispatch(e.view.state.tr.insertText('\u0b95'));
    }, `{lang=fr}\n\u0b95\n\nfin`],
    ['the first paragraph of an item deleted and typed again', '- {lang=fr}\n  un\n- b', (e) => {
      e.text('un');
      e.view.dispatch(e.view.state.tr.deleteSelection());
      e.view.dispatch(e.view.state.tr.insertText('la'));
    }, '- {lang=fr}\n\n  la\n- b'],
    ['typed over', `${L}\nun deux\n\nfin`, (e) => (e.text('un deux'), e.insert('la')), `${L}\nla\n\nfin`],
    // the line stays inside the div or quote: above it, the div's own language would override the line's
    ['Enter at the start of a marked block in a div', `::: {lang=fr}\n\n${L}\n# un\n\n:::`, (e) => (e.start('un'), e.key('Enter')), `::: {lang=fr}\n\n${L}\n# un\n\n:::`],
    ['Enter at the start of a marked block in a quote', `> ${L}\n> # un`, (e) => (e.start('un'), e.key('Enter')), `> ${L}\n> # un`],
    ['split', `${L}\nun deux`, (e) => (e.start('deux'), e.key('Enter')), `${L}\nun\n\n${F}\ndeux`],
    ['split at its start, then typed above', `${L}\nun`, (e) => (e.start('un'), e.key('Enter'), e.key('ArrowUp'), e.select(1), e.insert('x')), `x\n\n${L}\nun`],
    ['a heading split', `${L}\n# un deux`, (e) => (e.start('deux'), e.key('Enter')), `${L}\n# un\n\n${F}\n# deux`],
    ['an item split', `${L}\n- un deux`, (e) => (e.start('deux'), e.key('Enter')), `${L}\n- un\n- deux`],
    ['a middle item lifted out', `${L}\n- un\n- deux\n- trois`, (e) => (e.start('deux'), e.key('Tab', { shiftKey: true })), `${L}\n- un\n\n[deux]{lang=fr}\n\n${F}\n- trois`],
    ['the first item lifted out', `${L}\n- un\n- deux`, (e) => (e.start('un'), e.key('Tab', { shiftKey: true })), `[un]{lang=fr}\n\n${L}\n- deux`],
    ['a quoted paragraph lifted out', `${L}\n> un\n>\n> deux`, (e) => (e.start('deux'), lift(e.view.state, e.view.dispatch)), `${L}\n> un\n\n[deux]{lang=fr}`],
    ['lifted out of a div', `${L}\n::: note\nun\n\ndeux\n:::`, (e) => (e.start('deux'), lift(e.view.state, e.view.dispatch)), `::: {#k .note lang=fr}\n\nun\n\n:::\n\n[deux]{lang=fr}`],
    ['a plain block joined to a marked one', `${L}\nun\n\ndeux`, (e) => (e.start('deux'), e.key('Backspace')), `${L}\nundeux`],
    ['a marked block joined to a plain one', `un\n\n${L}\ndeux`, (e) => e.view.dispatch(e.view.state.tr.delete(e.at('un') + 2, e.at('deux'))), 'un[deux]{lang=fr}'],
    ['two marked blocks joined', `${L}\nun\n\n{lang=de}\ndeux`, (e) => e.view.dispatch(e.view.state.tr.delete(e.at('un') + 2, e.at('deux'))), `${L}\nun[deux]{lang=de}`],
    ['a paragraph made a heading', `${L}\nun`, (e) => (e.start('un'), e.key('2', { ctrlKey: true, altKey: true, code: 'Digit2' })), `${L}\n## un`],
    ['a paragraph made a list', `${L}\nun`, (e) => (e.start('un'), toggleBulletList()(e.view.state, e.view.dispatch)), `- ${L}\n\n  un`],
    ['a paragraph made a quote', `${L}\nun`, (e) => (e.start('un'), toggleBlockquote()(e.view.state, e.view.dispatch)), `> ${L}\n> un`],
    ['a paragraph made code', `${L}\nun`, (e) => (e.start('un'), toggleCodeBlock()(e.view.state, e.view.dispatch)), `${L}\n\`\`\`\nun\n\`\`\``],
    ['a block put between the line and its block', `${L}\nun`, (e) => e.view.dispatch(e.view.state.tr.insert(e.block('paragraph').pos, e.view.state.schema.text('zz') && e.view.state.schema.nodes.paragraph.create(null, e.view.state.schema.text('zz')))), `zz\n\n${L}\nun`],
    [
      'part of a text copied',
      `${L}\nun deux\n\nfin`,
      (e) => {
        e.text('deux');
        const clip = e.copy();
        e.end('fin');
        e.paste(clip);
      },
      `${L}\nun deux\n\nfin[deux]{lang=fr}`,
    ],
    [
      'the whole text of a heading copied into a line',
      `${L}\n# un\n\nfin`,
      (e) => {
        e.text('un');
        const clip = e.copy();
        e.end('fin');
        e.paste(clip);
      },
      `${L}\n# un\n\nfin[un]{lang=fr}`,
    ],
    [
      'the whole text of a paragraph copied into an empty one',
      `${L}\nun\n\nfin`,
      (e) => {
        e.text('un');
        const clip = e.copy();
        e.end('fin');
        e.key('Enter');
        e.paste(clip);
      },
      `${L}\nun\n\nfin\n\n${F}\nun`,
    ],
    [
      'a heading with a line copied',
      `{#k}\n# un\n\nfin`,
      (e) => {
        e.node('heading');
        const clip = e.copy();
        e.end('fin');
        e.paste(clip);
      },
      `{#k}\n# un\n\nfin\n\n# un`,
    ],
    [
      'a selection across a marked paragraph copied',
      `aa bb\n\n${L}\ncc dd\n\nfin`,
      (e) => {
        e.select(e.at('bb'), e.at('dd') + 2);
        const clip = e.copy();
        e.end('fin');
        e.paste(clip);
      },
      `aa bb\n\n${L}\ncc dd\n\nfinbb\n\n[cc dd]{lang=fr}`,
    ],
  ];
  for (const [name, source, act, expected] of cases) {
    test(name, () => follows(source, act, expected));
  }

  test('text joined from a block with its own language keeps that, not the line above', () => {
    const source = `aa\n\n${L}\n::: {lang=ar}\n# un\n\n# deux\n:::`;
    const text = after(source, (e) => e.h.view.dispatch(e.h.view.state.tr.delete(e.at('aa') + 1, e.at('deux') + 1)));
    assert.ok(text.includes('lang=ar') && !text.includes('lang=fr'), text);
  });

  test('Backspace after Enter at the start of a marked block takes the empty paragraph away', () => {
    const text = after(`aa\n\n${L}\n# un`, (e) => (e.start('un'), e.key('Enter'), e.key('Backspace'), e.type('un', 2, '!')));
    assert.equal(text, `aa\n\n${L}\n# un!`);
  });
});

test('typing ```gloss makes a gloss at once', () => {
  const e = open('');
  for (const c of '```gloss ') {
    const { from, to } = e.view.state.selection;
    if (!e.view.someProp('handleTextInput', (f) => f(e.view, from, to, c))) e.view.dispatch(e.view.state.tr.insertText(c));
  }
  assert.equal(e.view.state.doc.firstChild.type.name, 'gloss_block');
  assert.match(e.text(), /^```gloss\n+```/);
});

test('a value that may not be bare is written in double quotes', () => {
  const src = [
    '[a]{custom-style="a}b *x* [e](f)"} and `c`{custom-style="Code In Text"} and ![p](a.png){width="50%"}.',
    '',
    '# Head {custom-style="Head *One* _two_"}',
    '',
    '| a |',
    '| --- |',
    '| [x]{k="a\\|b"} |',
    '',
    '[z]{k="50%" m="R&D"}',
  ].join('\n');
  const e = open(src);
  const ends = [];
  e.view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) ends.push(pos + node.nodeSize - 1);
  });
  for (const at of ends.reverse()) e.view.dispatch(e.view.state.tr.insertText('!', at));
  const out = e.text();
  assert.equal(out.split('!').length - 1, ends.length + 1, out); // every block was written again (and `![p]`)
  for (const block of ['custom-style="a}b *x* [e](f)"', 'custom-style="Code In Text"', 'width="50%"',
    'custom-style="Head *One* _two_"', 'k="a\\|b"', 'k="50%" m="R&D"']) assert.ok(out.includes(block), `${block} in ${out}`);
});

describe('deleting item 0 preserves list_item lineAbove attributes on reopen (#217 P1)', () => {
  const cases = [
    ['bullet list, 1 paragraph', '- a\n\n  {#x lang=fr}\n- b\n', 'id="x"', 'lang="fr"'],
    ['ordered list, 1 paragraph', '1. a\n\n   {#x lang=fr}\n2. b\n', 'id="x"', 'lang="fr"'],
    ['blockquote-nested list', '> - a\n>\n>   {lang=fr}\n> - b\n', 'lang="fr"'],
    ['multi-block item (two paragraphs)', '- a\n\n  {lang=fr}\n- b\n\n  c\n', 'lang="fr"', 'b', 'c'],
    ['multi-block item (paragraph + nested list)', '- a\n\n  {lang=fr}\n- b\n\n  - c\n', 'lang="fr"', 'b', 'c'],
    ['multi-block item keeps id once', '- a\n\n  {#x lang=fr}\n- b\n\n  c\n', 'id="x"', 'lang="fr"'],
  ];
  for (const [name, source, ...needles] of cases) {
    test(name, () => {
      const h = open(source);
      try {
        let itemPos = -1;
        let itemSize = 0;
        h.view.state.doc.descendants((node, pos) => {
          if (itemPos < 0 && node.type.name === 'list_item') {
            itemPos = pos;
            itemSize = node.nodeSize;
            return false;
          }
          return true;
        });
        assert.ok(itemPos >= 0);
        h.view.dispatch(h.view.state.tr.delete(itemPos, itemPos + itemSize));
        const written = h.text();
        const md = new MarkdownIt({ html: true }).use(fwmd);
        const html = md.render(written);
        for (const needle of needles) assert.ok(html.includes(needle), `${needle} missing in ${html}\nfrom:\n${written}`);
        if (name.startsWith('multi-block item (')) {
          assert.equal((html.match(/lang="fr"/g) ?? []).length, 2, `expected both blocks marked in ${html}\nfrom:\n${written}`);
        }
        if (name === 'multi-block item keeps id once') {
          assert.equal((html.match(/id="x"/g) ?? []).length, 1, `expected single id in ${html}\nfrom:\n${written}`);
          assert.equal((html.match(/lang="fr"/g) ?? []).length, 2, `expected both blocks marked in ${html}\nfrom:\n${written}`);
        }
      } finally {
        h.destroy();
      }
    });
  }
});

describe('.v and .a on heading, table, and code_block stay plain classes in ws-decorations (#217 P2)', () => {
  const FM = '---\nfwmd: 1\nvernacular: ar\nanalysis: fr\nwriting-systems:\n  ar: {direction: rtl, font: Amiri}\n  fr: {direction: ltr}\n---\n\n';
  for (const [name, block] of [
    ['heading', '# Heading'],
    ['table', '| a |\n| --- |\n| b |'],
    ['code_block', '```\ncode\n```'],
  ]) {
    for (const role of ['v', 'a']) {
      test(`${name} with {.${role}}`, () => {
        const h = open(`${FM}{.${role}}\n${block}\n`);
        try {
          const dom = h.view.dom;
          assert.equal(dom.querySelectorAll('[lang="ar"], [lang="fr"]').length, 0, dom.innerHTML);
          assert.equal(h.editor.getViewState()?.activeWritingSystem ?? null, null);
        } finally {
          h.destroy();
        }
      });
    }
  }
});
