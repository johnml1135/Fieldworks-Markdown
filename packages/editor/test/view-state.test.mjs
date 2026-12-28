import assert from 'node:assert/strict';
import test from 'node:test';
import { mountTestEditor } from './_dom-harness.mjs';
import { sameNode } from './_same-node.mjs';

const DOC = [
  '---',
  'fwmd: 1',
  'vernacular: seh',
  '---',
  '',
  'Say [mbuzi]{.v} now.',
  '',
  '```{.gloss}',
  '\\tx  adamuona   mbuzi',
  '\\mb  a- da- muon -a  mbuzi',
  '\\ge  3S- PST- see -FV goat',
  '\\ft  He saw a goat.',
  '```',
  '',
  '![A *red* hut](hut.png)',
  '',
].join('\n');

function open(text, overrides = {}) {
  const h = mountTestEditor(text, { freshDom: true, ...overrides });
  const source = () => h.editor.getText();
  const caret = () => h.editor.getViewState().head;
  // jsdom does not treat contenteditable as focusable, as browsers do.
  for (const cell of h.container.querySelectorAll('[data-fwmd-cell]')) cell.tabIndex = -1;
  return { ...h, source, caret };
}

/** Puts the DOM caret `offset` characters into a gloss cell. */
function caretInCell(h, selector, offset) {
  const cell = h.container.querySelector(selector);
  cell.focus();
  h.document.getSelection().setBaseAndExtent(cell.firstChild, offset, cell.firstChild, offset);
  return cell;
}

test('a caret in prose maps to the source, inside the span it touches', () => {
  const h = open(DOC);
  const end = DOC.indexOf('mbuzi') + 'mbuzi'.length;
  h.editor.revealRange(end);
  assert.equal(h.caret(), end);
  h.destroy();
});

test('revealRange selects the range, not only scrolls to it', () => {
  const h = open(DOC);
  const from = DOC.indexOf('now');
  h.editor.revealRange(from, from + 3);
  const { anchor, head } = h.editor.getViewState();
  assert.deepEqual([anchor, head], [from, from + 3]);
  h.editor.revealRange(from, from + 3, { focus: false });
  assert.deepEqual(h.editor.getViewState().head, from + 3);
  h.destroy();
});

for (const eol of ['\n', '\r\n']) {
  const name = eol === '\n' ? 'LF' : 'CRLF';
  const text = DOC.replaceAll('\n', eol);

  test(`a caret in a gloss cell maps to its token (${name})`, () => {
    const h = open(text);
    caretInCell(h, '[data-fwmd-cell="mb"][data-word="0"][data-morph="2"]', 2);
    assert.equal(h.caret(), text.indexOf('muon', text.indexOf('\\mb')) + 2);
    caretInCell(h, '[data-fwmd-cell="ge"][data-word="1"][data-morph="0"]', 4);
    assert.equal(h.caret(), text.indexOf('goat') + 4);
    caretInCell(h, '[data-fwmd-cell="tx"][data-word="1"]', 0);
    assert.equal(h.caret(), text.indexOf('mbuzi', text.indexOf('adamuona')));
    caretInCell(h, '[data-fwmd-cell="free"]', 3);
    assert.equal(h.caret(), text.indexOf('He saw') + 3);
    h.destroy();
  });

  test(`revealRange reaches into a gloss cell and reports the range back (${name})`, () => {
    const h = open(text);
    const from = text.indexOf('muon', text.indexOf('\\mb'));
    h.editor.revealRange(from, from + 4);
    assert.equal(h.document.activeElement.textContent, 'muon');
    const { anchor, head } = h.editor.getViewState();
    assert.deepEqual([anchor, head], [from, from + 4]);
    h.destroy();
  });

  for (const [what, find] of [
    ['a gloss cell', () => text.indexOf('muon', text.indexOf('\\mb'))],
    ['a picture caption', () => text.indexOf('hut]')],
  ]) {
    test(`revealRange without focus still selects the range in ${what} (${name})`, () => {
      const h = open(text);
      const from = find();
      const focused = h.document.activeElement;
      h.editor.revealRange(from, from + 3, { focus: false });
      sameNode(h.document.activeElement, focused, 'the focus stays where it was');
      const { anchor, head } = h.editor.getViewState();
      assert.deepEqual([anchor, head], [from, from + 3]);

      // The next caret move takes over, even back to where ProseMirror's selection already was.
      h.pmEl().focus();
      h.pmEl().dispatchEvent(new h.window.MouseEvent('mousedown', { bubbles: true }));
      assert.notEqual(h.editor.getViewState().head, from + 3);
      h.destroy();
    });
  }

  test(`a caret in a picture caption maps into the alt text (${name})`, () => {
    const h = open(text);
    const from = text.indexOf('hut]');
    h.editor.revealRange(from, from + 3);
    assert.ok(h.document.activeElement.classList.contains('fwmd-caption'));
    const { anchor, head } = h.editor.getViewState();
    assert.deepEqual([anchor, head], [from, from + 3]);
    h.destroy();
  });
}

