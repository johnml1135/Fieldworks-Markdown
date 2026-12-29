// A click, tap or (where the host asks) right-click on an underlined word opens its fixes. jsdom has no layout,
// so the click is given to ProseMirror's handleClick with a position; test/geometry.test.mjs does real clicks.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { createRealm, installGlobals, restoreGlobals } from './_dom-harness.mjs';

const { createFwmdEditorState, parseFwmd, diagnosticsPluginKey } = await import('../dist/index.js');
const { setDiagnosticsMeta } = await import('../dist/plugins/diagnostics.js');
const realm = createRealm();
const { window, document } = realm;
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const FIX = [{ title: 'Replace', edits: [] }];
const TEXT = 'A wrod in a [wrod link](https://example.org) here.\n';

function mount(options = {}, text = TEXT) {
  document.body.innerHTML = '<div id="root"></div>';
  const parsed = parseFwmd(text);
  const asked = [];
  const { actions = () => FIX, editable = () => true, ...rest } = options;
  const view = new EditorView(document.getElementById('root'), {
    state: createFwmdEditorState(parsed.doc, {
      withUiPlugins: true,
      toolbar: 'none',
      isEditable: editable,
      getSourceMap: () => parsed.sourceMap,
      getCodeActions: (from, to) => {
        asked.push([from, to]);
        return actions(from, to);
      },
      ...rest,
    }),
  });
  const underline = (word, nth = 0) => {
    let at = -1;
    for (let i = 0; i <= nth; i++) at = text.indexOf(word, at + 1);
    return { severity: 'info', message: 'Unknown word.', from: at, to: at + word.length };
  };
  const mark = (...diagnostics) =>
    view.dispatch(view.state.tr.setMeta(setDiagnosticsMeta, { diagnostics, version: 1, sourceMap: parsed.sourceMap }));
  const marked = (nth = 0) => view.dom.querySelectorAll('.fwmd-diag-info')[nth];
  /** What the browser and ProseMirror do for a click: the press, the caret, then handleClick. */
  const click = (target, pos, init = {}) => {
    target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, ...init }));
    if (!init.shiftKey) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
    const event = new window.MouseEvent('mouseup', { bubbles: true, detail: 1, ...init });
    Object.defineProperty(event, 'target', { value: target });
    view.someProp('handleClick', (f) => f(view, pos, event));
  };
  const menu = () => {
    const el = document.querySelector('.fwmd-quickfix-popover');
    return el && !el.hidden ? el : null;
  };
  const bubble = () => {
    const el = document.querySelector('.fwmd-link-preview');
    return !!el && !el.hidden;
  };
  const key = (name, init = {}) => {
    const event = new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
    view.dom.dispatchEvent(event);
    return event;
  };
  view.focus();
  return { view, parsed, asked, underline, mark, marked, click, menu, bubble, key };
}

describe('quick fixes by pointer', () => {
let saved;
before(() => {
  saved = installGlobals(window);
});
after(() => restoreGlobals(saved));

const open = async (e) => {
  e.mark(e.underline('wrod'));
  e.click(e.marked(), 4);
  await wait();
};

test('a click on an underlined word opens its fixes and leaves the keyboard in the text', async () => {
  const e = mount();
  await open(e);
  assert.ok(e.menu());
  assert.deepEqual(e.asked, [[2, 6]]);
  assert.equal(document.activeElement, e.view.dom);
  assert.equal(e.view.state.selection.from, 4, 'the caret is where it was clicked');
  e.view.destroy();
});

test('typing, Escape, a caret move or a press elsewhere closes the menu', async () => {
  for (const [name, act] of [
    ['typing', (e) => e.view.dispatch(e.view.state.tr.insertText('x'))],
    ['a key', (e) => e.key('x')],
    ['Escape', (e) => assert.equal(e.key('Escape').defaultPrevented, true)],
    ['caret', (e) => e.view.dispatch(e.view.state.tr.setSelection(TextSelection.create(e.view.state.doc, 1)))],
    ['elsewhere', () => document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }))],
  ]) {
    const e = mount();
    await open(e);
    assert.ok(e.menu(), name);
    act(e);
    assert.equal(e.menu(), null, name);
    if (name === 'Escape') assert.equal(e.view.state.selection.empty, true, 'Escape does not select the block');
    e.view.destroy();
  }
});

test('a modifier key alone leaves the menu open', async () => {
  const e = mount();
  await open(e);
  e.key('Shift', { shiftKey: true });
  assert.ok(e.menu());
  e.view.destroy();
});

