import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFwmdEditorState,
  externalDecorationsPluginKey,
  parseFwmd,
  sanitizeDecorationColor,
  setExternalDecorationsMeta,
} from '../dist/index.js';
import { open } from './_operate.mjs';

test('sanitizeDecorationColor maps ThemeColor ids, keeps strict hex colors, and rejects injection', () => {
  assert.equal(sanitizeDecorationColor('charts.blue'), 'var(--vscode-charts-blue)');
  assert.equal(
    sanitizeDecorationColor('editorWarning.foreground'),
    'var(--vscode-editorWarning-foreground)',
  );
  assert.equal(
    sanitizeDecorationColor('editor.findMatchHighlightBackground'),
    'var(--vscode-editor-findMatchHighlightBackground)',
  );
  assert.equal(sanitizeDecorationColor('  charts.green  '), 'var(--vscode-charts-green)');

  assert.equal(sanitizeDecorationColor('#abc'), '#abc');
  assert.equal(sanitizeDecorationColor('#abcd'), '#abcd');
  assert.equal(sanitizeDecorationColor('#3794ff'), '#3794ff');
  assert.equal(sanitizeDecorationColor('#3794FF80'), '#3794FF80');

  assert.equal(sanitizeDecorationColor(undefined), undefined);
  assert.equal(sanitizeDecorationColor(''), undefined);
  assert.equal(sanitizeDecorationColor('   '), undefined);
  assert.equal(sanitizeDecorationColor('red'), undefined);
  assert.equal(sanitizeDecorationColor('#12345'), undefined);
  assert.equal(sanitizeDecorationColor('#gggggg'), undefined);
  assert.equal(sanitizeDecorationColor('123.foo'), undefined);
  assert.equal(sanitizeDecorationColor('a..b'), undefined);
  assert.equal(sanitizeDecorationColor('a.'), undefined);
  assert.equal(sanitizeDecorationColor('.a'), undefined);
  assert.equal(sanitizeDecorationColor('var(--vscode-charts-blue)'), undefined);
  assert.equal(sanitizeDecorationColor('red; background: url(evil)'), undefined);
  assert.equal(sanitizeDecorationColor('charts.blue; color: red'), undefined);
  assert.equal(sanitizeDecorationColor('charts.blue) !important'), undefined);
});

test('owner isolation: vern.marks and vern.lens coexist and clearing one preserves the other', () => {
  const source = 'alpha beta gamma\n';
  const h = open(source);
  try {
    h.editor.setDecorations('vern.marks', [
      { start: 0, end: 5, style: 'box', color: 'editorWarning.foreground', hoverMessage: 'Look-alike letter' },
    ]);
    h.editor.setDecorations('vern.lens', [
      { start: 11, end: 16, style: 'underline', color: 'charts.blue', hoverMessage: 'Language lens' },
    ]);

    const boxEls = h.pmEl().querySelectorAll('.fwmd-ext-deco.fwmd-ext-deco-box');
    const ulEls = h.pmEl().querySelectorAll('.fwmd-ext-deco.fwmd-ext-deco-underline');
    assert.equal(boxEls.length, 1);
    assert.equal(ulEls.length, 1);
    assert.equal(boxEls[0].textContent, 'alpha');
    assert.equal(boxEls[0].getAttribute('title'), 'Look-alike letter');
    assert.equal(
      boxEls[0].getAttribute('style'),
      '--fwmd-ext-deco-color: var(--vscode-editorWarning-foreground);',
    );
    assert.equal(ulEls[0].textContent, 'gamma');
    assert.equal(ulEls[0].getAttribute('title'), 'Language lens');
    assert.equal(ulEls[0].getAttribute('style'), '--fwmd-ext-deco-color: var(--vscode-charts-blue);');

    // Replace only vern.marks with empty array
    h.editor.setDecorations('vern.marks', []);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-ext-deco-box').length, 0);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-ext-deco-underline').length, 1);
    assert.equal(h.pmEl().querySelector('.fwmd-ext-deco-underline').textContent, 'gamma');

    const pluginState = externalDecorationsPluginKey.getState(h.view.state);
    assert.equal(
      pluginState.decorations.find(undefined, undefined, (spec) => spec?.owner === 'vern.marks').length,
      0,
    );
    assert.equal(
      pluginState.decorations.find(undefined, undefined, (spec) => spec?.owner === 'vern.lens').length,
      1,
    );

    // Replace vern.lens with updated range using hex color and no hoverMessage
    h.editor.setDecorations('vern.lens', [
      { start: 6, end: 10, style: 'underline', color: '#ff00aa' },
    ]);
    const updated = h.pmEl().querySelectorAll('.fwmd-ext-deco-underline');
    assert.equal(updated.length, 1);
    assert.equal(updated[0].textContent, 'beta');
    assert.equal(updated[0].getAttribute('style'), '--fwmd-ext-deco-color: #ff00aa;');
    assert.equal(updated[0].getAttribute('title'), null);

    // Clear vern.lens
    h.editor.setDecorations('vern.lens', []);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-ext-deco').length, 0);
    assert.equal(externalDecorationsPluginKey.getState(h.view.state).decorations.find().length, 0);
  } finally {
    h.destroy();
  }
});

