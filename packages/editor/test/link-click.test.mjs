/**
 * A click in a link places the caret; only Ctrl+click reaches the browser or a host, such as VS Code's webview, which
 * opens clicked links from a `click` listener on `window`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mountTestEditor } from './_dom-harness.mjs';

const TEXT = [
  '---',
  'fwmd: 1',
  '---',
  '',
  'See [the *words*](https://example.org/p) here.',
  '',
  '![A [caption](https://example.org/c)](hut.png)',
  '',
  '| a |',
  '| - |',
  '| [cell](https://example.org/t) |',
  '',
  '```motif',
  'x',
  '```',
  '',
].join('\n');

/** What became of a click: whether it left the editor, and whether the browser may still act on it. */
function click(target, type = 'click', init = {}) {
  const win = target.ownerDocument.defaultView;
  let left = false;
  const listen = () => (left = true);
  win.addEventListener(type, listen);
  const event = new win.MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, ...init });
  target.dispatchEvent(event);
  win.removeEventListener(type, listen);
  return { left, prevented: event.defaultPrevented };
}

const held = { left: false, prevented: true };
const free = { left: true, prevented: false };

test('a click in a link is kept from the browser and the host; Ctrl+click is not', () => {
  const t = mountTestEditor(TEXT);
  try {
    const links = [...t.container.querySelectorAll('.fwmd-editor a[href]')];
    assert.deepEqual(links.map((a) => a.textContent).sort(), ['caption', 'cell', 'the words']);
    for (const a of links) {
      assert.deepEqual(click(a), held, `click on ${a.textContent}`);
      assert.deepEqual(click(a, 'click', { detail: 2 }), held, 'second click of a double click');
      assert.deepEqual(click(a, 'click', { shiftKey: true }), held, 'Shift+click');
      assert.deepEqual(click(a, 'click', { ctrlKey: true }), free, `Ctrl+click on ${a.textContent}`);
      assert.deepEqual(click(a, 'auxclick', { button: 1 }), held, 'middle click');
      assert.deepEqual(click(a, 'auxclick', { button: 2 }), free, 'right click');
    }
    // A link's formatted words are inside it, and the text around it is not.
    assert.deepEqual(click(t.container.querySelector('.fwmd-editor a em')), held);
    assert.deepEqual(click(t.container.querySelector('.fwmd-pm p')), free);
  } finally {
    t.destroy();
  }
});

test('a custom block takes every click as before, on its links and beside them', () => {
  const heard = [];
  const t = mountTestEditor(TEXT, {
    renderCustomBlock: ({ language }) => {
      if (language !== 'motif') return null;
      const dom = document.createElement('div');
      dom.innerHTML = '<a href="https://example.org/b"><b>block</b></a> <span>beside</span>';
      for (const type of ['click', 'auxclick']) dom.addEventListener(type, (e) => heard.push(e.target.textContent));
      return { dom };
    },
  });
  try {
    const block = t.container.querySelector('.fwmd-custom-block');
    for (const target of [block.querySelector('a b'), block.querySelector('span')]) {
      assert.deepEqual(click(target), free);
      assert.deepEqual(click(target, 'click', { detail: 0 }), free, 'Enter on a focused link');
      assert.deepEqual(click(target, 'auxclick', { button: 1 }), free, 'middle click');
    }
    assert.deepEqual(heard, ['block', 'block', 'block', 'beside', 'beside', 'beside']);
  } finally {
    t.destroy();
  }
});

test('on macOS it is ⌘+click that opens', () => {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const t = mountTestEditor(TEXT);
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel' } });
    const link = t.container.querySelector('.fwmd-pm a[href]');
    assert.deepEqual(click(link, 'click', { metaKey: true }), free);
    assert.deepEqual(click(link, 'click', { ctrlKey: true }), held);
  } finally {
    Object.defineProperty(globalThis, 'navigator', navigator);
    t.destroy();
  }
});

test("Ctrl+click on a caption's link does not also select the caption", () => {
  const t = mountTestEditor(TEXT);
  try {
    const caption = t.container.querySelector('.fwmd-caption');
    const view = caption.fwmdCaptionView;
    // Whether the click is taken, which stops ProseMirror selecting the block that was Ctrl+clicked.
    const taken = (target, ctrlKey) => !!view.someProp('handleClick', (handle) => handle(view, 1, { target, ctrlKey }));
    assert.equal(taken(caption.querySelector('a'), true), true);
    assert.equal(taken(caption.querySelector('a'), false), false);
    assert.equal(taken(caption.querySelector('p'), true), false);
  } finally {
    t.destroy();
  }
});
