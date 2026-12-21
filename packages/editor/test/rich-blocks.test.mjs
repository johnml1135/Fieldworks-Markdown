import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { mountTestEditor } from './_dom-harness.mjs';

const GUID = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';

function mount(text) {
  const h = mountTestEditor(text);
  h.editor.setMode('rich');
  return h;
}

test('rich: bullet and ordered lists are list elements, not "- " text', () => {
  const src = '- one\n- two\n\n3. three\n4. four\n';
  const h = mount(src);
  const pm = h.pmEl();
  assert.equal(pm.querySelectorAll('ul > li').length, 2);
  assert.equal(pm.querySelectorAll('ol > li').length, 2);
  assert.equal(pm.querySelector('ol').getAttribute('start'), '3');
  assert.ok(!/(^|\n)\s*- /.test(pm.textContent), pm.textContent);
  assert.ok(!pm.textContent.includes('3.'), pm.textContent);
  assert.equal(h.editor.getText(), src);
  h.destroy();
});

test('rich: pictures draw as an img with a visible caption, with or without a guid, and round-trip', () => {
  const src =
    `![A hut](pictures/hut.jpg){guid=${GUID}}\n\n` +
    '![A well](pictures/well.png)\n';
  const h = mount(src);
  const pm = h.pmEl();
  const imgs = [...pm.querySelectorAll('.fwmd-figure img')];
  assert.equal(imgs.length, 2);
  assert.equal(imgs[0].getAttribute('src'), 'pictures/hut.jpg');
  assert.equal(imgs[0].getAttribute('alt'), 'A hut');
  assert.equal(imgs[0].getAttribute('data-guid'), GUID);
  assert.equal(imgs[1].getAttribute('alt'), 'A well');
  assert.equal(imgs[1].hasAttribute('data-guid'), false);
  const captions = [...pm.querySelectorAll('.fwmd-caption')].map((c) => c.textContent);
  assert.deepEqual(captions, ['A hut', 'A well']);
  assert.ok(!pm.textContent.includes('!['));
  assert.ok(!pm.textContent.includes('{guid'));
  assert.equal(h.editor.getText(), src);
  h.destroy();
});

const STYLED =
  'Before.\n\n' +
  '::: {custom-style="Example Sentence"}\n\n' +
  'Ngiliona nyumba.\n\n' +
  ':::\n\n' +
  'After.\n';

test('rich: custom-style div hides its fences and shows the style name as a label', () => {
  const h = mount(STYLED);
  const pm = h.pmEl();
  const div = pm.querySelector('div.fwmd-div-custom-style');
  assert.ok(div, 'div drawn with custom-style class');
  assert.equal(div.getAttribute('data-fwmd-label'), 'Example Sentence');
  assert.ok(!pm.textContent.includes(':::'));
  assert.ok(!pm.textContent.includes('custom-style'));
  assert.ok(div.textContent.includes('Ngiliona nyumba.'));
  assert.equal(h.editor.getText(), STYLED);
  h.destroy();
});

test('editing text inside a custom-style div keeps fences and attributes byte-identical', () => {
  const h = mount(STYLED);
  h.setCursorAt('nyumba', 0);
  h.editor.applyEdits([]);
  const from = h.editor.getText().indexOf('nyumba');
  h.editor.applyEdits([{ from, to: from + 'nyumba'.length, insert: 'nyumba kubwa' }]);
  assert.equal(h.editor.getText(), STYLED.replace('nyumba.', 'nyumba kubwa.'));
  h.destroy();
});

test('current and source modes keep the markup visible for a custom-style div', () => {
  const h = mount(STYLED);
  h.editor.setMode('source');
  assert.equal(h.editor.getText(), STYLED);
  assert.ok(h.container.textContent.includes('custom-style="Example Sentence"'));
  h.destroy();
});

