/** A selected block is never replaced by input: it goes into a new paragraph after the block (#245). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { undo } from 'prosemirror-history';
import { NodeSelection } from 'prosemirror-state';
import { open } from './_operate.mjs';

const BLOCKS = {
  'raw HTML': ['raw_html_block', '<div>x</div>'],
  'an example': ['gloss_block', '```{.gloss}\n\\tx  a\n\\mb  a\n\\ge  b\n```'],
  'an unmatched example': ['gloss_block', '```{.gloss}\n\\tx  a b\n\\mb  a\n```'],
  'a rule': ['horizontal_rule', '***'],
};
const lead = (first, rest, block) => block.split('\n').map((line, i) => (i ? rest : first) + line).join('\n');
const PLACES = {
  alone: (b) => `${b}\n`,
  first: (b) => `${b}\n\nTail.\n`,
  last: (b) => `Pre.\n\n${b}\n`,
  'in a quote': (b) => `${lead('> ', '> ', b)}\n`,
  'in a list item': (b) => `- item\n\n${lead('  ', '  ', b)}\n`,
  'in a div': (b) => `::: {.a}\n\n${b}\n\n:::\n`,
  'in an example group': (b) => `::: {.example}\n\n${b}\n\n:::\n`,
};

/** Opens `source` with the block of the type selected, as a reveal, a click or an arrow key leaves it. */
function select(source, type) {
  const h = open(source);
  let at = null;
  h.view.state.doc.descendants((node, pos) => {
    if (node.type.name === type) at ??= pos;
  });
  h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, at)));
  const block = h.view.state.doc.nodeAt(at);
  // As a browser does: keypress follows only a keydown nothing took.
  const typeKey = (key) => {
    const send = (type, init) =>
      h.view.dom.dispatchEvent(new h.window.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init }));
    if (send('keydown')) send('keypress', { charCode: key.charCodeAt(0) });
  };
  return { ...h, at, block, typeKey };
}

/** The block is as it was, and the paragraph right after it holds `text`. */
function keptWithAfter(h, text) {
  const { doc } = h.view.state;
  assert.ok(doc.nodeAt(h.at)?.eq(h.block), `the block stays: ${h.text()}`);
  const after = doc.nodeAt(h.at + h.block.nodeSize);
  assert.equal(after?.type.name, 'paragraph', h.text());
  assert.equal(after.textContent, text, h.text());
}

for (const [what, [type, markdown]] of Object.entries(BLOCKS)) {
  for (const [where, place] of Object.entries(PLACES)) {
    test(`typing and pasting at a selected block go after it: ${what}, ${where}`, () => {
      for (const input of [(h) => h.typeKey('q'), (h) => h.pasteText(h.view.dom, 'q')]) {
        const h = select(place(markdown), type);
        const before = h.view.state.doc;
        input(h);
        keptWithAfter(h, 'q');
        undo(h.view.state, h.view.dispatch);
        assert.ok(h.view.state.doc.eq(before), `one undo: ${h.text()}`);
        h.destroy();
      }
    });
  }
}

test('typing at selected front matter goes after it', () => {
  for (const source of ['---\nfwmd: 1\n---\n', '---\nfwmd: 1\n---\n\nTail.\n']) {
    const h = select(source, 'front_matter');
    h.typeKey('q');
    keptWithAfter(h, 'q');
    h.destroy();
  }
});

test('typing at a selected {...} line goes to the text it marks, or after the last line', () => {
  for (const [source, typed] of [
    ['a\n\n{lang=fr}\n\n{.x}\n\nTail.\n', 'a\n\n{lang=fr}\n\n{.x}\nqTail.\n'],
    ['{lang=fr}\n', '{lang=fr}\n\nq\n'],
  ]) {
    const h = select(source, 'attr_line');
    h.typeKey('q');
    assert.equal(h.text(), typed);
    h.destroy();
  }
});

test('Shift+Enter and Enter keep a selected block; Backspace, Delete and Cut remove it', () => {
  const source = 'Pre.\n\n<div>x</div>\n\nTail.\n';
  for (const [key, opts, kept] of [
    ['Enter', { shiftKey: true }, true],
    ['Enter', {}, true],
    ['Backspace', {}, false],
    ['Delete', {}, false],
  ]) {
    const h = select(source, 'raw_html_block');
    h.pressKey(h.view.dom, key, opts);
    assert.equal(h.text().includes('<div>x</div>'), kept, `${key}: ${h.text()}`);
    h.destroy();
  }
  const h = select(source, 'raw_html_block');
  const cut = new h.window.Event('cut', { bubbles: true, cancelable: true });
  Object.defineProperty(cut, 'clipboardData', { value: { clearData() {}, setData() {} } });
  h.view.dom.dispatchEvent(cut);
  assert.equal(h.text().includes('<div>'), false, h.text());
  h.destroy();
});

test('read-only, and a selected picture or other inline piece, are as before', () => {
  const locked = select('<div>x</div>\n', 'raw_html_block');
  locked.editor.setEditable(false);
  locked.typeKey('q');
  locked.pasteText(locked.view.dom, 'q');
  assert.equal(locked.text(), '<div>x</div>\n');
  locked.destroy();
  const picture = select('a ![p](p.png) b\n', 'image');
  picture.typeKey('q');
  assert.equal(picture.text(), 'a q b\n');
  picture.destroy();
});

test('Backspace removes an empty paragraph below front matter, and nothing else there', () => {
  const source = '---\nfwmd: 1\n---\n\nTail.\n';
  const h = open(source);
  h.editor.revealRange(source.indexOf('Tail'));
  h.pressKey(h.view.dom, 'Enter');
  h.editor.revealRange(source.indexOf('Tail'));
  assert.equal(h.view.state.doc.childCount, 3);
  h.pressKey(h.view.dom, 'Backspace');
  assert.equal(h.view.state.doc.childCount, 2, h.text());
  assert.equal(h.text(), source);
  h.pressKey(h.view.dom, 'Backspace');
  assert.equal(h.text(), source);
  h.destroy();
});
