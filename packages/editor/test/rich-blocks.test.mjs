import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { mountTestEditor } from './_dom-harness.mjs';
import { sameNode } from './_same-node.mjs';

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

// ---- caption editing in Rich mode (#6, #36, spec R-L3-5) ----
// The caption is a nested editor: the Writer types plain words and formatting stays rendered.

function captionView(h, index = 0) {
  return h.pmEl().querySelectorAll('.fwmd-caption')[index].fwmdCaptionView;
}

/** The Writer types `text` as plain words (no markup is interpreted) in an empty-then-typed caption. */
function editCaption(h, text, index = 0) {
  const cap = h.pmEl().querySelectorAll('.fwmd-caption')[index];
  cap.focus();
  const v = cap.fwmdCaptionView;
  text = text.replace(/\s*[\r\n]+\s*/g, ' '); // a key press cannot type a line break here
  const { tr, doc } = v.state;
  v.dispatch(text ? tr.replaceWith(1, doc.content.size - 1, v.state.schema.text(text)) : tr.delete(1, doc.content.size - 1));
  return cap;
}

/** The Writer types `text` at the caret, as a key press would. */
function typeAt(h, pos, text, index = 0) {
  const v = captionView(h, index);
  v.focus();
  v.dispatch(v.state.tr.insertText(text, pos));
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

test('rich caption: formatting stays rendered while the caption has focus, and focus changes nothing', () => {
  const src = `![A *small* [hut]{lang=sw} here](pictures/hut.jpg){guid=${GUID}}\n`;
  const h = mount(src);
  const cap = h.pmEl().querySelector('.fwmd-caption');
  assert.ok(cap.querySelector('em'), 'emphasis drawn at rest');
  cap.focus();
  cap.dispatchEvent(new h.window.FocusEvent('focus'));
  assert.ok(cap.querySelector('em'), 'emphasis drawn while focused');
  assert.ok(cap.querySelector('span[lang="sw"]'), 'language span drawn while focused');
  assert.equal(cap.textContent, 'A small hut here', 'no markup text while focused');
  assert.ok(!/[*\[\]{}]/.test(cap.textContent));
  cap.dispatchEvent(new h.window.FocusEvent('blur'));
  assert.equal(h.editor.getText(), src, 'an untouched caption is byte-identical');
  h.destroy();
});

test('rich caption: typing inside emphasis keeps it emphasised and writes the same markup', () => {
  const h = mount('![A *small* hut](pictures/hut.jpg)\n');
  const v = captionView(h);
  // "A small hut": position 1 is the paragraph start; "small" spans 3..8
  typeAt(h, 6, 'ish');
  assert.equal(h.editor.getText(), '![A *smaishll* hut](pictures/hut.jpg)\n');
  assert.equal(v.dom.querySelector('em').textContent, 'smaishll');
  h.destroy();
});

test('rich caption: typing inside a language span keeps the language', () => {
  const h = mount('![A [hut]{lang=sw} here](pictures/hut.jpg)\n');
  // "A hut here": hut spans 3..6
  typeAt(h, 5, 'X');
  assert.equal(h.editor.getText(), '![A [huXt]{lang=sw} here](pictures/hut.jpg)\n');
  assert.equal(captionView(h).dom.querySelector('span[lang="sw"]').textContent, 'huXt');
  h.destroy();
});

test('rich caption: undo restores the old caption, formatting included; an empty caption writes ![](path)', () => {
  const src = `![A hut](pictures/hut.jpg){guid=${GUID}}\n`;
  const h = mount(src);
  editCaption(h, '');
  assert.equal(h.editor.getText(), `![](pictures/hut.jpg){guid=${GUID}}\n`);
  h.pressKey(h.pmEl().querySelector('.fwmd-caption'), 'z', { ctrlKey: true });
  assert.equal(h.editor.getText(), src);
  assert.equal(h.pmEl().querySelector('.fwmd-caption').textContent, 'A hut');
  h.destroy();
  const f = mount('![A *small* hut](pictures/hut.jpg)\n');
  typeAt(f, 2, 'q');
  assert.equal(f.editor.getText(), '![Aq *small* hut](pictures/hut.jpg)\n');
  f.pressKey(f.pmEl().querySelector('.fwmd-caption'), 'z', { ctrlKey: true });
  assert.equal(f.editor.getText(), '![A *small* hut](pictures/hut.jpg)\n');
  assert.ok(f.pmEl().querySelector('.fwmd-caption em'), 'emphasis back after undo');
  f.pressKey(f.pmEl().querySelector('.fwmd-caption'), 'y', { ctrlKey: true });
  assert.equal(f.editor.getText(), '![Aq *small* hut](pictures/hut.jpg)\n');
  f.destroy();
});

test('rich caption: Ctrl-B and Ctrl-I apply and remove strong and emphasis, and the result round-trips', async () => {
  const { parseFwmd } = await import('../dist/index.js');
  const h = mount('![A hut here](pictures/hut.jpg){guid=' + GUID + '}\n');
  const cap = h.pmEl().querySelector('.fwmd-caption');
  const v = captionView(h);
  const { TextSelection } = await import('prosemirror-state');
  const select = (a, b) => v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, a, b)));
  v.focus();
  select(3, 6); // "hut"
  h.pressKey(cap, 'b', { ctrlKey: true });
  assert.equal(h.editor.getText(), '![A **hut** here](pictures/hut.jpg){guid=' + GUID + '}\n');
  assert.ok(cap.querySelector('strong'), 'strong drawn');
  select(3, 6);
  h.pressKey(cap, 'i', { ctrlKey: true });
  assert.ok(cap.querySelector('em strong, strong em'), 'both drawn');
  const both = h.editor.getText();
  const para = parseFwmd(both).doc.firstChild;
  assert.equal(para.childCount, 1);
  assert.equal(para.firstChild.attrs.guid, GUID);
  const h2 = mount(both);
  assert.ok(h2.pmEl().querySelector('.fwmd-caption em') && h2.pmEl().querySelector('.fwmd-caption strong'), 'reload keeps both');
  h2.destroy();
  select(3, 6);
  h.pressKey(cap, 'b', { ctrlKey: true });
  select(3, 6);
  h.pressKey(cap, 'i', { ctrlKey: true });
  assert.equal(h.editor.getText(), '![A hut here](pictures/hut.jpg){guid=' + GUID + '}\n');
  assert.ok(!cap.querySelector('em, strong'));
  h.destroy();
});

