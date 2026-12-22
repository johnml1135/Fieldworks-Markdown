// Text dragged, copied or formatted keeps its language, a span with an id stays one span, #79, and a span whose
// text is also a definition's label stays a span, #89.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { NodeSelection, TextSelection } from 'prosemirror-state';

import { setParagraph } from '../dist/commands.js';
import { parseFwmd } from '../dist/index.js';
import { open } from './_operate.mjs';

/** The position in the document of the character `off` into `word`. */
function at(view, word, off = 0) {
  let found = -1;
  view.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text.includes(word)) found = pos + node.text.indexOf(word) + off;
  });
  assert.ok(found >= 0, `${word} not in the document`);
  return found;
}

const select = (view, from, to = from) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
const event = (view, name) => new view.dom.ownerDocument.defaultView.Event(name, { bubbles: true, cancelable: true });

function transfer(data = {}) {
  return {
    files: [],
    get types() {
      return Object.keys(data);
    },
    clearData: () => Object.keys(data).forEach((key) => delete data[key]),
    setData: (type, value) => (data[type] = value),
    getData: (type) => data[type] ?? '',
  };
}

/** A real drag event at the document position `pos`: only the lookup of the pointer is made up. */
function fire(view, type, dataTransfer, pos, extra = {}) {
  view.posAtCoords = () => ({ pos, inside: -1 });
  view.dom.dispatchEvent(Object.assign(event(view, type), { clientX: 1, clientY: 1, dataTransfer, ...extra }));
  delete view.posAtCoords;
}

const drag = (word, to, { off = 0, copy = false } = {}) => (view) => {
  const from = at(view, word);
  select(view, from, from + word.length);
  const data = transfer();
  fire(view, 'dragstart', data, from + 1);
  fire(view, 'drop', data, at(view, to, off), { ctrlKey: copy });
};

/** Copies what `choose` selects and pastes it at the end of the document. */
const copyToEnd = (choose) => (view) => {
  choose(view);
  const html = view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
  select(view, TextSelection.atEnd(view.state.doc).from);
  view.pasteHTML(html, event(view, 'paste'));
};

/** The file after `act`, in LF and CRLF, and that one Undo restores it exactly. */
function check(source, act, expected) {
  for (const eol of ['\n', '\r\n']) {
    const h = open(source.replaceAll('\n', eol));
    try {
      act(h.view);
      assert.equal(h.text(), expected.replaceAll('\n', eol));
      h.pressKey(h.pmEl(), 'z', { ctrlKey: true });
      assert.equal(h.text(), source.replaceAll('\n', eol), 'one Undo');
    } finally {
      h.destroy();
    }
  }
}

const div = '::: {lang=seh}\n\nmbira nyunga\n\n:::\n\nend';
const list = '{lang=seh}\n- mbira\n- nyunga\n\nend';

describe('dragged text keeps its language', () => {
  test('out of a div', () => {
    check(div, drag('nyunga', 'end', { off: 1 }), '::: {lang=seh}\n\nmbira \n\n:::\n\ne[nyunga]{lang=seh}nd');
  });
  test('copied out of a div', () => {
    check(div, drag('nyunga', 'end', { off: 1, copy: true }), `${div.slice(0, -3)}e[nyunga]{lang=seh}nd`);
  });
  test('within its div, which does not nest and needs no span', () => {
    check(div, drag('nyunga', 'mbira'), '::: {lang=seh}\n\nnyungambira \n\n:::\n\nend');
  });
  test('out of a heading', () => {
    check('# mbira nyunga {lang=seh}\n\nend', drag('nyunga', 'end', { off: 1 }), '# mbira {lang=seh}\n\ne[nyunga]{lang=seh}nd');
  });
  test('out of a marked list and a marked paragraph', () => {
    check(list, drag('nyunga', 'end', { off: 1 }), '{lang=seh}\n- mbira\n- \n\ne[nyunga]{lang=seh}nd');
    check('{lang=seh}\nmbira nyunga\n\nend', drag('nyunga', 'end', { off: 1 }), '{lang=seh}\nmbira \n\ne[nyunga]{lang=seh}nd');
  });
});

