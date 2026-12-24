import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTIONS, isShortcut } from '../dist/actions.js';
import { mountTestEditor } from './_dom-harness.mjs';

const SOURCE = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nhello world\n';

/** An editor with `hello` selected. */
function open(source = SOURCE, from = 'hello') {
  const h = mountTestEditor(source);
  const at = source.indexOf(from);
  h.editor.revealRange(at, at + from.length);
  return h;
}

/** A keydown with what Chromium on Windows puts in it; `altGraph` is what it sets for AltGr. */
function press(h, { key, code, keyCode, ctrl = false, alt = false, shift = false, altGraph = false }, target = h.pmEl()) {
  const event = new h.window.KeyboardEvent('keydown', {
    key, code, keyCode, ctrlKey: ctrl, altKey: alt, shiftKey: shift, modifierAltGraph: altGraph, bubbles: true, cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

const ctrl = { ctrl: true };
const ctrlAlt = { ctrl: true, alt: true };
const ctrlShift = { ctrl: true, shift: true };

test('no two actions share a key, and none takes Enter, Tab or Escape', () => {
  const all = Object.values(ACTIONS).flatMap((a) => [a.key, a.alias, a.pcKey].filter(Boolean));
  const same = (k) => k.split('-').sort().join('-').toLowerCase();
  assert.deepEqual(all.map(same), [...new Set(all.map(same))]);
  assert.deepEqual(all.filter((k) => /(^|-)(Enter|Tab|Escape)$/.test(k)), []);
});

test('the Google Docs keys format the selection', () => {
  for (const [name, event, html] of [
    ['Ctrl+Alt+V', { key: 'v', keyCode: 86, ...ctrlAlt }, '[hello]{.v} world'],
    ['Ctrl+Alt+A', { key: 'a', keyCode: 65, ...ctrlAlt }, '[hello]{.a} world'],
    ['Ctrl+Shift+A', { key: 'A', keyCode: 65, ...ctrlShift }, '[hello]{.a} world'],
    ['Ctrl+Shift+7', { key: '&', keyCode: 55, ...ctrlShift }, '1. hello world'],
    ['Ctrl+Shift+9', { key: '(', keyCode: 57, ...ctrlShift }, '1. hello world'],
    ['Ctrl+Shift+8', { key: '*', keyCode: 56, ...ctrlShift }, '- hello world'],
    ['Ctrl+Alt+5', { key: '5', keyCode: 53, ...ctrlAlt }, '##### hello world'],
    ['Ctrl+Alt+6', { key: '6', keyCode: 54, ...ctrlAlt }, '###### hello world'],
    ['Alt+Shift+5', { key: '%', keyCode: 53, alt: true, shift: true }, '~~hello~~ world'],
  ]) {
    const h = open();
    assert.equal(press(h, event).defaultPrevented, true, name);
    assert.ok(h.editor.getText().endsWith(`${html}\n`), `${name}: ${h.editor.getText()}`);
    h.destroy();
  }
});

test('Ctrl+Shift+V is left to the browser, which pastes plain text', () => {
  const h = open();
  assert.equal(press(h, { key: 'V', keyCode: 86, ...ctrlShift }).defaultPrevented, false);
  assert.equal(h.editor.getText(), SOURCE);
  h.destroy();
});

test('Ctrl+\\ clears the formatting and keeps the link and the writing system', () => {
  const source = '---\nfwmd: 1\nvernacular: seh\n---\n\n[***~~hello~~*** [there](/u)]{.v} world\n';
  const h = open(source, 'hello');
  const end = source.indexOf('there') + 5;
  h.editor.revealRange(source.indexOf('hello'), end);
  assert.equal(press(h, { key: '\\', keyCode: 220, ...ctrl }).defaultPrevented, true);
  assert.ok(h.editor.getText().endsWith('[hello [there](/u)]{.v} world\n'), h.editor.getText());
  assert.equal(press(h, { key: '\\', keyCode: 220, ...ctrl }).defaultPrevented, true, 'with nothing left to clear');
  h.destroy();
});

test('Ctrl+] and Ctrl+[ indent and outdent a list item, and outside a list the host has them', () => {
  const list = open('- one\n- two\n', 'two');
  assert.equal(press(list, { key: ']', keyCode: 221, ...ctrl }).defaultPrevented, true);
  assert.equal(list.editor.getText(), '- one\n  - two\n');
  assert.equal(press(list, { key: '[', keyCode: 219, ...ctrl }).defaultPrevented, true);
  assert.equal(list.editor.getText(), '- one\n- two\n');
  list.destroy();
  const plain = open();
  for (const event of [{ key: ']', keyCode: 221 }, { key: '[', keyCode: 219 }]) {
    assert.equal(press(plain, { ...event, ...ctrl }).defaultPrevented, false);
  }
  assert.equal(plain.editor.getText(), SOURCE);
  plain.destroy();
});

test('Ctrl+K opens the link box, and not in a code block', () => {
  const h = open();
  assert.equal(press(h, { key: 'k', keyCode: 75, ...ctrl }).defaultPrevented, true);
  assert.ok(h.document.querySelector('.fwmd-link-popover'));
  h.destroy();
  assert.equal(h.document.querySelector('.fwmd-link-popover'), null, 'it goes with the editor');
  const code = open('```\nhello\n```\n');
  assert.equal(press(code, { key: 'k', keyCode: 75, ...ctrl }).defaultPrevented, false);
  code.destroy();
});

test('Ctrl+Alt shortcuts work on a Cyrillic and a Greek layout, by the position of the key', () => {
  for (const [key, keyCode, html] of [
    ['м', 86, '[hello]{.v} world'],
    ['ω', 86, '[hello]{.v} world'],
    ['ф', 65, '[hello]{.a} world'],
  ]) {
    const h = open();
    // The harness loads prosemirror-keymap as on Linux, which would also fall back; on Windows only we do.
    assert.equal(press(h, { key, keyCode, ...ctrlAlt }).defaultPrevented, true, key);
    assert.ok(h.editor.getText().endsWith(`${html}\n`), `${key}: ${h.editor.getText()}`);
    h.destroy();
  }
});

test('a character typed with AltGr is never taken', () => {
  const typed = [
    ['ą', 65], ['á', 65], ['@', 86], ['€', 69], ['ś', 83], ['ć', 67], ['ż', 90], ['ź', 88], ['@', 50], ['{', 55], ['}', 48], ['[', 56],
    ['\\', 220], [']', 57], ['ę', 69], ['å', 65],
    // German: AltGr+m, +ß and ++.
    ['µ', 77], ['\\', 219], ['~', 187],
  ];
  for (const [key, keyCode] of typed) {
    // As Chromium sends it, with AltGraph and without Ctrl or Alt, and the worse case with them.
    for (const mods of [{ altGraph: true }, { altGraph: true, ...ctrlAlt }, { altGraph: true, ...ctrlAlt, shift: true }]) {
      const h = open();
      assert.equal(press(h, { key, keyCode, ...mods }).defaultPrevented, false, `${key} ${JSON.stringify(mods)}`);
      assert.equal(h.editor.getText(), SOURCE);
      h.destroy();
    }
  }
});

test('in a code block a formatting key changes nothing in the toolbar, and is marked for the host', () => {
  const source = '---\nfwmd: 1\nvernacular: seh\n---\n\n```\nhello\n```\n';
  for (const select of [false, true]) {
    for (const [name, event] of [
      ['Ctrl+Alt+V', { key: 'v', keyCode: 86, ...ctrlAlt }],
      ['Ctrl+Alt+A', { key: 'a', keyCode: 65, ...ctrlAlt }],
      ['Ctrl+Shift+A', { key: 'A', keyCode: 65, ...ctrlShift }],
      ['Ctrl+Shift+Space', { key: ' ', keyCode: 32, ...ctrlShift }],
      ['Ctrl+B', { key: 'b', keyCode: 66, ...ctrl }],
      ['Ctrl+I', { key: 'i', keyCode: 73, ...ctrl }],
      ['Ctrl+Shift+X', { key: 'X', keyCode: 88, ...ctrlShift }],
      ['Alt+Shift+5', { key: '%', keyCode: 53, alt: true, shift: true }],
      ['Ctrl+`', { key: '`', keyCode: 192, ...ctrl }],
      ['Ctrl+K', { key: 'k', keyCode: 75, ...ctrl }],
    ]) {
      const h = mountTestEditor(source, { toolbar: 'full' });
      const at = source.indexOf('hello');
      h.editor.revealRange(at, select ? at + 5 : at);
      const toolbar = () => h.document.querySelector('.fwmd-toolbar')?.innerHTML;
      const before = toolbar();
      assert.ok(before, 'the toolbar is there');
      const sent = press(h, event);
      assert.equal(sent.fwmdUnused, true, name);
      assert.equal(toolbar(), before, `${name}: the toolbar`);
      assert.equal(h.editor.getText(), source, name);
      h.destroy();
    }
  }
});

test('in a code block Ctrl+] and Ctrl+[ and every key the editor does not own stay the host\'s', () => {
  const h = open('```\nhello\n```\n');
  for (const event of [
    { key: ']', keyCode: 221, ...ctrl }, { key: '[', keyCode: 219, ...ctrl }, { key: 'Tab', keyCode: 9, ...ctrl },
    { key: 's', keyCode: 83, ...ctrl }, { key: 'p', keyCode: 80, ...ctrl }, { key: 'P', keyCode: 80, ...ctrlShift },
    { key: 'F1', keyCode: 112 },
  ]) {
    const sent = press(h, event);
    assert.deepEqual([sent.fwmdUnused, sent.defaultPrevented], [undefined, false], event.key);
  }
  h.destroy();
});

test('German Ctrl+ö and Ctrl+ß are not taken for the signs a US keyboard has on those keys', () => {
  for (const [key, keyCode] of [['ö', 192], ['ß', 219]]) {
    const h = open('- one\n- two\n', 'two');
    h.editor.revealRange(8, 11);
    const before = h.editor.getText();
    const event = press(h, { key, keyCode, ...ctrl });
    assert.equal(event.defaultPrevented, false, key);
    assert.equal(isShortcut(event), false, key);
    assert.equal(h.editor.getText(), before, key);
    h.destroy();
  }
});
