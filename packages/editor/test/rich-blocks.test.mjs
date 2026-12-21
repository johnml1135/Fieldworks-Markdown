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