describe('a copy out of a div or list takes its language', () => {
  const whole = (word) => (view) =>
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at(view, word) - 1)));
  const two = '::: {lang=seh}\n\nmbira\n\nnyunga\n\n:::\n\nend';

  test('a whole paragraph of a div or list', () => {
    check(two, copyToEnd(whole('mbira')), `${two}\n\n[mbira]{lang=seh}`);
    check(list, copyToEnd(whole('mbira')), `${list}\n\n[mbira]{lang=seh}`);
  });
  test('every paragraph of a div, whose second one lost it', () => {
    check(two, copyToEnd((view) => select(view, at(view, 'mbira'), at(view, 'nyunga', 6))), `${two}[mbira]{lang=seh}\n\n[nyunga]{lang=seh}`);
  });
  test('into an empty paragraph, without an empty div around it', () => {
    check(
      two,
      (view) => {
        select(view, at(view, 'mbira'), at(view, 'mbira', 5));
        const html = view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;
        select(view, at(view, 'end'), at(view, 'end', 3));
        view.pasteHTML(html, event(view, 'paste'));
      },
      two.replace(/end$/, '[mbira]{lang=seh}'),
    );
  });
});

describe('a drop from another window is read where it is dropped, not where the caret is', () => {
  const attrs = JSON.stringify({ id: null, classes: [], lang: 'seh', dir: null, extraAttrs: [] });
  const data = () => transfer({ 'text/html': `<p data-fwmd-attrs='${attrs}'>nyunga</p>`, 'text/plain': 'nyunga' });
  test('a caret in the same language does not make the dropped text lose it', () => {
    check(
      '# caret {lang=seh}\n\nmbira',
      (view) => {
        select(view, at(view, 'caret', 2));
        fire(view, 'drop', data(), at(view, 'mbira', 2));
      },
      '# caret {lang=seh}\n\nmb[nyunga]{lang=seh}ira',
    );
  });
});

describe('bold or italic typed around a span that has it keeps the language', () => {
  const type = (view, pos, text) => {
    for (const char of text) {
      select(view, pos);
      if (!view.someProp('handleTextInput', (f) => f(view, pos, pos, char))) view.dispatch(view.state.tr.insertText(char, pos));
      pos = view.state.selection.from;
    }
  };
  for (const stars of ['**', '*', '~~']) {
    test(stars, () => {
      const h = open(`aa ${stars}mbira${stars}{lang=seh} zz`);
      try {
        type(h.view, 1, stars);
        type(h.view, h.view.state.doc.content.size - 1, stars);
        assert.equal(h.text(), `${stars}aa [mbira]{lang=seh} zz${stars}`);
      } finally {
        h.destroy();
      }
    });
  }
});

describe('bold on part of a span with an id writes the id once', () => {
  const bold = (from, to) => (view) => {
    select(view, at(view, ...from), at(view, ...to));
    view.dispatch(view.state.tr.addMark(view.state.selection.from, view.state.selection.to, view.state.schema.marks.strong.create()));
  };
  test('from before it into it', () => {
    check('x [w0q 1q w1q]{#s2x lang=pt} y', bold(['x'], ['1q', 2]), '**x** [**w0q 1q** w1q]{#s2x lang=pt} y');
  });
  test('from inside it to after it', () => {
    check('[w0q 1q w1q]{#s2x lang=pt} y', bold(['1q'], ['y', 1]), '[w0q **1q w1q**]{#s2x lang=pt} **y**');
  });
});

describe('a span whose text is also the label of a definition is written so that no reader links it', () => {
  // Pandoc reads `[d]{lang=fr}` as a span; this reader takes it for the link, so a letter is written as a reference
  const paragraph = (view) => {
    select(view, view.state.doc.content.size - 1);
    setParagraph()(view.state, (tr) => view.dispatch(tr), view);
  };
  const cases = [
    ['a link definition', '[d]: /u\n\n# d {lang=fr}', '[d]: /u\n\n[&#100;]{lang=fr}'],
    ['a footnote definition', '[^d]: n\n\n# ^d {lang=fr}', '[^d]: n\n\n[&#94;d]{lang=fr}'],
    ['a label in another script and case', '[ÉTÉ]: /u\n\n# été {lang=fr}', '[ÉTÉ]: /u\n\n[&#233;té]{lang=fr}'],
    ['text that is no label', '[x]: /u\n\n# d {lang=fr}', '[x]: /u\n\n[d]{lang=fr}'],
  ];
  for (const [name, source, expected] of cases) {
    test(name, () => {
      check(source, paragraph, expected);
      const read = parseFwmd(expected).doc.lastChild;
      assert.ok(read.firstChild.marks.every((mark) => mark.type.name === 'ws'), read.toString());
    });
  }
});