test('rich: host resolveImageSrc maps the picture src but the text keeps the original path', () => {
  const src = '![A hut](pictures/hut.jpg)\n';
  const h = mountTestEditor(src, { resolveImageSrc: (s) => `https://webview.test/doc/${s}` });
  h.editor.setMode('rich');
  const img = h.pmEl().querySelector('.fwmd-figure img');
  assert.equal(img.getAttribute('src'), 'https://webview.test/doc/pictures/hut.jpg');
  assert.equal(h.editor.getText(), src);
  h.destroy();
});

test('rich: host hears whether a picture loaded; a failed load marks the figure broken', () => {
  const seen = [];
  const h = mountTestEditor('![A hut](pictures/hut.jpg)\n', { onImageLoad: (i) => seen.push(i) });
  h.editor.setMode('rich');
  const img = h.pmEl().querySelector('.fwmd-figure img');
  img.dispatchEvent(new img.ownerDocument.defaultView.Event('error'));
  assert.deepEqual(seen, [{ src: 'pictures/hut.jpg', loaded: false, naturalWidth: 0 }]);
  assert.ok(h.pmEl().querySelector('.fwmd-figure-broken'));
  h.destroy();
});

// ---- caption editing in Rich mode (#6, spec R-L3-5) ----

function editCaption(h, text, index = 0) {
  const cap = h.pmEl().querySelectorAll('.fwmd-caption')[index];
  cap.focus();
  cap.textContent = text;
  cap.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  return cap;
}

test('rich caption: editing changes only the caption, for pictures with and without a guid', () => {
  const src =
    `![A hut](pictures/hut.jpg "Hut"){.wide guid=${GUID} width=50%}\n\n` +
    '![A well](pictures/well.png){.x}\n';
  const h = mount(src);
  editCaption(h, 'A tall hut', 0);
  editCaption(h, 'A deep well', 1);
  assert.equal(
    h.editor.getText(),
    `![A tall hut](pictures/hut.jpg "Hut"){.wide guid=${GUID} width=50%}\n\n` +
      '![A deep well](pictures/well.png){.x}\n',
  );
  h.destroy();
});

test('rich caption: emphasis and a language span survive a text edit and show formatted at rest', () => {
  const src = '![A *small* [hut]{lang=sw} here](pictures/hut.jpg)\n';
  const h = mount(src);
  const cap = h.pmEl().querySelector('.fwmd-caption');
  assert.ok(cap.querySelector('em'), 'emphasis drawn');
  assert.ok(!cap.textContent.includes('*'));
  cap.focus();
  assert.equal(cap.textContent, 'A *small* [hut]{lang=sw} here');
  editCaption(h, 'A *small* [hut]{lang=sw} there');
  assert.equal(h.editor.getText(), '![A *small* [hut]{lang=sw} there](pictures/hut.jpg)\n');
  cap.dispatchEvent(new h.window.FocusEvent('blur'));
  assert.ok(cap.querySelector('em'), 'formatted again after leaving');
  h.destroy();
});

test('rich caption: undo restores the old caption; an empty caption writes ![](path)', () => {
  const src = `![A hut](pictures/hut.jpg){guid=${GUID}}\n`;
  const h = mount(src);
  editCaption(h, '');
  assert.equal(h.editor.getText(), `![](pictures/hut.jpg){guid=${GUID}}\n`);
  h.pressKey(h.pmEl().querySelector('.fwmd-caption'), 'z', { ctrlKey: true });
  assert.equal(h.editor.getText(), src);
  assert.equal(h.pmEl().querySelector('.fwmd-caption').textContent, 'A hut');
  h.destroy();
});

test('rich caption: Backspace in an empty caption keeps the picture; Enter leaves the caption; a stray bracket is escaped', () => {
  const src = '![A hut](pictures/hut.jpg)\n';
  const h = mount(src);
  const cap = editCaption(h, '');
  const bs = h.pressKey(cap, 'Backspace');
  assert.equal(bs.defaultPrevented, false, 'left to the field');
  assert.ok(h.pmEl().querySelector('.fwmd-figure img'), 'picture still there');
  editCaption(h, 'a ] b');
  assert.equal(h.editor.getText(), '![a \\] b](pictures/hut.jpg)\n');
  const en = h.pressKey(cap, 'Enter');
  assert.equal(en.defaultPrevented, true);
  assert.equal(h.editor.getText(), '![a \\] b](pictures/hut.jpg)\n');
  h.destroy();
});

