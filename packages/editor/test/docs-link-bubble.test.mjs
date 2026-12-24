import assert from 'node:assert/strict';
import test from 'node:test';
import { createFwmdEditorState, parseFwmd, setLink } from '@fwmd/editor';
import { mountTestEditor } from './_dom-harness.mjs';

const DOC = [
  '---',
  'fwmd: 1',
  'vernacular: seh',
  'analysis: en',
  '---',
  '',
  'Visit [Example Site](https://example.org/very/long/path/to/a/resource?query=1) and plain words.',
  '',
  'Also [the *styled* link](https://example.org/styled) and [[vern](/lexicon/vern)]{.v} and [**bold**](/lexicon/bold).',
  '',
  '```',
  'plain code',
  '```',
  '',
].join('\n');

test('link preview bubble: shows on caret in link, Open/Alt+Enter, Edit, Remove, dismiss rules', () => {
  const opened = [];
  const h = mountTestEditor(DOC, {
    onOpenLink: (href) => opened.push(href),
  });
  try {
    const preview = () => h.document.querySelector('.fwmd-link-preview');
    const urlEl = () => preview()?.querySelector('.fwmd-link-preview-url');

    // Hidden initially on plain text
    h.setCursorAt('plain words', 2);
    assert.equal(preview().hidden, true);

    // Caret inside link -> preview shows with full URL in text & title
    h.setCursorAt('Example Site', 3);
    assert.equal(preview().hidden, false);
    assert.equal(urlEl().textContent, 'https://example.org/very/long/path/to/a/resource?query=1');
    assert.equal(urlEl().title, 'https://example.org/very/long/path/to/a/resource?query=1');

    // Open button calls host onOpenLink
    h.clickButton(preview().querySelector('.fwmd-link-preview-open'));
    assert.deepEqual(opened, ['https://example.org/very/long/path/to/a/resource?query=1']);

    // Alt+Enter inside link calls host onOpenLink and consumes the event
    const altEnterIn = h.pressKey(h.pmEl(), 'Enter', { altKey: true });
    assert.equal(altEnterIn.defaultPrevented, true);
    assert.equal(opened.length, 2);

    // Escape dismisses preview until selection moves
    h.pressKey(h.document.body, 'Escape');
    assert.equal(preview().hidden, true);

    // Moving selection to another position inside a link shows preview again
    h.setCursorAt('styled', 2);
    assert.equal(preview().hidden, false);
    assert.equal(urlEl().textContent, 'https://example.org/styled');

    // Non-empty selection hides link preview and shows selection bubble instead
    h.selectText('styled');
    assert.equal(preview().hidden, true);
    assert.equal(h.document.querySelector('.fwmd-bubble-menu').hidden, false);

    // Moving back to collapsed caret inside link shows preview again
    h.setCursorAt('Example Site', 2);
    assert.equal(preview().hidden, false);

    // Edit button closes preview and opens two-field link box pre-filled with Text & Link
    h.clickButton(preview().querySelector('.fwmd-link-preview-edit'));
    assert.equal(preview().hidden, true);
    const pop = h.document.querySelector('.fwmd-link-popover');
    assert.ok(pop, 'Two-field link popover should open from Edit');
    assert.equal(pop.querySelector('.fwmd-link-text-input').value, 'Example Site');
    assert.equal(
      pop.querySelector('.fwmd-link-input').value,
      'https://example.org/very/long/path/to/a/resource?query=1',
    );
    assert.equal(h.document.activeElement, pop.querySelector('.fwmd-link-input'));
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Escape');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);

    // Moving to plain text hides preview and Alt+Enter is NOT consumed
    h.setCursorAt('plain words', 2);
    assert.equal(preview().hidden, true);
    const altEnterOut = h.pressKey(h.pmEl(), 'Enter', { altKey: true });
    assert.equal(altEnterOut.defaultPrevented, false);
    assert.equal(opened.length, 2);

    // Remove button unlinks the full mark range while keeping the link text
    h.setCursorAt('styled', 2);
    assert.equal(preview().hidden, false);
    h.clickButton(preview().querySelector('.fwmd-link-preview-remove'));
    assert.equal(preview().hidden, true);
    assert.ok(h.editor.getText().includes('Also the *styled* link and'));
    assert.ok(!h.editor.getText().includes('https://example.org/styled'));

    // Read-only hides preview
    h.setCursorAt('Example Site', 2);
    assert.equal(preview().hidden, false);
    h.editor.setEditable(false);
    assert.equal(preview().hidden, true);
    h.editor.setEditable(true);

    // Code block never shows preview
    h.setCursorAt('plain code', 2);
    assert.equal(preview().hidden, true);

    // Typing inside a link dismisses the preview bubble
    h.setCursorAt('Example Site', 4);
    assert.equal(preview().hidden, false);
    h.pasteText(h.pmEl(), 'X');
    assert.equal(preview().hidden, true);

    h.assertValidMarkdown('link preview');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
  assert.equal(h.document.querySelector('.fwmd-link-preview'), null);
});

test('link preview bubble: without host onOpenLink, Open falls back to window.open with noopener,noreferrer', () => {
  const h = mountTestEditor('See [guide](https://example.org/guide) here.');
  const prevOpen = h.window.open;
  const opened = [];
  h.window.open = (url, target, features) => {
    opened.push({ url, target, features });
    return null;
  };
  try {
    h.setCursorAt('guide', 2);
    const preview = h.document.querySelector('.fwmd-link-preview');
    assert.equal(preview.hidden, false);
    h.clickButton(preview.querySelector('.fwmd-link-preview-open'));
    assert.deepEqual(opened, [
      { url: 'https://example.org/guide', target: '_blank', features: 'noopener,noreferrer' },
    ]);
    h.pressKey(h.pmEl(), 'Enter', { altKey: true });
    assert.equal(opened.length, 2);
  } finally {
    h.window.open = prevOpen;
    h.destroy();
  }
});

test('link preview bubble: silfw: FieldWorks links are enabled and open via Open and Alt+Enter', () => {
  const opened = [];
  const fwHref = 'silfw://localhost/link?app=flex&database=Sena&tool=lexiconEdit&guid=1234';
  const h = mountTestEditor(`See [Open FW](${fwHref}) here.`, {
    onOpenLink: (href) => opened.push(href),
  });
  try {
    h.setCursorAt('Open FW', 2);
    const preview = h.document.querySelector('.fwmd-link-preview');
    assert.equal(preview.hidden, false);
    assert.equal(preview.querySelector('.fwmd-link-preview-open').disabled, false);
    h.clickButton(preview.querySelector('.fwmd-link-preview-open'));
    assert.deepEqual(opened, [fwHref]);
    const altEnter = h.pressKey(h.pmEl(), 'Enter', { altKey: true });
    assert.equal(altEnter.defaultPrevented, true);
    assert.deepEqual(opened, [fwHref, fwHref]);
  } finally {
    h.destroy();
  }
});

test('link command guard: Alt+/ hides Link inside code_block and does not insert plain text', () => {
  const h = mountTestEditor('```\nhello\n```\n');
  try {
    h.setCursorAt('hello', 2);
    h.pressKey(h.pmEl(), '/', { altKey: true });
    const searchPop = h.document.querySelector('.fwmd-menu-search-popover');
    const searchInput = h.document.querySelector('.fwmd-menu-search-input');
    h.typeIn(searchInput, 'Link');
    const titles = [...searchPop.querySelectorAll('.fwmd-menu-search-title')].map((el) => el.textContent);
    assert.equal(titles.includes('Link'), false, `Link should not be offered inside code_block (got ${titles})`);
    h.pressKey(searchInput, 'Escape');
    assert.equal(h.editor.getText(), '```\nhello\n```\n');

    const parsed = parseFwmd('```\nhello\n```\n');
    assert.ok(parsed.ok);
    const codeState = createFwmdEditorState(parsed.doc);
    assert.equal(setLink('https://example.org')(codeState), false);
  } finally {
    h.destroy();
  }
});

test('link preview bubble: unsafe URL disables Open and blocks Alt+Enter', () => {
  const opened = [];
  const h = mountTestEditor('See bad here.', {
    onOpenLink: (href) => opened.push(href),
  });
  try {
    h.selectText('bad');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), 'javascript:alert(1)');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');

    // Place caret directly inside the rendered <a> (sourceMap re-parsing strips javascript: links)
    const linkEl = h.pmEl().querySelector('a');
    assert.ok(linkEl);
    const range = h.document.createRange();
    range.setStart(linkEl.firstChild, 1);
    range.collapse(true);
    const sel = h.window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    h.document.dispatchEvent(new h.window.Event('selectionchange'));
    h.flushRaf();

    const preview = h.document.querySelector('.fwmd-link-preview');
    assert.equal(preview.hidden, false);
    assert.equal(preview.querySelector('.fwmd-link-preview-open').disabled, true);
    h.clickButton(preview.querySelector('.fwmd-link-preview-open'));
    h.pressKey(h.pmEl(), 'Enter', { altKey: true });
    assert.deepEqual(opened, []);
  } finally {
    h.destroy();
  }
});