test('no menu for a modifier or double click, a selection, plain text, read-only, or a host without fixes', async () => {
  for (const init of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { button: 1 }, { detail: 2 }]) {
    const e = mount();
    e.mark(e.underline('wrod'));
    e.click(e.marked(), 4, init);
    await wait();
    assert.deepEqual(e.asked, [], JSON.stringify(init));
    e.view.destroy();
  }

  const selected = mount();
  selected.mark(selected.underline('wrod'));
  selected.click(selected.marked(), 4);
  selected.view.dispatch(selected.view.state.tr.setSelection(TextSelection.create(selected.view.state.doc, 3, 7)));
  await wait();
  assert.deepEqual(selected.asked, []);
  selected.view.destroy();

  const plain = mount();
  plain.mark(plain.underline('wrod'));
  // The pointer is beside the word, though the nearest position is its end.
  plain.click(plain.view.dom.querySelector('p'), 7);
  await wait();
  assert.deepEqual(plain.asked, []);
  plain.view.destroy();

  const readOnly = mount({ editable: () => false });
  await open(readOnly);
  assert.deepEqual(readOnly.asked, []);
  readOnly.view.destroy();

  const none = mount({ getCodeActions: undefined });
  await open(none);
  assert.equal(none.menu(), null);
  none.view.destroy();
});

test('a word with no fixes, or a failed request, shows nothing', async () => {
  for (const actions of [() => [], () => Promise.reject(new Error('no'))]) {
    const e = mount({ actions });
    await open(e);
    assert.equal(e.asked.length, 1);
    assert.equal(e.menu(), null);
    e.view.destroy();
  }
});

test('a whole-block finding opens nothing on click', async () => {
  const text = '```{.gloss}\n\\tx wrod\n```\n';
  const e = mount({}, text);
  e.mark(e.underline('wrod'));
  assert.equal(diagnosticsPluginKey.getState(e.view.state).decorations.find().length, 1);
  // The findings mark the block itself, so the pointer is on the marked element wherever it is in the block.
  const target = e.view.dom.querySelector('.fwmd-diag-info');
  assert.ok(target);
  const event = new window.MouseEvent('mouseup', { detail: 1 });
  Object.defineProperty(event, 'target', { value: target });
  e.view.someProp('handleClick', (f) => f(e.view, 0, event));
  await wait();
  assert.deepEqual(e.asked, []);
  e.view.destroy();
});

test('a late reply opens nothing once the caret, the text or the click has moved on', async () => {
  for (const [name, act] of [
    ['caret', (e) => e.view.dispatch(e.view.state.tr.setSelection(TextSelection.create(e.view.state.doc, 1)))],
    ['text', (e) => e.view.dispatch(e.view.state.tr.insertText('x'))],
    ['another click', (e) => e.click(e.view.dom.querySelector('p'), 1)],
    ['a key', (e) => e.key('Escape')],
    ['elsewhere', () => document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }))],
  ]) {
    const replies = [];
    const e = mount({ actions: () => new Promise((resolve) => replies.push(resolve)) });
    await open(e);
    assert.equal(replies.length, 1, name);
    act(e);
    replies[0](FIX);
    await wait();
    assert.equal(e.menu(), null, name);
    e.view.destroy();
  }
});

test('the link bubble gives way to the fixes and comes back when they close', async () => {
  const e = mount();
  e.mark(e.underline('wrod', 1));
  const at = e.parsed.sourceMap.mdToPm(TEXT.indexOf('wrod', 6) + 2);
  e.click(e.marked(), at);
  await wait();
  assert.ok(e.menu());
  assert.equal(e.bubble(), false);
  e.key('Escape');
  assert.equal(e.menu(), null);
  assert.equal(e.bubble(), true);
  e.view.destroy();
});

test('right-click opens the fixes only where the host asks, and only on an underlined word', async () => {
  const rightClick = (target) => {
    target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 2 }));
    const event = new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    target.dispatchEvent(event);
    return event;
  };
  const off = mount();
  off.mark(off.underline('wrod'));
  assert.equal(rightClick(off.marked()).defaultPrevented, false);
  await wait();
  assert.deepEqual(off.asked, []);
  off.view.destroy();

  const on = mount({ quickFixOnContextMenu: true });
  on.mark(on.underline('wrod'));
  assert.equal(rightClick(on.view.dom.querySelector('p')).defaultPrevented, false);
  assert.equal(rightClick(on.marked()).defaultPrevented, true);
  await wait();
  assert.ok(on.menu());
  assert.deepEqual(on.asked, [[2, 6]]);
  on.view.destroy();
});