// ---- caption safety: whatever is typed, the picture line re-parses to the same picture ----

const HOSTILE = [
  'a\\', 'a\\\\\\', '\\', '[', ']', ']]', '[[', '][', 'a [', 'a ]', '[hut]{lang=sw}', '\\]', '\\[x]', 'x\\\\]',
  '![x](y)', 'x](http://e){guid=zz} [y', '{guid=}', '{.c guid=1}', 'a\nb', '\\*em\\*', '*em*', '`c`', '<b>', '"q"', 'a\\ b',
  '[a\\]', 'a\\[', '[]', '((', '))', '\\\\', '\\\\[',
];

test('rich caption: for any typed caption the stored text re-parses to the same picture and reads back as typed', async () => {
  const { parseFwmd } = await import('../dist/index.js');
  const src = `![A hut](pictures/hut.jpg "Hut"){.wide guid=${GUID} width=50%}\n`;
  for (const typed of HOSTILE) {
    const h = mount(src);
    const cap = editCaption(h, typed);
    const text = h.editor.getText();
    const parsed = parseFwmd(text);
    assert.ok(parsed.ok, typed);
    const para = parsed.doc.firstChild;
    assert.equal(parsed.doc.childCount, 1, `one block for ${JSON.stringify(typed)}: ${text}`);
    const img = para.firstChild;
    assert.equal(img?.type.name, 'image', `picture survives ${JSON.stringify(typed)}: ${text}`);
    assert.equal(para.childCount, 1, JSON.stringify(typed));
    assert.equal(img.attrs.src, 'pictures/hut.jpg');
    assert.equal(img.attrs.title, 'Hut');
    assert.equal(img.attrs.guid, GUID);
    assert.deepEqual(img.attrs.classes, ['wide']);
    assert.ok(text.endsWith(`{.wide guid=${GUID} width=50%}\n`), text);
    // the field keeps exactly what was typed, and a fresh view of the stored text shows it again
    const expected = typed.replace(/\s*[\r\n]+\s*/g, ' ');
    assert.equal(cap.textContent, expected, 'field untouched while typing');
    const h2 = mount(text);
    const cap2 = h2.pmEl().querySelector('.fwmd-caption');
    cap2.focus();
    assert.equal(cap2.textContent, expected, `reads back as typed: ${JSON.stringify(typed)}`);
    h.destroy();
    h2.destroy();
  }
});

test('rich caption: a trailing backslash keeps the picture and its guid', () => {
  const h = mount(`![A hut](pictures/hut.jpg){guid=${GUID}}\n`);
  editCaption(h, 'a\\');
  assert.equal(h.editor.getText(), `![a\\\\](pictures/hut.jpg){guid=${GUID}}\n`);
  h.destroy();
});

test('rich caption: IME composition guards Enter and Escape; Escape outside composition leaves the field', () => {
  const h = mount('![A hut](pictures/hut.jpg)\n');
  const cap = h.pmEl().querySelector('.fwmd-caption');
  cap.focus();
  const key = (k, init) => {
    const ev = new h.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
    cap.dispatchEvent(ev);
    return ev;
  };
  assert.equal(key('Enter', { isComposing: true }).defaultPrevented, false, 'isComposing');
  assert.equal(key('Escape', { keyCode: 229 }).defaultPrevented, false, 'keyCode 229');
  assert.equal(key('Escape').defaultPrevented, true, 'plain Escape leaves');
  h.destroy();
});

test('rich caption: the field is a single-line textbox', () => {
  const h = mount('![A hut](pictures/hut.jpg)\n');
  const cap = h.pmEl().querySelector('.fwmd-caption');
  assert.equal(cap.getAttribute('aria-multiline'), 'false');
  assert.equal(cap.getAttribute('role'), 'textbox');
  h.destroy();
});