test('rich caption: a { typed in a code span stays a plain { in the code, and in plain text it is escaped', async () => {
  const h = mount('![a `x` b](pictures/hut.jpg){guid=' + GUID + '}\n');
  const v = captionView(h);
  typeAt(h, 4, '{'); // after x, inside the code mark
  assert.equal(h.editor.getText(), '![a `x{` b](pictures/hut.jpg){guid=' + GUID + '}\n');
  assert.equal(v.dom.querySelector('code').textContent, 'x{');
  const h2 = mount(h.editor.getText());
  assert.equal(h2.pmEl().querySelector('.fwmd-caption code').textContent, 'x{');
  assert.equal(h2.pmEl().querySelector('.fwmd-caption').textContent, 'a x{ b');
  typeAt(h, 1, '{'); // plain text before the code
  assert.equal(h.editor.getText(), '![\\{a `x{` b](pictures/hut.jpg){guid=' + GUID + '}\n');
  const h3 = mount(h.editor.getText());
  assert.equal(h3.pmEl().querySelector('.fwmd-caption').textContent, '{a x{ b');
  h.destroy();
  h2.destroy();
  h3.destroy();
});

test('rich caption: an empty caption shows its placeholder', () => {
  const h = mount('![](pictures/hut.jpg)\n');
  const p = h.pmEl().querySelector('.fwmd-caption p');
  assert.ok(p.classList.contains('fwmd-caption-empty'));
  assert.equal(p.getAttribute('data-placeholder'), 'Add a caption');
  h.destroy();
});

test('rich caption: pasted multi-line text stays one line', () => {
  const h = mount('![A hut](pictures/hut.jpg)\n');
  const v = captionView(h);
  const text = v.someProp('clipboardTextParser', (f) => f('x\ny', v.state.doc.resolve(1), false, v));
  v.dispatch(v.state.tr.replaceSelection(text));
  assert.equal(h.editor.getText(), '![x yA hut](pictures/hut.jpg)\n');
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
    // the field keeps exactly what was typed, and a fresh view of the stored text shows it again, unfocused too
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

test('rich caption: during composition the caption keeps its DOM, Enter and undo are left to the IME, and the text lands once composed', () => {
  const h = mount('![A *small* hut](pictures/hut.jpg)\n');
  const cap = h.pmEl().querySelector('.fwmd-caption');
  const v = captionView(h);
  cap.focus();
  cap.dispatchEvent(new h.window.Event('compositionstart', { bubbles: true }));
  assert.equal(v.composing, true);
  const em = cap.querySelector('em');
  const key = (k, init) => {
    const ev = new h.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, isComposing: true, keyCode: 229, ...init });
    cap.dispatchEvent(ev);
    return ev;
  };
  const enter = key('Enter');
  const undo = key('z', { ctrlKey: true });
  assert.equal(enter.defaultPrevented, false, 'Enter belongs to the IME');
  assert.equal(undo.defaultPrevented, false, 'Ctrl+Z belongs to the IME');
  v.dispatch(v.state.tr.insertText('உ', 2));
  sameNode(cap.querySelector('em'), em, 'emphasis element not re-created mid-composition');
  cap.dispatchEvent(new h.window.Event('compositionend', { bubbles: true }));
  assert.equal(h.editor.getText(), '![Aஉ *small* hut](pictures/hut.jpg)\n');
  h.destroy();
});

test('rich caption: the field is a single-line textbox', () => {
  const h = mount('![A hut](pictures/hut.jpg)\n');
  const cap = h.pmEl().querySelector('.fwmd-caption');
  assert.equal(cap.getAttribute('aria-multiline'), 'false');
  assert.equal(cap.getAttribute('role'), 'textbox');
  h.destroy();
});