test('a modified click leaves the menu of a right-click open, as Ctrl+click on macOS is one', async () => {
  for (const held of [0, 60]) {
    const e = mount({ quickFixOnContextMenu: true });
    e.mark(e.underline('wrod'));
    const target = e.marked();
    target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, ctrlKey: true }));
    target.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true }));
    if (held) await wait(held);
    const up = new window.MouseEvent('mouseup', { bubbles: true, detail: 1, ctrlKey: true });
    Object.defineProperty(up, 'target', { value: target });
    e.view.someProp('handleClick', (f) => f(e.view, 4, up));
    await wait();
    assert.ok(e.menu(), `held ${held} ms`);
    e.view.destroy();
  }
});

test('a finding that is removed or changed takes its menu back; the same one sent again does not', async () => {
  const same = (e) => e.underline('wrod');
  for (const [name, send, stays] of [
    ['same', (e) => e.mark(same(e)), true],
    ['same, with another', (e) => e.mark(same(e), e.underline('here')), true],
    ['removed', (e) => e.mark(), false],
    ['changed', (e) => e.mark({ ...same(e), message: 'Other.' }), false],
    ['moved', (e) => e.mark(e.underline('here')), false],
  ]) {
    for (const when of ['pending', 'open']) {
      const replies = [];
      const e = mount({ actions: () => new Promise((resolve) => replies.push(resolve)) });
      await open(e);
      if (when === 'open') {
        replies[0](FIX);
        await wait();
        assert.ok(e.menu());
      }
      send(e);
      replies[0](FIX);
      await wait();
      assert.equal(!!e.menu(), stays, `${name}, ${when}`);
      e.view.destroy();
    }
  }
});

test('a press on a fix does not take the keyboard from the text', async () => {
  const e = mount();
  await open(e);
  const press = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
  e.menu().querySelector('.fwmd-quickfix-item').dispatchEvent(press);
  assert.equal(press.defaultPrevented, true);
  assert.ok(e.menu());
  e.view.destroy();
});

test('where two findings touch, the one whose words were clicked wins', async () => {
  const e = mount();
  const word = e.underline('wrod');
  e.mark({ ...word, to: word.from + 2 }, { ...word, from: word.from + 2, message: 'Second.' });
  e.click(e.marked(0), 5);
  await wait();
  assert.deepEqual(e.asked, [[word.from, word.from + 2]]);
  e.view.destroy();
});

test('a right-click with no fix says so, and closes like the rest; a click still shows nothing', async () => {
  const e = mount({ quickFixOnContextMenu: true, actions: () => [] });
  e.mark(e.underline('wrod'));
  e.marked().dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await wait();
  assert.equal(e.menu().textContent, 'No suggestions');
  assert.equal(e.menu().querySelector('button'), null);
  assert.equal(e.key('Escape').defaultPrevented, true);
  assert.equal(e.menu(), null);
  e.click(e.marked(), 4);
  await wait();
  assert.equal(e.menu(), null);
  e.view.destroy();
});

test('requesting a second quick fix menu immediately closes the older one (#246)', async () => {
  let calls = 0;
  let releaseSecond;
  const applied = [];
  const ran = [];
  const e = mount({
    actions: () => {
      calls++;
      if (calls === 1) {
        return [{ title: 'Fix both', id: 'f1', edits: [{ from: 2, to: 6, insert: 'word' }] }];
      }
      return new Promise((resolve) => {
        releaseSecond = () => resolve([{ title: 'Second', id: 'f2', edits: [] }]);
      });
    },
    applyEdits: (edits) => (applied.push(edits), true),
    runCodeAction: (id) => ran.push(id),
  });
  await open(e);
  assert.ok(e.menu(), 'first menu is open');
  assert.equal(e.menu().textContent, 'Fix both');

  // Trigger a second menu via Ctrl+. while the second reply is still pending.
  e.key('.', { ctrlKey: true });
  assert.equal(e.menu(), null, 'older menu closes immediately before new request completes');
  assert.deepEqual(applied, []);
  assert.deepEqual(ran, []);

  releaseSecond();
  await wait();
  assert.ok(e.menu(), 'second menu opens when reply arrives');
  assert.equal(e.menu().textContent, 'Second');
  e.view.destroy();
});
});