// VS Code takes the keyboard from the frame and gives it back, and the focused cell is dropped on the way.
test('a gloss cell keeps the caret while nothing has the keyboard, and gets the keyboard back', () => {
  const h = open(DOC);
  const from = DOC.indexOf('goat', DOC.indexOf('\\ge'));
  h.editor.revealRange(from, from + 4);
  const cell = h.document.activeElement;
  h.editor.getViewState();
  cell.blur();
  const range = () => {
    const { anchor, head } = h.editor.getViewState();
    return [anchor, head];
  };
  assert.deepEqual(range(), [from, from + 4]);
  h.editor.focus();
  assert.equal(h.document.activeElement, cell);
  assert.deepEqual(range(), [from, from + 4]);
  h.destroy();
});

test('a gloss cell is forgotten once the caret goes elsewhere', () => {
  const h = open(DOC);
  const goat = DOC.indexOf('goat', DOC.indexOf('\\ge'));
  const now = DOC.indexOf('now');
  for (const focus of [true, false]) {
    h.editor.revealRange(goat, goat + 4);
    h.editor.getViewState();
    h.editor.revealRange(now, now + 3, { focus });
    h.document.activeElement.blur();
    assert.equal(h.caret(), now + 3);
    h.editor.focus();
    assert.equal(h.document.activeElement.classList.contains('ProseMirror'), true);
  }
  h.destroy();
});

// jsdom does not blur an element that becomes hidden, as Chromium does, so the test blurs it.
test('a box that has been closed again is not given the keyboard', () => {
  const h = open(DOC, { toolbar: true });
  const now = DOC.indexOf('now');
  h.editor.revealRange(now);
  caretInCell(h, '[data-fwmd-cell="ge"][data-word="1"][data-morph="0"]', 4);
  h.editor.getViewState();
  const meta = h.container.querySelector('.fwmd-tb-meta');
  meta.click();
  const box = h.container.querySelector('.fwmd-meta-textarea');
  box.focus();
  h.editor.getViewState();
  meta.click();
  box.blur();
  assert.equal(h.caret(), now);
  h.editor.focus();
  assert.equal(h.document.activeElement.classList.contains('ProseMirror'), true);
  h.destroy();
});

test('a gloss cell is forgotten once the mouse or keyboard goes outside the text', () => {
  const h = open(DOC, { toolbar: true });
  const outside = h.document.body.appendChild(h.document.createElement('button'));
  for (const leave of [
    () => outside.dispatchEvent(new h.document.defaultView.MouseEvent('mousedown', { bubbles: true })),
    () => outside.focus(),
  ]) {
    const cell = caretInCell(h, '[data-fwmd-cell="ge"][data-word="1"][data-morph="0"]', 4);
    h.editor.getViewState();
    leave();
    h.document.activeElement.blur();
    cell.blur();
    h.editor.focus();
    assert.equal(h.document.activeElement.classList.contains('ProseMirror'), true);
  }
  h.destroy();
});

