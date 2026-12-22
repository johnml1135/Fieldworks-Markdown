// A `{...}` line stays where it is, and attributes the editor writes itself go in a span, which
// Pandoc and the other readers all take as the language of the text.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { toggleHeaderRow } from 'prosemirror-tables';
import { TextSelection } from 'prosemirror-state';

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
      '{lang=fr}\n- Bonjour\n\nmonde',
    ],
    [
      'Enter in the middle of a span',
      '[Bonjour monde]{lang=fr}',
      (e) => (e.start('monde'), e.key('Enter')),
      '[Bonjour ]{lang=fr}\n\n[monde]{lang=fr}',
    ],
    [
      'a list item split',
      '- [Bonjour monde]{lang=fr}',
      (e) => (e.start('monde'), e.key('Enter')),
      '- [Bonjour ]{lang=fr}\n- [monde]{lang=fr}',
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
    ['inside a div', '::: note\n{lang=fr}\n# Titre\n:::', x('Titre'), '::: note\n{lang=fr}\n# Titre!\n:::'],
    ['Enter above it', 'xx\n\n{lang=fr}\n# Titre', (e) => (e.end('xx'), e.key('Enter')), 'xx\n\n{lang=fr}\n# Titre'],
    ['Backspace at the start of the block below', '{lang=fr}\n# Titre', (e) => (e.start('Titre'), e.key('Backspace')), '{lang=fr}\n# Titre'],
    ['Delete at the end of the block above', 'xx\n\n{lang=fr}\n# Titre', (e) => (e.end('xx'), e.key('Delete')), 'xx\n\n{lang=fr}\n# Titre'],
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
      'xx\n\n{lang=fr}',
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

  for (const [name, source, expected] of [
    ['a list', 'dlt\n\n{.v}\n-\n- deux', 'dlt\n\n-\n- deux'],
    ['a link definition', '- un\n\n{.v}\n[d]: http://a.example\n\nfin', '- un\n\n[d]: http://a.example\n\nfin'],
  ]) {
    test(`deleting a line above ${name} leaves a blank one`, () => {
      const text = after(source, (e) => {
        const { view } = e.h;
        const from = view.state.doc.child(0).nodeSize;
        view.dispatch(view.state.tr.delete(from, from + view.state.doc.child(1).nodeSize));
      });
      assert.equal(text, expected);
    });
  }

  test('a second press removes the line on purpose', () => {
    const text = after('{lang=fr}\n# Titre', (e) => (e.start('Titre'), e.key('Backspace'), e.key('Backspace')));
    assert.equal(text, '# Titre');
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
    test(`a ${kind} shows the language of the line, until the line is deleted`, () => {
      const h = open(`{lang=fr}\n${block}\n\nBelow.`);
      try {
        assert.deepEqual(shown(h), [null, 'fr', null]);
        h.view.dispatch(h.view.state.tr.delete(0, h.view.state.doc.child(0).nodeSize));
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
    ['two lines first', '{lang=fr}\n\n{.x}\n\n# Titre\n', '{lang=fr}\n\n{.x}\n\n# ZTitre\n'],
    ['in a leading quote', '> {lang=fr}\n> # Titre\n', '> {lang=fr}\n> # ZTitre\n'],
    ['after a link definition', '[d]: /u\n\n{lang=fr}\n# Titre\n', '[d]: /u\n\n{lang=fr}\n# ZTitre\n'],
    ['in a leading div', '::: {.a}\n\n{lang=fr}\n# Titre\n\n:::\n', '::: {.a}\n\n{lang=fr}\n# ZTitre\n\n:::\n'],
    ['the only block', '{lang=fr}\n', '{lang=fr}\n\nZ\n'],
    ['two lines and no text', '{lang=fr}\n\n{.x}\n', '{lang=fr}\n\n{.x}\n\nZ\n'],
  ];
  for (const [name, source, expected] of cases) {
    test(name, () => assert.equal(typed(source), expected));
  }

  test('after switching from source mode', () => {
    const text = typed('a\n', (h) => {
      h.editor.setMode('source');
      const box = h.container.querySelector('.fwmd-full-source-wrap textarea');
      box.value = '{lang=fr}\n# Titre\n';
      box.dispatchEvent(new box.ownerDocument.defaultView.Event('input'));
      h.editor.setMode('rich');
    });
    assert.equal(text, '{lang=fr}\n# ZTitre\n');
  });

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
      assert.ok(h.text().startsWith('{lang=fr}\n\n'), `${JSON.stringify(before)} -> ${JSON.stringify(h.text())}`);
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

describe('deleting a {...} line between a list and an indented line', () => {
  for (const [name, source, expected] of [
    ['another line', '- a\n\n{lang=fr}\n\n  {lang=it}\n\n- next\n', '- a\n\n{lang=it}\n\n- next\n'],
    ['a paragraph', '- a\n\n{lang=fr}\n\n  b\n', '- a\n\nb\n'],
  ]) {
    test(`keeps ${name} out of the list`, () => {
      const out = after(source, (e) => {
        const { view } = e.h;
        let at = -1;
        view.state.doc.forEach((node, pos) => {
          if (at < 0 && node.type.name === 'attr_line') at = pos;
        });
        view.dispatch(view.state.tr.delete(at, at + 1));
      });
      assert.equal(out, expected);
    });
  }
});