test('malicious colors, invalid ranges, and empty owners are ignored safely', () => {
  const source = 'hello world\n';
  const h = open(source);
  try {
    h.editor.setDecorations('', [{ start: 0, end: 5, style: 'box' }]);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-ext-deco').length, 0);

    h.editor.setDecorations('vern.marks', [
      { start: 0, end: 5, style: 'box', color: 'red; background: url(https://evil.example)' },
      { start: 5, end: 5, style: 'underline' },
      { start: 8, end: 3, style: 'underline' },
      { start: Number.NaN, end: 4, style: 'box' },
      { start: 6, end: 11, style: 'underline', color: 'notacolor', hoverMessage: '' },
    ]);

    const els = h.pmEl().querySelectorAll('.fwmd-ext-deco');
    assert.equal(els.length, 2);
    assert.equal(els[0].textContent, 'hello');
    assert.equal(els[0].getAttribute('style'), null);
    assert.equal(els[1].textContent, 'world');
    assert.equal(els[1].getAttribute('style'), null);
    assert.equal(els[1].getAttribute('title'), null);
  } finally {
    h.destroy();
  }
});

test('typing remaps existing decorations smoothly without flicker or crash', () => {
  const source = 'hello world\n';
  const parsed = parseFwmd(source);
  assert.ok(parsed.ok);

  let state = createFwmdEditorState(parsed.doc, {
    getSourceMap: () => parsed.sourceMap,
  });

  state = state.apply(
    state.tr.setMeta(setExternalDecorationsMeta, {
      owner: 'vern.lens',
      decorations: [{ start: 6, end: 11, style: 'underline', color: 'charts.blue' }],
      sourceMap: parsed.sourceMap,
    }),
  );

  const before = externalDecorationsPluginKey.getState(state).decorations.find();
  assert.equal(before.length, 1);
  assert.equal(state.doc.textBetween(before[0].from, before[0].to), 'world');

  // Insert "XYZ " before "world"
  state = state.apply(state.tr.insertText('XYZ ', 1));
  const after = externalDecorationsPluginKey.getState(state).decorations.find();
  assert.equal(after.length, 1);
  assert.equal(state.doc.textBetween(after[0].from, after[0].to), 'world');
  assert.equal(after[0].from, before[0].from + 4);
  assert.equal(after[0].to, before[0].to + 4);

  // Also verify via mounted editor on full setText reload
  const h = open(source);
  try {
    h.editor.setDecorations('vern.lens', [{ start: 6, end: 11, style: 'underline' }]);
    h.editor.setText('ABC hello world\n');
    const ul = h.pmEl().querySelector('.fwmd-ext-deco-underline');
    assert.ok(ul);
    assert.equal(ul.textContent, 'world');
  } finally {
    h.destroy();
  }
});

test('overlapping owners both render decorations on the same range', () => {
  const source = 'overlap here\n';
  const h = open(source);
  try {
    h.editor.setDecorations('vern.marks', [{ start: 0, end: 7, style: 'box', hoverMessage: 'mark' }]);
    h.editor.setDecorations('vern.lens', [{ start: 0, end: 7, style: 'underline', hoverMessage: 'lens' }]);
    const found = externalDecorationsPluginKey.getState(h.view.state).decorations.find();
    assert.equal(found.length, 2);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-ext-deco-box').length, 1);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-ext-deco-underline').length, 1);
  } finally {
    h.destroy();
  }
});

test('updating or clearing one owner after editing keeps other owners mapped cleanly', () => {
  const source = 'hello world\n';
  const h = open(source);
  try {
    h.editor.setDecorations('vern.marks', [{ start: 6, end: 11, style: 'box' }]);
    assert.equal(h.pmEl().querySelector('.fwmd-ext-deco-box').textContent, 'world');

    h.editor.setText('XYZ hello world\n');
    assert.equal(h.pmEl().querySelector('.fwmd-ext-deco-box').textContent, 'world');

    // Clearing an unrelated owner must not snap vern.marks back to stale pre-edit offsets.
    h.editor.setDecorations('vern.lens', []);
    assert.equal(h.pmEl().querySelector('.fwmd-ext-deco-box').textContent, 'world');

    // Updating an unrelated owner must likewise preserve vern.marks on "world".
    h.editor.setDecorations('vern.lens', [{ start: 0, end: 3, style: 'underline' }]);
    assert.equal(h.pmEl().querySelector('.fwmd-ext-deco-box').textContent, 'world');
    assert.equal(h.pmEl().querySelector('.fwmd-ext-deco-underline').textContent, 'XYZ');
  } finally {
    h.destroy();
  }
});

test('unknown runtime style falls back safely, cross-block ranges do not throw, and hoverMessage is plain text', () => {
  const source = 'first line\n\nsecond line\n';
  const h = open(source);
  try {
    const xssHover = '<img onerror=alert(1)>';
    h.editor.setDecorations('vern.marks', [
      {
        start: 0,
        end: 5,
        style: 'evil-injected-class',
        hoverMessage: xssHover,
      },
    ]);
    const el = h.pmEl().querySelector('.fwmd-ext-deco');
    assert.ok(el);
    assert.equal(el.getAttribute('class'), 'fwmd-ext-deco fwmd-ext-deco-underline');
    assert.equal(el.getAttribute('title'), xssHover);
    assert.equal(el.querySelector('img'), null);

    // Cross-block range across two paragraphs must not throw.
    assert.doesNotThrow(() => {
      h.editor.setDecorations('vern.lens', [{ start: 0, end: source.length - 1, style: 'box' }]);
    });
    assert.ok(h.pmEl().querySelectorAll('.fwmd-ext-deco-box').length >= 1);
  } finally {
    h.destroy();
  }
});