test('a gloss inside a quote still maps past the line prefixes', () => {
  const text = '> ```{.gloss}\n> \\tx-seh mbuzi\n> ```\n';
  const h = open(text);
  caretInCell(h, '[data-fwmd-cell="tx"]', 1);
  assert.equal(h.caret(), text.indexOf('mbuzi') + 1);
  h.destroy();
});

test('typing one word gives the host one minimal change per keystroke', () => {
  const h = open('Say now.\n\nAnother paragraph.\n');
  h.editor.revealRange(3);
  for (const ch of ' it') {
    const view = h.editor.getViewState();
    h.editor.applyEdits([{ from: view.head, to: view.head, insert: ch }]);
    h.editor.revealRange(view.head + 1);
  }
  assert.deepEqual(
    h.changes.map((c) => c.changes),
    [
      [{ from: 3, to: 3, insert: ' ' }],
      [{ from: 4, to: 4, insert: 'i' }],
      [{ from: 5, to: 5, insert: 't' }],
    ],
  );
  h.destroy();
});

test('a quick fix with an id applies its edit, then asks the host to run the rest', async () => {
  const order = [];
  const h = open('helo world\n', {
    getCodeActions: async () => [
      { title: 'Fix', edits: [{ from: 0, to: 4, insert: 'hello' }], id: '7' },
    ],
    onChange: (e) => order.push(['change', e.text]),
    runCodeAction: (id) => order.push(['run', id]),
  });
  h.editor.revealRange(2);
  h.pmEl().dispatchEvent(new h.window.KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  h.clickButton(h.document.querySelector('.fwmd-quickfix-item'));
  assert.deepEqual(order, [
    ['change', 'hello world\n'],
    ['run', '7'],
  ]);
  h.destroy();
});

/** Makes jsdom answer `posAtCoords` with a place in the text holding `needle`. */
function pointAt(h, needle, offset) {
  const walker = h.document.createTreeWalker(h.pmEl(), 4);
  let node = walker.nextNode();
  while (node && !node.data.includes(needle)) node = walker.nextNode();
  const at = node.data.indexOf(needle) + offset;
  h.document.elementFromPoint = () => node.parentElement;
  h.document.caretPositionFromPoint = () => ({ offsetNode: node, offset: at });
}

test('setCaretAtPoint puts the caret under the pointer, keeping a selection clicked inside', () => {
  const text = 'one two three\n\nfour five\n';
  const h = open(text);
  h.editor.revealRange(0);
  pointAt(h, 'five', 2);
  h.editor.setCaretAtPoint(30, 60);
  assert.equal(h.caret(), text.indexOf('five') + 2);

  const from = text.indexOf('two');
  h.editor.revealRange(from, from + 3);
  pointAt(h, 'two', 1);
  h.editor.setCaretAtPoint(30, 60);
  const { anchor, head } = h.editor.getViewState();
  assert.deepEqual([anchor, head], [from, from + 3]);
  h.destroy();
});

test('the caret fits the source after a space or hyphen is typed into a cell', () => {
  const h = open('```{.gloss}\n\\mb  muon -a mbuzi\n\\ge  see -FV goat\n\\tx  muona mbuzi\n```\n');
  const cell = (morph, word = 0) => `[data-fwmd-cell="mb"][data-word="${word}"][data-morph="${morph}"]`;
  const type = (selector, value, offset) => {
    const el = h.container.querySelector(selector);
    el.focus();
    el.textContent = value;
    h.document.getSelection().setBaseAndExtent(el.firstChild, offset, el.firstChild, offset);
    el.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  };
  const before = () => h.source().slice(0, h.caret());

  type(cell(0), 'mu on', 3);
  assert.ok(before().endsWith(' mu.'), before());
  type(cell(0), 'mu-on', 5);
  assert.match(before(), /mu- +on$/);
  caretInCell(h, cell(1), 2);
  assert.ok(before().endsWith(' -a'), before());
  caretInCell(h, cell(0, 1), 5);
  assert.ok(before().endsWith(' mbuzi'), before());
  h.destroy();
});

test('a range revealed across two gloss cells is reported as asked, not as the whole block', () => {
  const text = 'before\n\n```{.gloss}\n\\mb  muon -a mbuzi\n\\ge  see -FV goat\n\\tx  muona mbuzi\n```\n';
  const h = open(text);
  for (const focus of [true, false]) {
    const from = text.indexOf('muon');
    const to = text.indexOf('-a') + 2;
    h.editor.revealRange(from, to, { focus });
    const { anchor, head } = h.editor.getViewState();
    assert.deepEqual([anchor, head], [from, to], `focus: ${focus}`);
  }
  h.destroy();
});

test('visible ranges follow the blocks on screen', () => {
  const text = 'one\n\ntwo\n\nthree\n';
  const h = open(text);
  const onScreen = (el) => {
    el.getBoundingClientRect = () => ({ top: 10, bottom: 30, height: 20 });
  };
  const offScreen = (el) => {
    el.getBoundingClientRect = () => ({ top: -50, bottom: -30, height: 20 });
  };
  const paragraphs = [...h.pmEl().querySelectorAll(':scope > p')];
  offScreen(paragraphs[0]);
  onScreen(paragraphs[1]);
  offScreen(paragraphs[2]);
  const shown = () => h.editor.getViewState().visible.map((r) => text.slice(r.from, r.to).trim());
  assert.deepEqual(shown(), ['two']);
  h.destroy();
});

for (const eol of ['\n', '\r\n']) {
  test(`a place in the front matter is revealed in its box and reported back (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const text = DOC.replaceAll('\n', eol);
    const h = open(text);
    const from = text.indexOf('seh');
    h.editor.revealRange(from, from + 3);
    const box = h.document.activeElement;
    assert.equal(box.className.includes('fwmd-meta-textarea'), true);
    assert.equal(box.closest('[hidden]') === null, true);
    const { anchor, head } = h.editor.getViewState();
    assert.deepEqual([anchor, head], [from, from + 3]);
    assert.equal(h.source(), text);
    h.destroy();
  });
}

test('a range revealed in the front matter without focus is reported, not opened', () => {
  const h = open(DOC);
  const from = DOC.indexOf('seh');
  h.editor.revealRange(from, from + 3, { focus: false });
  assert.equal(h.caret(), from + 3);
  assert.equal(h.container.querySelector('.fwmd-toolbar-meta-drawer').hidden, true);
  h.destroy();
});

test('a caret in a table cell maps to its source', () => {
  const text = '| a | b |\n|---|---|\n| one | two |\n';
  const h = open(text);
  const at = text.indexOf('two') + 1;
  h.editor.revealRange(at);
  assert.equal(h.caret(), at);
  h.destroy();
});

test('scrollToSource leaves the caret where it was', () => {
  const h = open(DOC);
  const at = DOC.indexOf('now');
  h.editor.revealRange(at);
  h.editor.scrollToSource(DOC.indexOf('hut'));
  assert.equal(h.caret(), at);
  h.destroy();
});

test('revealRange to a whole block selects no node, which the next key would replace', () => {
  const text = 'Say.\n\n<div>x</div>\n\n---\n';
  const h = open(text);
  for (const needle of ['<div>x</div>', '---']) {
    const from = text.indexOf(needle);
    h.editor.revealRange(from, from + needle.length);
    sameNode(h.container.querySelector('.ProseMirror-selectednode'), null);
    const { anchor, head } = h.editor.getViewState();
    assert.deepEqual([anchor, head], [from, from + needle.length]);
  }
  h.destroy();
});

for (const [what, block] of [
  ['raw HTML', '<div>x</div>'],
  ['an example', '```{.gloss}\n\\tx  a\n```'],
  ['front matter', '---\nfwmd: 1\n---'],
]) {
  test(`Backspace at the start of the text after ${what} does not remove it`, () => {
    const text = `${block}\n\nTail.\n`;
    const h = open(text);
    h.editor.revealRange(text.indexOf('Tail'));
    h.pressKey(null, 'Backspace');
    assert.equal(h.source(), text);
    h.destroy();
  });
}