test('two-field link editor box: create with Text+Link, edit Text+Link preserving marks/guid, empty URL unlinks, Escape restores focus', () => {
  const guid = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
  const start = [
    'See plain and [[vern](/lexicon/vern)]{.v} and [**bold**](/lexicon/bold)',
    `and [palit](/lexicon/palit){guid=${guid}}.`,
  ].join(' ');
  const h = mountTestEditor(start);
  try {
    // 1. Create a new link at collapsed caret with Text + Link via Ctrl+K (Enter in Text input submits)
    h.setCursorAt('plain', 5);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    let pop = h.document.querySelector('.fwmd-link-popover');
    assert.ok(pop);
    let textInput = pop.querySelector('.fwmd-link-text-input');
    let linkInput = pop.querySelector('.fwmd-link-input');
    assert.equal(h.document.activeElement, linkInput);
    assert.equal(textInput.value, '');
    assert.equal(linkInput.value, '');
    h.typeIn(textInput, ' Docs');
    h.typeIn(linkInput, 'https://example.org/docs');
    h.pressKey(textInput, 'Enter');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    assert.ok(h.editor.getText().includes('plain[ Docs](https://example.org/docs)'));

    // 2. Edit existing **bold** link text AND URL -> strong mark survives
    h.setCursorAt('bold', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    textInput = pop.querySelector('.fwmd-link-text-input');
    linkInput = pop.querySelector('.fwmd-link-input');
    assert.equal(textInput.value, 'bold');
    assert.equal(linkInput.value, '/lexicon/bold');
    h.typeIn(textInput, 'bolder');
    h.typeIn(linkInput, '/lexicon/bolder');
    h.pressKey(linkInput, 'Enter');
    assert.ok(h.editor.getText().includes('[**bolder**](/lexicon/bolder)'));

    // 3. Edit existing [[vern](/lexicon/vern)]{.v} text AND URL -> .v survives
    h.setCursorAt('vern', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-text-input'), 'ndapa');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/ndapa');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.ok(h.editor.getText().includes('[[ndapa](/lexicon/ndapa)]{.v}'));

    // 4. Edit existing guid= link text AND URL -> guid= survives
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-text-input'), 'palita');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/palita');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.ok(h.editor.getText().includes(`[palita](/lexicon/palita){guid=${guid}}`));

    // 5. Escape from Text input dismisses without changes and restores focus to editor
    const beforeEsc = h.editor.getText();
    h.setCursorAt('palita', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    textInput = pop.querySelector('.fwmd-link-text-input');
    h.typeIn(textInput, 'cancelled');
    h.pressKey(textInput, 'Escape');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    assert.equal(h.editor.getText(), beforeEsc);
    assert.equal(h.document.activeElement, h.pmEl());

    // 6. Empty URL on existing link removes the link while keeping the text
    h.setCursorAt('bolder', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.ok(h.editor.getText().includes('**bolder**'));
    assert.ok(!h.editor.getText().includes('/lexicon/bolder'));

    h.assertValidMarkdown('two-field link popover');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
  assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
});
