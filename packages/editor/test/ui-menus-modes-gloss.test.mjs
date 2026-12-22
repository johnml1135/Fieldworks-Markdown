import assert from 'node:assert/strict';
import test from 'node:test';

import { Selection, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import {
  buildMenuActions,
  createFwmdEditorState,
  formatShortcut,
  highlightYaml,
  isSlashMenuOpen,
  parseFwmd,
  slashMenuPluginKey,
} from '../dist/index.js';
import { createHighlightedTextarea } from '../dist/highlighted-textarea.js';
import { createFloatingOverlay } from '../dist/plugins/floating-overlay.js';
import { FLOATING_SELECTORS, makePasteEvent, mountTestEditor } from './_dom-harness.mjs';

function findNodePos(doc, predicate) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (predicate(node, pos)) {
      found = { node, pos };
      return false;
    }
    return true;
  });
  return found;
}

// ============================================================================
// 1. Alt+/ Menu Search (menu-search.ts)
// ============================================================================

test('menu-search: opens from Rich/Current/Menus, filters, wraps arrows, executes actions & LinkPopover focus, Escape/read-only', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ar',
    'analysis: en',
    'writing-systems:',
    '  ar:',
    '    name: Arabic',
    '---',
    '',
    'Alpha beta gamma.',
  ].join('\n');
  const h = mountTestEditor(src);
  try {
    const pop = h.document.querySelector('.fwmd-menu-search-popover');
    const input = h.document.querySelector('.fwmd-menu-search-input');
    const list = h.document.querySelector('.fwmd-menu-search-list');
    const getTitles = () =>
      [...list.querySelectorAll('.fwmd-menu-search-item .fwmd-menu-search-title')].map(
        (el) => el.textContent,
      );
    const getSelectedIndex = () =>
      [...list.querySelectorAll('.fwmd-menu-search-item')].findIndex((el) =>
        el.classList.contains('is-selected'),
      );

    assert.ok(pop);
    assert.equal(pop.hidden, true);

    // 1. Open via Alt+/ in Rich mode & Escape closes without mutating
    h.setCursorAt('Alpha', 0);
    h.pressKey(h.pmEl(), '/', { altKey: true });
    assert.equal(pop.hidden, false);
    assert.equal(h.document.activeElement, input);
    h.pressKey(input, 'Escape');
    assert.equal(pop.hidden, true);
    assert.equal(h.editor.getText(), src);

    // 2. Open via clicking Menus toolbar button
    h.clickToolbar('Search menus');
    assert.equal(pop.hidden, false);
    assert.equal(h.document.activeElement, input);
    h.pressKey(input, 'Escape');
    assert.equal(pop.hidden, true);

    // 3. Open via Alt+/ from inside Current mode textarea
    h.clickMode('Current');
    assert.equal(h.editor.getMode(), 'current');
    const curTextarea = h.container.querySelector('.fwmd-current-source-input');
    assert.ok(curTextarea);
    curTextarea.focus();
    h.pressKey(curTextarea, '/', { altKey: true });
    assert.equal(pop.hidden, false);
    assert.equal(h.document.activeElement, input);
    h.pressKey(input, 'Escape');
    assert.equal(pop.hidden, true);
    h.clickMode('Rich');

    // 4. Filter queries
    h.pressKey(h.pmEl(), '/', { altKey: true });
    const queries = [
      ['table', (titles) => titles.some((t) => t.includes('Insert 3×3 table'))],
      ['gloss', (titles) => titles.some((t) => t.includes('Insert interlinear gloss'))],
      ['bold', (titles) => titles.includes('Bold')],
      ['source', (titles) => titles.some((t) => t.includes('Full Markdown source'))],
      ['link', (titles) => titles.includes('Link')],
      ['arabic', (titles) => titles.some((t) => /Arabic \(ar\)/i.test(t))],
    ];
    for (const [q, check] of queries) {
      h.typeIn(input, q);
      const titles = getTitles();
      assert.ok(check(titles), `Expected query "${q}" to match in [${titles.join(', ')}]`);
    }

    // Empty state
    h.typeIn(input, 'zzzz-no-match');
    assert.equal(getTitles().length, 0);
    assert.equal(list.querySelector('.fwmd-menu-search-empty')?.textContent, 'No matching actions');
    h.pressKey(input, 'ArrowDown');
    h.pressKey(input, 'ArrowUp');
    h.pressKey(input, 'Enter');
    assert.equal(pop.hidden, false);

    // ArrowDown / ArrowUp wrap-around
    h.typeIn(input, 'heading');
    const count = getTitles().length;
    assert.ok(count >= 4);
    assert.equal(getSelectedIndex(), 0);
    h.pressKey(input, 'ArrowUp');
    assert.equal(getSelectedIndex(), count - 1);
    h.pressKey(input, 'ArrowDown');
    assert.equal(getSelectedIndex(), 0);
    h.pressKey(input, 'ArrowDown');
    assert.equal(getSelectedIndex(), 1);
    h.pressKey(input, 'Escape');
    assert.equal(pop.hidden, true);

    // Execute Bold on selected word via Enter
    h.selectText('beta');
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(input, 'bold');
    h.pressKey(input, 'Enter');
    assert.equal(pop.hidden, true);
    assert.ok(h.editor.getText().includes('**beta**'));

    // Execute Insert link when Aa row is collapsed -> LinkPopover opens AND retains focus on <input>
    const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
    assert.equal(formatRow.hidden, true, 'Aa format row must start collapsed');
    h.selectText('gamma');
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(input, 'link');
    h.pressKey(input, 'Enter');
    assert.equal(pop.hidden, true);
    const linkPop = h.document.querySelector('.fwmd-link-popover');
    const linkInput = h.document.querySelector('.fwmd-link-input');
    assert.ok(linkPop, 'LinkPopover must open');
    assert.ok(linkInput, 'LinkPopover input must exist');
    assert.equal(h.document.activeElement, linkInput, 'LinkPopover input must retain focus');
    h.typeIn(linkInput, 'https://example.org');
    h.pressKey(linkInput, 'Enter');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    assert.ok(h.editor.getText().includes('[gamma](https://example.org)'));

    // Execute Insert table via Enter
    h.setCursorAt('Alpha', 0);
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(input, 'table');
    h.pressKey(input, 'Enter');
    assert.ok(h.editor.getText().includes('| --- | --- | --- |'));

    // Read-only blocks Alt+/
    h.editor.setEditable(false);
    h.pressKey(h.pmEl(), '/', { altKey: true });
    assert.equal(pop.hidden, true);
    h.editor.setEditable(true);

    // Execute View: Full Markdown source via Enter
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(input, 'source');
    h.pressKey(input, 'Enter');
    assert.equal(h.editor.getMode(), 'source');
    h.clickMode('Rich');
    h.assertValidMarkdown('menu-search');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

// ============================================================================
// 2. / Slash Menu (slash-menu.ts)
// ============================================================================

test('slash-menu: triggers at empty start & after whitespace, ignores mid-word/code_block/readonly, navigates & executes', () => {
  const h = mountTestEditor('');
  try {
    h.editor.destroy();
    const hostEl = h.document.createElement('div');
    h.document.body.appendChild(hostEl);

    let editable = true;
    const initialDoc = parseFwmd('').doc;
    const view = new EditorView(hostEl, {
      state: createFwmdEditorState(initialDoc, {
        withUiPlugins: true,
        toolbar: 'none',
        isEditable: () => editable,
      }),
      editable: () => editable,
    });

    const slashEl = () => h.document.querySelector('.fwmd-slash-menu');
    const getItems = () => [...(slashEl()?.querySelectorAll('.fwmd-slash-item') ?? [])];

    // 1. Trigger at start of empty block by typing '/'
    view.dispatch(view.state.tr.insertText('/'));
    assert.equal(isSlashMenuOpen(view.state), true);
    assert.equal(slashEl().hidden, false);
    assert.ok(getItems().length >= 8);

    // Filter by typing 'gl' -> Interlinear gloss
    view.dispatch(view.state.tr.insertText('gl'));
    assert.equal(slashMenuPluginKey.getState(view.state)?.query, 'gl');
    assert.equal(getItems().length, 1);
    assert.equal(
      getItems()[0].querySelector('.fwmd-slash-title')?.textContent,
      'Interlinear gloss',
    );

    // Empty query result
    view.dispatch(view.state.tr.insertText('zzzz'));
    assert.equal(getItems().length, 0);
    assert.equal(
      slashEl().querySelector('.fwmd-slash-empty')?.textContent,
      'No matching commands',
    );

    // Backspace back to '/' and test ArrowDown / ArrowUp wrap-around + Enter execution
    view.dispatch(view.state.tr.delete(view.state.selection.from - 6, view.state.selection.from));
    assert.equal(slashMenuPluginKey.getState(view.state)?.query, '');
    const total = getItems().length;
    assert.equal(slashMenuPluginKey.getState(view.state)?.selectedIndex, 0);
    h.pressKey(view.dom, 'ArrowUp');
    assert.equal(slashMenuPluginKey.getState(view.state)?.selectedIndex, total - 1);
    assert.equal(getItems()[total - 1].getAttribute('aria-selected'), 'true');
    h.pressKey(view.dom, 'ArrowDown');
    assert.equal(slashMenuPluginKey.getState(view.state)?.selectedIndex, 0);

    // Filter to 'table' and press Enter -> deletes '/table' and inserts table
    view.dispatch(view.state.tr.insertText('table'));
    assert.equal(getItems()[0].querySelector('.fwmd-slash-title')?.textContent, 'Table');
    h.pressKey(view.dom, 'Enter');
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);
    assert.ok(findNodePos(view.state.doc, (n) => n.type.name === 'table'));

    // 2. Trigger after whitespace & Escape dismissal
    const para = view.state.schema.nodes.paragraph.create(null, view.state.schema.text('Hello /'));
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, para));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)),
    );
    assert.equal(isSlashMenuOpen(view.state), true);
    assert.equal(slashEl().hidden, false);

    h.pressKey(view.dom, 'Escape');
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);
    assert.ok(view.state.doc.textContent.includes('Hello /'));

    // 3. Does NOT trigger mid-word ('foo/')
    const p2 = view.state.schema.nodes.paragraph.create(null, view.state.schema.text('foo/'));
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, p2));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)),
    );
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);

    // 4. Does NOT trigger inside code_block
    const cb = view.state.schema.nodes.code_block.create(
      { info: 'js', fence: '```' },
      view.state.schema.text('/table'),
    );
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, cb));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)),
    );
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);

    // 4b. Does NOT trigger inside inline code mark (`/`), and blur dismisses open menu
    const codeMark = view.state.schema.marks.code.create();
    const pCode = view.state.schema.nodes.paragraph.create(
      null,
      view.state.schema.text('/', [codeMark]),
    );
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, pCode));
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)),
    );
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);

    // 5. Does NOT trigger when read-only
    const p3 = view.state.schema.nodes.paragraph.create(null, view.state.schema.text('/'));
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, p3));
    const roPos = view.state.doc.content.size - 1;
    editable = false;
    view.setProps({ editable: () => false });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, roPos)));
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);

    // Re-enable editable -> opens, mousedown outside dismisses, click item executes
    editable = true;
    view.setProps({ editable: () => true });
    view.dispatch(view.state.tr.insertText('/h1', roPos - 1, roPos));
    assert.equal(isSlashMenuOpen(view.state), true);
    h.document.body.dispatchEvent(new h.window.MouseEvent('mousedown', { bubbles: true }));
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);

    // Blur dismisses open menu
    view.dispatch(view.state.tr.insertText(' /', view.state.selection.from));
    assert.equal(isSlashMenuOpen(view.state), true);
    view.dom.dispatchEvent(new h.window.FocusEvent('blur'));
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.equal(slashEl().hidden, true);

    view.dispatch(view.state.tr.insertText(' ', view.state.selection.from));
    view.dispatch(view.state.tr.insertText('/h2', view.state.selection.from));
    assert.equal(isSlashMenuOpen(view.state), true);
    h.clickButton(getItems()[0]);
    assert.equal(isSlashMenuOpen(view.state), false);
    assert.ok(findNodePos(view.state.doc, (n) => n.type.name === 'heading' && n.attrs.level === 2));

    view.destroy();
    hostEl.remove();
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

// ============================================================================
// 3. Full 3-way Mode Transition Matrix (Rich <-> Current <-> Source)
// ============================================================================

test('modes: 3-way transition matrix across 11 block/inline contexts', () => {
  const docSrc = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '## Section Heading',
    '',
    'Plain paragraph with [ndapalita]{.v} and [meaning]{.a}.',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    '\\mb-seh  mwana',
    '\\ge-en   child',
    "\\ft-en   'child'",
    '```',
    '',
    '| ColA | ColB |',
    '| --- | --- |',
    '| Cell1 | Cell2 |',
    '',
    '::: {lang=ar}',
    '',
    'Arabic fenced div text.',
    '',
    ':::',
    '',
    '- Bullet item one',
    '',
    '> Blockquote line.',
  ].join('\n');

  const h = mountTestEditor(docSrc);
  try {
    const targets = [
      { name: 'heading', needle: 'Section Heading', expectCurrent: '## Section Heading' },
      { name: 'paragraph', needle: 'Plain paragraph', expectCurrent: 'Plain paragraph' },
      { name: '.v span', needle: 'ndapalita', expectCurrent: '[ndapalita]{.v}' },
      { name: '.a span', needle: 'meaning', expectCurrent: '[meaning]{.a}' },
      { name: 'front_matter fallback', needle: 'vernacular: seh', expectCurrent: '## Section Heading' },
      { name: 'gloss_block', needle: 'mwana', expectCurrent: '\\tx-seh  mwana' },
      { name: 'table cell', needle: 'Cell1', expectCurrent: '| ColA | ColB |' },
      { name: 'fenced_div', needle: 'Arabic fenced div', expectCurrent: '::: {lang=ar}' },
      { name: 'bullet_list', needle: 'Bullet item', expectCurrent: '- Bullet item one' },
      { name: 'blockquote', needle: 'Blockquote line', expectCurrent: '> Blockquote line.' },
    ];

    const verifyCurrentTextarea = (expectedSnippet, ctx) => {
      const ta = h.container.querySelector('.fwmd-current-source-input');
      assert.ok(ta, `Current textarea missing for ${ctx}`);
      assert.ok(
        ta.value.includes(expectedSnippet),
        `Expected Current textarea for ${ctx} to include "${expectedSnippet}", got:\n${ta.value}`,
      );
    };

    for (const t of targets) {
      // Rich -> Current -> Rich
      h.setCursorAt(t.needle, 1);
      h.clickMode('Current');
      assert.equal(h.editor.getMode(), 'current', t.name);
      verifyCurrentTextarea(t.expectCurrent, `${t.name} R->C`);
      h.clickMode('Rich');
      assert.equal(h.editor.getMode(), 'rich', t.name);

      // Rich -> Source -> Current -> Rich on 3 representative non-empty contexts (+ empty = 4 total)
      if (t.name === 'heading' || t.name === 'gloss_block' || t.name === 'fenced_div') {
        h.setCursorAt(t.needle, 1);
        h.clickMode('Source');
        assert.equal(h.editor.getMode(), 'source', t.name);
        assert.ok(h.container.querySelector('.fwmd-full-source'), t.name);
        h.clickMode('Current');
        assert.equal(h.editor.getMode(), 'current', t.name);
        assert.ok(h.container.querySelector('.fwmd-current-source-input'), t.name);
        h.clickMode('Rich');
        assert.equal(h.editor.getMode(), 'rich', t.name);
      }
    }

    h.assertValidMarkdown('3-way matrix');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }

  // 11. Empty paragraph: Rich <-> Current <-> Rich + Rich -> Source -> Current -> Rich
  const hEmpty = mountTestEditor('');
  try {
    hEmpty.clickMode('Current');
    assert.equal(hEmpty.editor.getMode(), 'current');
    assert.equal(hEmpty.container.querySelector('.fwmd-current-source-input')?.value, '');
    hEmpty.clickMode('Rich');
    assert.equal(hEmpty.editor.getMode(), 'rich');

    hEmpty.clickMode('Source');
    assert.equal(hEmpty.editor.getMode(), 'source');
    assert.ok(hEmpty.container.querySelector('.fwmd-full-source'));
    hEmpty.clickMode('Current');
    assert.equal(hEmpty.editor.getMode(), 'current');
    hEmpty.clickMode('Rich');
    assert.equal(hEmpty.editor.getMode(), 'rich');
    assert.deepEqual(hEmpty.uncaughtErrors, []);
  } finally {
    hEmpty.destroy();
  }
});

test('modes: Current editing edge cases (split, transform, same-length+undo, Escape/Ctrl+Enter, sync getText, merge conflict)', (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  let h;
  try {
    h = mountTestEditor('Initial cat text.');
    const curTa = () => h.container.querySelector('.fwmd-current-source-input');
    const curErr = () => h.container.querySelector('.fwmd-current-source-error');

    // 1. Split 1 paragraph into 2 paragraphs via \n\n and switch to Rich
    h.clickMode('Current');
    h.typeIn(curTa(), 'First part.\n\nSecond part.');
    h.clickMode('Rich');
    assert.equal(h.editor.getMode(), 'rich');
    assert.equal(h.editor.getText(), 'First part.\n\nSecond part.');

    // 2. Transform paragraph -> heading -> bullet list -> table -> gloss block
    h.setCursorAt('First part', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), '### New');
    h.clickMode('Rich');
    assert.ok(h.pmEl().querySelector('h3'));
    assert.ok(h.editor.getText().includes('### New'));

    h.setCursorAt('New', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), '- Item 1\n- Item 2');
    h.clickMode('Rich');
    assert.equal(h.pmEl().querySelectorAll('ul li').length, 2);

    h.setCursorAt('Item 1', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), '| H1 | H2 |\n| --- | --- |\n| V1 | V2 |');
    h.clickMode('Rich');
    assert.ok(h.pmEl().querySelector('table'));

    h.setCursorAt('V1', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), '```{.gloss}\n\\tx  w1\n\\ge  g1\n```');
    h.clickMode('Rich');
    assert.ok(h.pmEl().querySelector('.fwmd-gloss'));

    // 3. Same-length edit (cat -> dog) + Undo + re-edit (dog -> cat)
    h.setCursorAt('Second part', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), 'cat');
    h.pressKey(curTa(), 'Escape');
    assert.equal(h.editor.getMode(), 'rich');
    assert.ok(h.editor.getText().endsWith('cat'));

    t.mock.timers.tick(600);
    h.setCursorAt('cat', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), 'dog');
    h.pressKey(curTa(), 'Enter', { ctrlKey: true });
    assert.equal(h.editor.getMode(), 'rich');
    assert.ok(h.editor.getText().endsWith('dog'));

    h.clickToolbar('Undo');
    assert.ok(h.editor.getText().endsWith('cat'));

    h.setCursorAt('cat', 0);
    h.clickMode('Current');
    assert.equal(curTa().value, 'cat');
    h.typeIn(curTa(), 'dog');
    h.clickMode('Rich');
    assert.ok(h.editor.getText().endsWith('dog'));

    h.setCursorAt('dog', 0);
    h.clickMode('Current');
    assert.equal(curTa().value, 'dog');
    h.typeIn(curTa(), 'cat');
    h.clickMode('Rich');
    assert.ok(h.editor.getText().endsWith('cat'));

    // 4. editor.getText() while actively typing in Current flushes live edit synchronously
    h.setCursorAt('cat', 0);
    h.clickMode('Current');
    h.typeIn(curTa(), 'live flushed');
    assert.ok(h.editor.getText().endsWith('live flushed'));
    assert.equal(h.editor.getMode(), 'current');

    // 5. Typing invalid merge conflict keeps error visible and stays in Current
    h.typeIn(curTa(), '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> c');
    h.clickMode('Source');
    assert.equal(h.editor.getMode(), 'current');
    assert.equal(curErr().hidden, false);

    h.typeIn(curTa(), 'recovered');
    h.pressKey(curTa(), 'Escape');
    assert.equal(h.editor.getMode(), 'rich');
    assert.ok(h.editor.getText().endsWith('recovered'));
    h.assertValidMarkdown('current edge cases');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    t.mock.timers.reset();
    h?.destroy();
  }
});

test('modes: Current mode clearing a block completely keeps error visible and stays in Current', () => {
  const h = mountTestEditor('Non-empty block.');
  try {
    h.clickMode('Current');
    const curTa = h.container.querySelector('.fwmd-current-source-input');
    const curErr = h.container.querySelector('.fwmd-current-source-error');
    h.typeIn(curTa, '');
    h.clickMode('Rich');
    assert.equal(h.editor.getMode(), 'current');
    assert.equal(curErr.hidden, false);
  } finally {
    h.destroy();
  }
});

test('modes: Source immediate switch before 150ms debounce emits onChange + nativeSource commits Current first', () => {
  const h = mountTestEditor('Before edit.');
  try {
    h.clickMode('Source');
    assert.equal(h.editor.getMode(), 'source');
    const srcTa = h.container.querySelector('.fwmd-full-source');
    assert.ok(srcTa);

    const beforeCount = h.changes.length;
    h.typeIn(srcTa, '# Immediate Heading\n\nUpdated body.');
    h.clickMode('Rich');
    assert.equal(h.editor.getMode(), 'rich');
    assert.ok(h.changes.length > beforeCount, 'onChange must fire synchronously on Source->Rich');
    assert.equal(h.changes.at(-1).text, '# Immediate Heading\n\nUpdated body.');
    assert.equal(h.editor.getText(), '# Immediate Heading\n\nUpdated body.');
    assert.equal(h.pmEl().querySelector('h1')?.textContent, 'Immediate Heading');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }

  const hNative = mountTestEditor('Native source test.', { nativeSource: true });
  try {
    hNative.clickMode('Current');
    assert.equal(hNative.editor.getMode(), 'current');
    const curTa = hNative.container.querySelector('.fwmd-current-source-input');
    hNative.typeIn(curTa, 'Committed before native source.');
    hNative.clickMode('Source');
    assert.equal(hNative.nativeSourceCalls, 1);
    assert.equal(hNative.editor.getMode(), 'current');
    assert.equal(hNative.editor.getText(), 'Committed before native source.');
    assert.deepEqual(hNative.uncaughtErrors, []);
  } finally {
    hNative.destroy();
  }
});

// ============================================================================
// 4. FLEx GlossNodeView interactive DOM editing (gloss-nodeview.ts)
// ============================================================================

test('gloss-nodeview: cell editing, paste cleaning, blank restore, Source<->Grid toggle, and read-only', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    '\\mb-seh  mw-ana',
    '\\ge-en   CL1-child',
    '\\ps-en   n-n',
    "\\ft-en   'a child'",
    '```',
  ].join('\n');

  const h = mountTestEditor(src);
  try {
    const glossEl = h.pmEl().querySelector('.fwmd-gloss');
    assert.ok(glossEl);

    const txCell = () => glossEl.querySelector('.fwmd-flex-tx .fwmd-flex-cell-input');
    const mbCell = () => glossEl.querySelector('.fwmd-flex-mb .fwmd-flex-cell-input');
    const geCell = () => glossEl.querySelector('.fwmd-flex-ge .fwmd-flex-cell-input');
    const psCell = () => glossEl.querySelector('.fwmd-flex-ps .fwmd-flex-cell-input');
    const ftCell = () => glossEl.querySelector('.fwmd-flex-free-val');
    const toggleBtn = () => glossEl.querySelector('.fwmd-gloss-raw-toggle');

    const editCell = (el, val) => {
      el.focus();
      el.textContent = val;
      el.dispatchEvent(new h.window.Event('input', { bubbles: true }));
      el.dispatchEvent(new h.window.Event('blur', { bubbles: true }));
    };

    editCell(txCell(), 'nyumba');
    editCell(mbCell(), 'ny-umba');
    editCell(geCell(), 'CL9-house');
    editCell(psCell(), 'pre-n');
    editCell(ftCell(), "'a house'");

    const md = h.editor.getText();
    assert.ok(md.includes('nyumba'));
    assert.match(md, /ny- +umba- ana/); // the typed hyphen divides the morpheme (R-L2-13)
    assert.ok(md.includes('CL9.house'));
    assert.ok(md.includes('pre.n'));
    assert.ok(md.includes("'a house'"));
    h.assertValidMarkdown('gloss cell edits');

    // Paste with \n and spaces into \tx/\mb vs \ft
    txCell().focus();
    txCell().textContent = '';
    txCell().dispatchEvent(makePasteEvent(h.window, 'ka\n la '));
    assert.ok(h.editor.getText().includes('ka.la'));
    txCell().dispatchEvent(new h.window.Event('blur', { bubbles: true }));
    assert.equal(txCell().textContent, 'ka.la');

    mbCell().focus();
    mbCell().textContent = '';
    mbCell().dispatchEvent(makePasteEvent(h.window, 'ka-\n la '));
    mbCell().dispatchEvent(new h.window.Event('blur', { bubbles: true }));
    assert.equal(mbCell().textContent, 'ka-');

    ftCell().focus();
    ftCell().textContent = '';
    ftCell().dispatchEvent(makePasteEvent(h.window, "'the\nhouse'"));
    assert.equal(ftCell().textContent, "'the house'");

    // Blank out tx / mb on blur -> restores previous non-empty value
    txCell().focus();
    txCell().textContent = '   ';
    txCell().dispatchEvent(new h.window.Event('input', { bubbles: true }));
    txCell().dispatchEvent(new h.window.Event('blur', { bubbles: true }));
    assert.equal(txCell().textContent, 'ka.la');

    mbCell().focus();
    mbCell().textContent = '';
    mbCell().dispatchEvent(new h.window.Event('input', { bubbles: true }));
    mbCell().dispatchEvent(new h.window.Event('blur', { bubbles: true }));
    assert.equal(mbCell().textContent, 'ka-');
    h.assertValidMarkdown('gloss blank restore');

    // Click Source <-> Grid toggle on gloss block
    assert.equal(toggleBtn().textContent, 'Source');
    h.clickButton(toggleBtn());
    assert.equal(toggleBtn().textContent, 'Grid');
    const rawTa = glossEl.querySelector('.fwmd-gloss-raw');
    assert.ok(rawTa);
    h.typeIn(
      rawTa,
      ['\\tx-seh  bukhu', '\\mb-seh  bukhu', '\\ge-en   book', '\\ps-en   n', "\\ft-en   'book'"].join(
        '\n',
      ),
    );
    h.clickButton(toggleBtn());
    assert.equal(toggleBtn().textContent, 'Source');
    assert.equal(txCell().textContent, 'bukhu');
    assert.equal(geCell().textContent, 'book');
    assert.ok(h.editor.getText().includes('\\tx-seh  bukhu'));

    // Read-only disables contentEditable and hides Source toggle button
    h.editor.setEditable(false);
    assert.equal(toggleBtn().hidden, true);
    const cells = [...glossEl.querySelectorAll('.fwmd-flex-cell-input')];
    assert.ok(cells.length > 0);
    assert.ok(cells.every((c) => c.contentEditable === 'false'));
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('gloss-nodeview: keyboard navigation (Tab/Shift+Tab/Arrows/Escape) and Mod+Z/Mod+Y undo/redo in grid & raw', (t) => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    '\\mb-seh  mw-ana',
    '\\ge-en   CL1-child',
    '\\ps-en   n-n',
    "\\ft-en   'a child'",
    '```',
  ].join('\n');

  t.mock.timers.enable({ apis: ['Date'] });
  let h;
  try {
    h = mountTestEditor(src);
    const glossEl = h.pmEl().querySelector('.fwmd-gloss');
    assert.ok(glossEl);

    const txCell = () => glossEl.querySelector('.fwmd-flex-tx .fwmd-flex-cell-input');
    const mbCells = () => [...glossEl.querySelectorAll('.fwmd-flex-mb .fwmd-flex-cell-input')];
    const geCells = () => [...glossEl.querySelectorAll('.fwmd-flex-ge .fwmd-flex-cell-input')];
    const psCells = () => [...glossEl.querySelectorAll('.fwmd-flex-ps .fwmd-flex-cell-input')];
    const ftCell = () => glossEl.querySelector('.fwmd-flex-free-val');
    const toggleBtn = () => glossEl.querySelector('.fwmd-gloss-raw-toggle');

    const isCellSelected = (el) => {
      const sel = h.document.getSelection();
      return Boolean(sel && sel.rangeCount > 0 && el.contains(sel.anchorNode));
    };

    // Tab / Shift+Tab across cells
    txCell().focus();
    const initRange = h.document.createRange();
    initRange.selectNodeContents(txCell());
    initRange.collapse(false);
    const sel = h.document.getSelection();
    sel.removeAllRanges();
    sel.addRange(initRange);
    assert.equal(isCellSelected(txCell()), true);

    h.pressKey(txCell(), 'Tab');
    assert.equal(isCellSelected(mbCells()[0]), true);
    h.pressKey(mbCells()[0], 'Tab');
    assert.equal(isCellSelected(geCells()[0]), true);
    h.pressKey(geCells()[0], 'Tab');
    assert.equal(isCellSelected(psCells()[0]), true);
    h.pressKey(psCells()[0], 'Tab');
    assert.equal(isCellSelected(mbCells()[1]), true);

    h.pressKey(mbCells()[1], 'Tab', { shiftKey: true });
    assert.equal(isCellSelected(psCells()[0]), true);
    h.pressKey(psCells()[0], 'Tab', { shiftKey: true });
    assert.equal(isCellSelected(geCells()[0]), true);
    h.pressKey(geCells()[0], 'Tab', { shiftKey: true });
    assert.equal(isCellSelected(mbCells()[0]), true);
    h.pressKey(mbCells()[0], 'Tab', { shiftKey: true });
    assert.equal(isCellSelected(txCell()), true);

    // ArrowDown / ArrowUp across tiers (tx -> mb -> ge -> ps -> ft and back)
    h.pressKey(txCell(), 'ArrowDown');
    assert.equal(isCellSelected(mbCells()[0]), true);
    h.pressKey(mbCells()[0], 'ArrowDown');
    assert.equal(isCellSelected(geCells()[0]), true);
    h.pressKey(geCells()[0], 'ArrowDown');
    assert.equal(isCellSelected(psCells()[0]), true);
    h.pressKey(psCells()[0], 'ArrowDown');
    assert.equal(isCellSelected(ftCell()), true);

    h.pressKey(ftCell(), 'ArrowUp');
    assert.equal(isCellSelected(psCells()[1]), true);
    h.pressKey(psCells()[1], 'ArrowUp');
    assert.equal(isCellSelected(geCells()[1]), true);
    h.pressKey(geCells()[1], 'ArrowUp');
    assert.equal(isCellSelected(mbCells()[1]), true);
    h.pressKey(mbCells()[1], 'ArrowUp');
    assert.equal(isCellSelected(txCell()), true);

    // Escape exits cell focus cleanly to ProseMirror view
    h.pressKey(txCell(), 'Escape');
    assert.equal(h.document.activeElement, h.pmEl());

    // Mod+Z / Mod+Y inside GlossNodeView grid cell
    txCell().focus();
    txCell().textContent = 'nyumba';
    txCell().dispatchEvent(new h.window.Event('input', { bubbles: true }));
    assert.ok(h.editor.getText().includes('nyumba'));

    h.pressKey(txCell(), 'z', { ctrlKey: true });
    assert.equal(txCell().textContent, 'mwana');
    assert.ok(h.editor.getText().includes('mwana'));
    assert.equal(h.editor.getText().includes('nyumba'), false);

    h.pressKey(txCell(), 'y', { ctrlKey: true });
    assert.equal(txCell().textContent, 'nyumba');
    assert.ok(h.editor.getText().includes('nyumba'));

    // Mod+Z / Mod+Y inside GlossNodeView raw textarea
    t.mock.timers.tick(600);
    h.clickButton(toggleBtn());
    const rawTa = glossEl.querySelector('.fwmd-gloss-raw');
    assert.ok(rawTa);
    h.typeIn(
      rawTa,
      ['\\tx-seh  bukhu', '\\mb-seh  bukhu', '\\ge-en   book', '\\ps-en   n', "\\ft-en   'book'"].join(
        '\n',
      ),
    );
    assert.ok(h.editor.getText().includes('bukhu'));

    h.pressKey(rawTa, 'z', { ctrlKey: true });
    assert.ok(rawTa.value.includes('nyumba'));
    assert.ok(h.editor.getText().includes('nyumba'));
    assert.equal(h.editor.getText().includes('bukhu'), false);

    h.pressKey(rawTa, 'y', { ctrlKey: true });
    assert.ok(rawTa.value.includes('bukhu'));
    assert.ok(h.editor.getText().includes('bukhu'));

    h.assertValidMarkdown('gloss nav & undo/redo');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    t.mock.timers.reset();
    h?.destroy();
  }
});

test('gloss-nodeview: openPicker slot updates mb/ge/ps, handles null, and hides picker button when read-only', async () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    '\\mb-seh  mwana',
    '\\ge-en   child',
    '\\ps-en   noun',
    "\\ft-en   'child'",
    '```',
  ].join('\n');

  const pickerRequests = [];
  let nextResult = { text: 'உலகம்', gloss: 'world', pos: 'n' };

  const h = mountTestEditor(src, {
    openPicker: async (req) => {
      pickerRequests.push(req);
      return nextResult;
    },
  });
  try {
    const glossEl = h.pmEl().querySelector('.fwmd-gloss');
    const mbCell = () => glossEl.querySelector('.fwmd-flex-mb .fwmd-flex-cell-input');
    const geCell = () => glossEl.querySelector('.fwmd-flex-ge .fwmd-flex-cell-input');
    const psCell = () => glossEl.querySelector('.fwmd-flex-ps .fwmd-flex-cell-input');

    const mbPicker = () => glossEl.querySelector('.fwmd-flex-mb .fwmd-flex-picker-btn');
    const gePicker = () => glossEl.querySelector('.fwmd-flex-ge .fwmd-flex-picker-btn');
    const psPicker = () => glossEl.querySelector('.fwmd-flex-ps .fwmd-flex-picker-btn');

    assert.equal(mbPicker()?.textContent, '▾');
    assert.equal(gePicker()?.textContent, '▾');
    assert.equal(psPicker()?.textContent, '▾');

    // Click mb picker
    h.clickButton(mbPicker());
    await Promise.resolve();
    await Promise.resolve();

    assert.deepEqual(pickerRequests[0], {
      kind: 'morpheme',
      word: 'mwana',
      morpheme: 'mwana',
      lang: 'seh',
      exampleLang: 'seh',
    });
    assert.equal(mbCell().textContent, 'உலகம்');
    assert.equal(geCell().textContent, 'world');
    assert.equal(psCell().textContent, 'n');
    assert.ok(h.editor.getText().includes('உலகம்'));
    assert.ok(h.editor.getText().includes('world'));
    h.assertValidMarkdown('picker mb');

    // Click ge picker
    nextResult = { text: 'கல்', gloss: 'stone', pos: 'n' };
    h.clickButton(gePicker());
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(pickerRequests[1], {
      kind: 'gloss',
      word: 'mwana',
      morpheme: 'உலகம்',
      lang: 'en',
      exampleLang: 'seh',
    });
    assert.equal(mbCell().textContent, 'கல்');
    assert.equal(geCell().textContent, 'stone');

    // Click ps picker
    nextResult = { gloss: 'rock', pos: 'v' };
    h.clickButton(psPicker());
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(pickerRequests[2], {
      kind: 'gloss',
      word: 'mwana',
      morpheme: 'கல்',
      lang: 'en',
      exampleLang: 'seh',
    });
    assert.equal(geCell().textContent, 'rock');
    assert.equal(psCell().textContent, 'v');

    // Returning null makes zero changes
    nextResult = null;
    const beforeMd = h.editor.getText();
    const beforeChanges = h.changes.length;
    h.clickButton(gePicker());
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(pickerRequests.length, 4);
    assert.equal(h.editor.getText(), beforeMd);
    assert.equal(h.changes.length, beforeChanges);
    assert.equal(geCell().textContent, 'rock');

    // Read-only hides picker buttons
    h.editor.setEditable(false);
    assert.equal(glossEl.querySelectorAll('.fwmd-flex-picker-btn').length, 0);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('gloss-nodeview: picker click writes the picked sense into \\sn with one dispatch, and ignores a guid-only pick', async () => {
  const G = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    '\\mb-seh  mwana',
    '\\ge-en   child',
    "\\ft-en   'child'",
    '```',
  ].join('\n');
  let nextResult;
  const h = mountTestEditor(src, { openPicker: async () => nextResult });
  const flush = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  const snLine = () => h.editor.getText().split('\n').find((l) => l.startsWith('\\sn'));
  try {
    const glossEl = h.pmEl().querySelector('.fwmd-gloss');
    const btn = (kind) => glossEl.querySelector(`.fwmd-flex-${kind} .fwmd-flex-picker-btn`);

    // guid only: ignored, no \\sn, no change
    nextResult = { guid: G };
    const before = h.editor.getText();
    h.clickButton(btn('ge'));
    await flush();
    assert.equal(snLine(), undefined);
    assert.equal(h.editor.getText(), before);

    // gloss kind with gloss and guid: one dispatch, \\sn written
    nextResult = { gloss: 'baby', guid: G };
    const changesBefore = h.changes.length;
    h.clickButton(btn('ge'));
    await flush();
    assert.equal(h.changes.length - changesBefore, 1);
    assert.equal(snLine().split(/\s+/)[1], G);
    h.assertValidMarkdown('picker gloss sn');

    // morpheme kind with text and guid: single dispatch, \\sn replaced
    const G2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    nextResult = { text: 'mwanaa', guid: G2 };
    const changesMid = h.changes.length;
    h.clickButton(btn('mb'));
    await flush();
    assert.equal(h.changes.length - changesMid, 1);
    assert.equal(snLine().split(/\s+/)[1], G2);
    h.assertValidMarkdown('picker morpheme sn');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

// ============================================================================
// 4b. CustomBlockNodeView (custom-block-nodeview.ts) & FrontMatterNodeView
// ============================================================================

test('custom-block-nodeview: host.renderCustomBlock lifecycle, editability, stopEvent, and fallback', () => {
  const src = 'Intro paragraph.\n\n```motif-query\nSELECT *\n```\n';
  const renderCalls = [];
  const updateCalls = [];
  let destroyCalls = 0;
  let customClicks = 0;
  let capturedCtx = null;

  const h = mountTestEditor(src, {
    renderCustomBlock(ctx) {
      renderCalls.push({
        info: ctx.info,
        language: ctx.language,
        body: ctx.body,
        editable: ctx.editable,
      });
      capturedCtx = ctx;
      const box = document.createElement('div');
      box.className = 'test-custom-widget';
      const label = document.createElement('span');
      label.className = 'test-custom-body';
      label.textContent = ctx.body;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Run query';
      btn.addEventListener('click', () => {
        customClicks++;
      });
      box.appendChild(label);
      box.appendChild(btn);
      return {
        dom: box,
        update(body, editable) {
          updateCalls.push({ body, editable });
          label.textContent = body;
        },
        destroy() {
          destroyCalls++;
        },
      };
    },
  });

  try {
    assert.equal(renderCalls.length, 1);
    assert.deepEqual(renderCalls[0], {
      info: 'motif-query',
      language: 'motif-query',
      body: 'SELECT *',
      editable: true,
    });

    const customWrap = h.pmEl().querySelector('.fwmd-custom-block');
    assert.ok(customWrap);
    assert.equal(customWrap.getAttribute('data-language'), 'motif-query');
    assert.ok(customWrap.querySelector('.test-custom-widget'));
    assert.equal(h.pmEl().querySelector('.fwmd-code-block-wrap'), null);

    // ctx.updateBody updates doc & emits onChange
    const changesBefore = h.changes.length;
    capturedCtx.updateBody('SELECT 1');
    assert.ok(h.editor.getText().includes('SELECT 1'));
    assert.equal(h.changes.length, changesBefore + 1);
    assert.deepEqual(updateCalls.at(-1), { body: 'SELECT 1', editable: true });

    // stopEvent lets Mod+Z / Mod+Y through to ProseMirror
    const widgetBtn = customWrap.querySelector('button');
    h.pressKey(widgetBtn, 'z', { ctrlKey: true });
    assert.ok(h.editor.getText().includes('SELECT *'));
    assert.deepEqual(updateCalls.at(-1), { body: 'SELECT *', editable: true });

    h.pressKey(widgetBtn, 'y', { ctrlKey: true });
    assert.ok(h.editor.getText().includes('SELECT 1'));
    assert.deepEqual(updateCalls.at(-1), { body: 'SELECT 1', editable: true });

    // stopEvent stops normal clicks inside custom block (widget handles click; PM doesn't select node)
    h.setCursorAt('Intro', 2);
    h.clickButton(widgetBtn);
    assert.equal(customClicks, 1);
    assert.equal(customWrap.classList.contains('ProseMirror-selectednode'), false);

    // setEditable(false) invokes update(body, false) and blocks subsequent updateBody mutations
    h.editor.setEditable(false);
    assert.deepEqual(updateCalls.at(-1), { body: 'SELECT 1', editable: false });
    const changesRoBefore = h.changes.length;
    capturedCtx.updateBody('SELECT 2');
    assert.equal(h.changes.length, changesRoBefore);
    assert.ok(h.editor.getText().includes('SELECT 1'));
    assert.equal(h.editor.getText().includes('SELECT 2'), false);

    // editor.destroy() invokes custom renderer destroy()
    assert.equal(destroyCalls, 0);
    h.editor.destroy();
    assert.equal(destroyCalls, 1);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }

  // Fallback renderer when renderCustomBlock returns null
  const hNull = mountTestEditor('```motif-query\nSELECT *\n```', {
    renderCustomBlock: () => null,
  });
  try {
    assert.equal(hNull.pmEl().querySelector('.fwmd-custom-block'), null);
    const fallback = hNull.pmEl().querySelector('.fwmd-code-block-wrap');
    assert.ok(fallback);
    assert.equal(fallback.querySelector('.fwmd-code-badge')?.textContent, 'motif-query');
    assert.equal(fallback.querySelector('pre.fwmd-code-pre code')?.textContent, 'SELECT *');
    assert.deepEqual(hNull.uncaughtErrors, []);
  } finally {
    hNull.destroy();
  }

  // Fallback renderer when renderCustomBlock is omitted
  const hOmit = mountTestEditor('```motif-query\nSELECT *\n```');
  try {
    const fallback = hOmit.pmEl().querySelector('.fwmd-code-block-wrap');
    assert.ok(fallback);
    assert.equal(fallback.querySelector('pre.fwmd-code-pre code')?.textContent, 'SELECT *');
    assert.deepEqual(hOmit.uncaughtErrors, []);
  } finally {
    hOmit.destroy();
  }
});

test('front-matter-nodeview: toolbar none expand/collapse, YAML edit, Mod+Z undo, and read-only', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    'Body paragraph.',
  ].join('\n');

  const h = mountTestEditor(src, { toolbar: 'none' });
  try {
    assert.equal(h.container.querySelector('.fwmd-toolbar'), null);
    const fmCard = h.pmEl().querySelector('.fwmd-frontmatter');
    assert.ok(fmCard);
    const strip = fmCard.querySelector('.fwmd-fm-strip');
    const summary = fmCard.querySelector('.fwmd-fm-summary');
    const toggleBtn = fmCard.querySelector('.fwmd-fm-toggle');
    const editorWrap = fmCard.querySelector('.fwmd-fm-editor');
    const fmTa = fmCard.querySelector('.fwmd-fm-textarea');

    assert.equal(editorWrap.hidden, true);
    assert.equal(fmCard.classList.contains('is-expanded'), false);
    assert.ok(summary.textContent.includes('Vernacular: seh · Analysis: en'));
    assert.equal(toggleBtn.textContent, 'Edit metadata ▾');

    // Expand & collapse
    h.clickButton(strip);
    assert.equal(editorWrap.hidden, false);
    assert.equal(fmCard.classList.contains('is-expanded'), true);
    assert.equal(toggleBtn.textContent, 'Edit metadata ▴');

    h.clickButton(strip);
    assert.equal(editorWrap.hidden, true);
    assert.equal(fmCard.classList.contains('is-expanded'), false);
    assert.equal(toggleBtn.textContent, 'Edit metadata ▾');

    // Expand, edit YAML textarea, and undo via Mod+Z
    h.clickButton(strip);
    const origYaml = fmTa.value;
    const nextYaml = origYaml.replace('vernacular: seh', 'vernacular: ar');
    h.typeIn(fmTa, nextYaml);
    assert.ok(summary.textContent.includes('Vernacular: ar · Analysis: en'));
    assert.ok(h.editor.getText().includes('vernacular: ar'));

    h.pressKey(fmTa, 'z', { ctrlKey: true });
    assert.equal(fmTa.value, origYaml);
    assert.ok(summary.textContent.includes('Vernacular: seh · Analysis: en'));
    assert.ok(h.editor.getText().includes('vernacular: seh'));

    h.pressKey(fmTa, 'y', { ctrlKey: true });
    assert.equal(fmTa.value, nextYaml);
    assert.ok(h.editor.getText().includes('vernacular: ar'));

    // Read-only shows View metadata and sets textarea readOnly
    h.editor.setEditable(false);
    assert.equal(toggleBtn.textContent, 'View metadata ▴');
    assert.equal(fmTa.readOnly, true);

    h.clickButton(strip);
    assert.equal(editorWrap.hidden, true);
    assert.equal(toggleBtn.textContent, 'View metadata ▾');
    h.assertValidMarkdown('front-matter nodeview');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

// ============================================================================
// 5. Meta YAML drawer & Lifecycle / zero-leak cleanup
// ============================================================================

test('meta-drawer: edits vernacular/analysis live with WS resolution update & inserts FM when absent', () => {
  const srcWithFm = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    'Text [salama]{.v} here.',
  ].join('\n');

  const h = mountTestEditor(srcWithFm);
  try {
    h.clickToolbar('Document metadata');
    const drawer = h.container.querySelector('.fwmd-toolbar-meta-drawer');
    const summary = h.container.querySelector('.fwmd-meta-summary');
    const metaTa = h.container.querySelector('.fwmd-meta-textarea');
    assert.equal(drawer.hidden, false);
    assert.ok(summary.textContent.includes('Vernacular: seh · Analysis: en'));

    h.typeIn(metaTa, '---\nfwmd: 1\nvernacular: ar\nanalysis: en\n---');
    assert.ok(summary.textContent.includes('Vernacular: ar · Analysis: en'));

    const vSpan = h.pmEl().querySelector('.fwmd-ws-span');
    assert.equal(vSpan?.getAttribute('lang'), 'ar');
    assert.equal(vSpan?.getAttribute('dir'), 'rtl');

    h.setCursorAt('salama', 2);
    const activeWs = h.editor.getActiveWritingSystem();
    assert.equal(activeWs?.lang, 'ar');
    assert.equal(activeWs?.via, 'v');
    assert.equal(activeWs?.dir, 'rtl');
    h.assertValidMarkdown('meta drawer update');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }

  const hNoFm = mountTestEditor('Plain body without front matter.');
  try {
    hNoFm.clickToolbar('Document metadata');
    const metaTa = hNoFm.container.querySelector('.fwmd-meta-textarea');
    const summary = hNoFm.container.querySelector('.fwmd-meta-summary');
    hNoFm.typeIn(metaTa, '---\nfwmd: 1\nvernacular: ar\nanalysis: en\n---');
    assert.ok(summary.textContent.includes('Vernacular: ar · Analysis: en'));
    assert.ok(hNoFm.editor.getText().startsWith('---\nfwmd: 1\nvernacular: ar\nanalysis: en\n---'));
    hNoFm.assertValidMarkdown('meta drawer insert');
    assert.deepEqual(hNoFm.uncaughtErrors, []);
  } finally {
    hNoFm.destroy();
  }
});

test('lifecycle: repeated 3x mount + open menus/tooltips/popovers/Current/Source + destroy leaves zero floating DOM leaks', async (t) => {
  const floatingSelectors = [...FLOATING_SELECTORS, '.fwmd-menu-search-popover'];

  const src = 'Hello / and word with typo.';

  for (let round = 0; round < 3; round++) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let h;
    try {
      h = mountTestEditor(src, {
        getHover: async () => ({ contents: 'Hover **info**' }),
        getCodeActions: async () => [{ title: 'Fix typo', edits: [] }],
      });
      const from = src.indexOf('typo');
      h.editor.setDiagnostics([
        {
          id: 'd1',
          severity: 'warning',
          message: 'Typo warning',
          from,
          to: from + 4,
        },
      ]);

      h.clickToolbar('Block type');
      h.pressKey(h.pmEl(), '/', { altKey: true });
      h.clickToolbar('Formatting options');
      h.clickToolbar('Link');
      h.selectText('Hello');
      h.setCursorAt('/', 1);
      h.setCursorAt('typo', 1);
      h.pressKey(h.pmEl(), '.', { ctrlKey: true, code: 'Period' });
      await Promise.resolve();
      h.pmEl().dispatchEvent(
        new h.window.MouseEvent('mousemove', { bubbles: true, clientX: 45, clientY: 85 }),
      );
      t.mock.timers.tick(260);
      await Promise.resolve();
      h.clickMode('Current');
      h.clickMode('Source');

      h.editor.destroy();
      h.flushRaf();

      for (const sel of floatingSelectors) {
        const leftover = h.document.body.querySelectorAll(sel);
        assert.equal(
          leftover.length,
          0,
          `Round ${round + 1}: expected 0 leftover "${sel}" elements in document.body, found ${leftover.length}`,
        );
      }
      assert.deepEqual(h.uncaughtErrors, [], `Round ${round + 1}: unexpected uncaught errors`);
    } finally {
      t.mock.timers.reset();
      h?.destroy();
    }
  }
});

// ============================================================================
// 6. Round 3: ws-picker validation, current-source lock & multi-block, FloatingOverlay & MenuAction
// ============================================================================

test('ws-picker: invalid BCP 47 tags show error & keep doc unchanged, valid tag clears error & applies', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    '---',
    '',
    'Say hello world.',
  ].join('\n');

  const h = mountTestEditor(src);
  try {
    h.selectText('hello');
    h.clickToolbar('Language writing system');

    const dropdown = h.document.querySelector('.fwmd-dropdown');
    assert.ok(dropdown);
    assert.equal(dropdown.hidden, false);

    const input = dropdown.querySelector('.fwmd-ws-tag-input');
    const applyBtn = dropdown.querySelector('.fwmd-ws-tag-apply');
    const errorEl = dropdown.querySelector('.fwmd-ws-picker-error');
    assert.ok(input);
    assert.ok(applyBtn);
    assert.ok(errorEl);
    assert.equal(errorEl.hidden, true);

    const beforeText = h.editor.getText();
    const beforeChanges = h.changes.length;

    const invalidCases = [
      { tag: '123', via: 'click' },
      { tag: 'en--bad', via: 'enter' },
      { tag: 'foo bar', via: 'click' },
      { tag: '', via: 'enter' },
    ];

    for (const { tag, via } of invalidCases) {
      h.typeIn(input, tag);
      assert.equal(errorEl.hidden, true, `Typing "${tag}" should clear any prior error`);
      if (via === 'click') {
        h.clickButton(applyBtn);
      } else {
        h.pressKey(input, 'Enter');
      }
      assert.equal(errorEl.hidden, false, `Expected error visible for invalid tag "${tag}"`);
      assert.ok(errorEl.textContent.trim().length > 0, `Expected non-empty error for "${tag}"`);
      assert.equal(input.getAttribute('aria-invalid'), 'true');
      assert.equal(dropdown.hidden, false, `Dropdown should stay open on invalid tag "${tag}"`);
      assert.equal(h.editor.getText(), beforeText);
      assert.equal(h.changes.length, beforeChanges);
    }

    // Typing valid tag clears error immediately, then Apply creates [hello]{lang=ar-Arab}
    h.typeIn(input, 'ar-Arab');
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, '');
    assert.equal(input.getAttribute('aria-invalid'), null);
    h.clickButton(applyBtn);

    assert.equal(dropdown.hidden, true);
    assert.ok(h.editor.getText().includes('[hello]{lang=ar-Arab}'));
    h.assertValidMarkdown('ws-picker ar-Arab');

    // Also validate simple tag 'ta' via Enter after an invalid error
    h.selectText('world');
    h.clickToolbar('Language writing system');
    const input2 = dropdown.querySelector('.fwmd-ws-tag-input');
    const errorEl2 = dropdown.querySelector('.fwmd-ws-picker-error');
    h.typeIn(input2, '123');
    h.pressKey(input2, 'Enter');
    assert.equal(errorEl2.hidden, false);

    h.typeIn(input2, 'ta');
    assert.equal(errorEl2.hidden, true);
    h.pressKey(input2, 'Enter');
    assert.equal(dropdown.hidden, true);
    assert.ok(h.editor.getText().includes('[world]{lang=ta}'));
    h.assertValidMarkdown('ws-picker ta');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('current-source: invalid edit locks on paragraph 1 with error & text preserved, then recovers; multi-block conversion', () => {
  const hLock = mountTestEditor('First paragraph.\n\nSecond paragraph.');
  try {
    hLock.setCursorAt('First', 2);
    hLock.clickMode('Current');
    assert.equal(hLock.editor.getMode(), 'current');

    const curTa = () => hLock.container.querySelector('.fwmd-current-source-input');
    const curErr = () => hLock.container.querySelector('.fwmd-current-source-error');
    const getParagraph = (needle) =>
      [...hLock.pmEl().querySelectorAll('p')].find((p) => p.textContent.includes(needle));

    const assertLockedOnParagraph1 = (expectedText) => {
      assert.equal(hLock.editor.getMode(), 'current');
      assert.equal(curErr().hidden, false);
      assert.ok(curErr().textContent.trim().length > 0);
      assert.equal(curTa().value, expectedText);
      assert.equal(getParagraph('First paragraph').classList.contains('fwmd-current-source-hidden'), true);
      assert.equal(getParagraph('Second paragraph').classList.contains('fwmd-current-source-hidden'), false);
    };

    // 1. Empty invalid edit -> blur & mousedown on paragraph 2 stay locked on paragraph 1 with text preserved
    hLock.typeIn(curTa(), '');
    curTa().dispatchEvent(new hLock.window.FocusEvent('blur', { bubbles: false }));
    hLock.flushRaf();
    assertLockedOnParagraph1('');

    const mdEmpty = new hLock.window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    getParagraph('Second paragraph').dispatchEvent(mdEmpty);
    hLock.flushRaf();
    assert.equal(mdEmpty.defaultPrevented, true);
    assertLockedOnParagraph1('');
    assert.equal(hLock.editor.getText(), 'First paragraph.\n\nSecond paragraph.');
    assert.equal(curTa().value, '');

    // 2. Merge conflict invalid edit -> blur & mousedown on paragraph 2 stay locked with edited text preserved
    const conflictText = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> c';
    hLock.typeIn(curTa(), conflictText);
    curTa().dispatchEvent(new hLock.window.FocusEvent('blur', { bubbles: false }));
    hLock.flushRaf();
    assertLockedOnParagraph1(conflictText);

    const mdConflict = new hLock.window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    getParagraph('Second paragraph').dispatchEvent(mdConflict);
    hLock.flushRaf();
    assert.equal(mdConflict.defaultPrevented, true);
    assertLockedOnParagraph1(conflictText);

    // 3. Fix text and exit cleanly to Rich
    hLock.typeIn(curTa(), 'Fixed first paragraph.');
    hLock.clickMode('Rich');
    assert.equal(hLock.editor.getMode(), 'rich');
    assert.equal(hLock.editor.getText(), 'Fixed first paragraph.\n\nSecond paragraph.');
    hLock.assertValidMarkdown('current invalid lock recovery');
    assert.deepEqual(hLock.uncaughtErrors, []);
  } finally {
    hLock.destroy();
  }

  // Multi-block conversion: 1 paragraph -> heading + gloss_block + paragraph
  const hMulti = mountTestEditor('Single paragraph.');
  try {
    hMulti.clickMode('Current');
    const curTa = hMulti.container.querySelector('.fwmd-current-source-input');
    const multiMd = [
      '### New Heading',
      '',
      '```{.gloss}',
      '\\tx  a',
      '\\mb  a',
      '\\ge  b',
      '```',
      '',
      'After paragraph.',
    ].join('\n');
    hMulti.typeIn(curTa, multiMd);
    hMulti.clickMode('Rich');

    assert.equal(hMulti.editor.getMode(), 'rich');
    assert.equal(hMulti.pmEl().children.length, 3);
    assert.equal(hMulti.pmEl().querySelector('h3')?.textContent, 'New Heading');
    const glossEl = hMulti.pmEl().querySelector('.fwmd-gloss');
    assert.ok(glossEl);
    assert.equal(glossEl.querySelector('.fwmd-flex-tx .fwmd-flex-cell-input')?.textContent, 'a');
    assert.equal(glossEl.querySelector('.fwmd-flex-mb .fwmd-flex-cell-input')?.textContent, 'a');
    assert.equal(glossEl.querySelector('.fwmd-flex-ge .fwmd-flex-cell-input')?.textContent, 'b');
    assert.equal(hMulti.pmEl().querySelector('p')?.textContent, 'After paragraph.');

    const { md } = hMulti.assertValidMarkdown('current multi-block');
    assert.ok(md.includes('### New Heading'));
    assert.ok(md.includes('\\tx  a'));
    assert.ok(md.includes('\\mb  a'));
    assert.ok(md.includes('\\ge  b'));
    assert.ok(md.includes('After paragraph.'));
    assert.deepEqual(hMulti.uncaughtErrors, []);
  } finally {
    hMulti.destroy();
  }
});

test('floating-overlay & menu-actions: toolbar dropdowns match buildMenuActions, dismiss on Escape/outside/blur/scroll, zero leaks', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    'writing-systems:',
    '  ar:',
    '    name: Arabic',
    '---',
    '',
    '## Heading Two',
    '',
    'Plain paragraph.',
    '',
    '> Quoted line.',
    '',
    '| A | B |',
    '| --- | --- |',
    '| C1 | C2 |',
  ].join('\n');

  const h = mountTestEditor(src);
  try {
    const dropdown = h.document.querySelector('.fwmd-dropdown');
    assert.ok(dropdown);

    const getExpectedActions = (group, needle) => {
      const md = h.editor.getText();
      const parsed = parseFwmd(md);
      assert.equal(parsed.ok, true);
      let state = createFwmdEditorState(parsed.doc);
      const mdPos = md.indexOf(needle) + 1;
      const pmRange = parsed.sourceMap.mdRangeToPm(mdPos, mdPos);
      state = state.apply(
        state.tr.setSelection(Selection.near(state.doc.resolve(pmRange.from))),
      );
      return buildMenuActions({
        state,
        dispatch: () => {},
        mode: 'rich',
        setMode: () => {},
        toggleFormatRow: () => {},
        toggleMetaDrawer: () => {},
      }).filter((a) => a.menuGroup === group && a.enabled !== false);
    };

    const verifyDropdownMatches = (toolbarAriaLabel, group, needle) => {
      h.setCursorAt(needle, 1);
      h.clickToolbar(toolbarAriaLabel);
      assert.equal(dropdown.hidden, false, `${toolbarAriaLabel} dropdown should open`);

      const expected = getExpectedActions(group, needle);
      const items = [...dropdown.querySelectorAll('.fwmd-dropdown-item')];
      assert.equal(items.length, expected.length, `${toolbarAriaLabel} (${needle}) item count`);

      for (let i = 0; i < expected.length; i++) {
        const exp = expected[i];
        const el = items[i];
        const labelText = el.children[0]?.textContent;
        const shortcutText = el.querySelector('.fwmd-dropdown-meta')?.textContent;
        assert.equal(labelText, exp.title);
        assert.equal(shortcutText, exp.shortcut ? formatShortcut(exp.shortcut) : undefined);
        assert.equal(
          el.classList.contains('is-active'),
          Boolean(exp.active),
          `Active state mismatch for "${exp.title}" at "${needle}"`,
        );
      }

      // Close via Escape before next check
      h.pressKey(h.document.body, 'Escape');
      assert.equal(dropdown.hidden, true);
    };

    verifyDropdownMatches('Block type', 'block', 'Plain paragraph');
    verifyDropdownMatches('Block type', 'block', 'Heading Two');
    verifyDropdownMatches('Block type', 'block', 'Quoted line');
    verifyDropdownMatches('Table', 'table', 'Plain paragraph');
    verifyDropdownMatches('Table', 'table', 'C1');
    verifyDropdownMatches('Section', 'section', 'Plain paragraph');

    // FloatingOverlay dismissal triggers & clean re-open
    // 1. Escape
    h.clickToolbar('Block type');
    assert.equal(dropdown.hidden, false);
    h.pressKey(h.document.body, 'Escape');
    assert.equal(dropdown.hidden, true);

    // 2. Outside mousedown
    h.clickToolbar('Block type');
    assert.equal(dropdown.hidden, false);
    h.pmEl().dispatchEvent(new h.window.MouseEvent('mousedown', { bubbles: true }));
    h.flushRaf();
    assert.equal(dropdown.hidden, true);

    // 3. window blur
    h.clickToolbar('Table');
    assert.equal(dropdown.hidden, false);
    h.window.dispatchEvent(new h.window.FocusEvent('blur'));
    h.flushRaf();
    assert.equal(dropdown.hidden, true);

    // 4. scroll (capture on non-bubbling child)
    h.clickToolbar('Section');
    assert.equal(dropdown.hidden, false);
    h.pmEl().dispatchEvent(new h.window.Event('scroll', { bubbles: false }));
    h.flushRaf();
    assert.equal(dropdown.hidden, true);

    // Re-open while destroying -> zero floating DOM nodes & listeners detached
    h.clickToolbar('Section');
    assert.equal(dropdown.hidden, false);
    h.editor.destroy();
    h.flushRaf();

    h.assertNoLeftoverFloating('floating-overlay destroy');
    assert.equal(h.document.body.querySelectorAll('.fwmd-menu-search-popover').length, 0);

    // Post-destroy events must not throw
    h.pressKey(h.document.body, 'Escape');
    h.document.body.dispatchEvent(new h.window.MouseEvent('mousedown', { bubbles: true }));
    h.window.dispatchEvent(new h.window.FocusEvent('blur'));
    h.document.body.dispatchEvent(new h.window.Event('scroll', { bubbles: false }));
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('gloss-nodeview: Undo and external setText repair invalid glosses back to grid mode and live-update Source mode', () => {
  const validGloss = [
    '```{.gloss #g1}',
    '\\tx-seh  mwana',
    '\\mb-seh  mwana',
    '\\ge-en   child',
    '```',
  ].join('\n');
  const invalidGloss = ['```{.gloss #g1}', 'not a valid gloss', '```'].join('\n');

  // 1. External setText repairs an initially invalid gloss straight into grid mode
  const h1 = mountTestEditor(invalidGloss);
  try {
    const glossEl = () => h1.pmEl().querySelector('.fwmd-gloss');
    const toggleBtn = () => glossEl().querySelector('.fwmd-gloss-raw-toggle');

    assert.equal(glossEl().classList.contains('is-invalid'), true);
    assert.ok(glossEl().querySelector('.fwmd-gloss-invalid-note'));
    assert.equal(glossEl().querySelector('.fwmd-flex-wrap'), null);
    assert.equal(toggleBtn().hidden, true);

    h1.editor.setText(validGloss);

    assert.equal(glossEl().classList.contains('is-invalid'), false);
    assert.equal(glossEl().classList.contains('is-raw'), false);
    assert.equal(glossEl().querySelector('.fwmd-gloss-invalid-note'), null);
    assert.ok(glossEl().querySelector('.fwmd-flex-wrap'));
    assert.equal(toggleBtn().hidden, false);
    assert.equal(toggleBtn().textContent, 'Source');
    assert.deepEqual(h1.uncaughtErrors, []);
  } finally {
    h1.destroy();
  }

  // 2. Undo (Ctrl+Z) repairs an invalid gloss (made via applyEdits) straight back to grid mode,
  //    and Source/Grid toggle live-updates validity when in rawMode === true
  const h2 = mountTestEditor(validGloss);
  try {
    const glossEl = () => h2.pmEl().querySelector('.fwmd-gloss');
    const toggleBtn = () => glossEl().querySelector('.fwmd-gloss-raw-toggle');

    assert.ok(glossEl().querySelector('.fwmd-flex-wrap'));

    // Break the gloss externally via applyEdits (keeps history so Undo can revert, and !rawMode)
    const bodyStart = validGloss.indexOf('\\tx-seh');
    const bodyEnd = validGloss.lastIndexOf('\n```');
    h2.editor.applyEdits([{ from: bodyStart, to: bodyEnd, insert: 'broken tier line' }]);

    assert.equal(glossEl().classList.contains('is-invalid'), true);
    assert.ok(glossEl().querySelector('.fwmd-gloss-invalid-note'));
    assert.equal(toggleBtn().hidden, true);

    const rawTa = glossEl().querySelector('.fwmd-gloss-raw');
    assert.ok(rawTa);
    rawTa.focus();
    h2.pressKey(rawTa, 'z', { ctrlKey: true });

    // Must snap straight back to grid mode without needing blur or reload
    assert.equal(glossEl().classList.contains('is-invalid'), false);
    assert.equal(glossEl().classList.contains('is-raw'), false);
    assert.equal(glossEl().querySelector('.fwmd-gloss-invalid-note'), null);
    assert.ok(glossEl().querySelector('.fwmd-flex-wrap'));
    assert.equal(toggleBtn().hidden, false);
    assert.equal(toggleBtn().textContent, 'Source');

    // Toggle into Source (rawMode === true), break it, Undo back to valid while staying in Source, then click Grid
    h2.clickButton(toggleBtn());
    assert.equal(glossEl().classList.contains('is-raw'), true);
    assert.equal(toggleBtn().textContent, 'Grid');

    const rawTa2 = glossEl().querySelector('.fwmd-gloss-raw');
    h2.typeIn(rawTa2, 'invalid in source mode');
    assert.equal(glossEl().classList.contains('is-invalid'), true);
    assert.ok(glossEl().querySelector('.fwmd-gloss-invalid-note'));
    assert.equal(toggleBtn().hidden, true);

    h2.pressKey(rawTa2, 'z', { ctrlKey: true });
    assert.equal(glossEl().classList.contains('is-invalid'), false);
    assert.equal(glossEl().querySelector('.fwmd-gloss-invalid-note'), null);
    assert.equal(glossEl().classList.contains('is-raw'), true);
    assert.equal(toggleBtn().hidden, false);
    assert.equal(toggleBtn().textContent, 'Grid');

    h2.clickButton(toggleBtn());
    assert.equal(glossEl().classList.contains('is-raw'), false);
    assert.ok(glossEl().querySelector('.fwmd-flex-wrap'));
    assert.deepEqual(h2.uncaughtErrors, []);
  } finally {
    h2.destroy();
  }
});

test('highlighted-textarea: scroll sync, autoResize, ResizeObserver RAF cancel, readOnly, and placeholder', () => {
  const h = mountTestEditor('');
  const origRO = globalThis.ResizeObserver;
  const origRAF = globalThis.requestAnimationFrame;
  const origCAF = globalThis.cancelAnimationFrame;

  try {
    let roCallback = null;
    let disconnected = false;
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {
        disconnected = true;
      }
    };

    const rafQueue = new Map();
    let nextRafId = 1;
    const cancelled = [];
    globalThis.requestAnimationFrame = (fn) => {
      const id = nextRafId++;
      rafQueue.set(id, fn);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      cancelled.push(id);
      rafQueue.delete(id);
    };

    const handle = createHighlightedTextarea({
      doc: h.document,
      wrapperClassName: 'custom-wrap',
      className: 'custom-input',
      placeholder: 'Enter YAML',
      readOnly: false,
      autoResize: true,
      minRows: 3,
      highlight: highlightYaml,
    });
    h.document.body.appendChild(handle.wrapper);

    assert.equal(handle.wrapper.className, 'fwmd-code-overlay custom-wrap is-auto-resize');
    assert.equal(handle.textarea.placeholder, 'Enter YAML');
    assert.equal(handle.textarea.readOnly, false);

    Object.defineProperty(handle.textarea, 'scrollHeight', { configurable: true, value: 140 });
    handle.setValue('fwmd: 1\nvernacular: seh\n');
    assert.equal(handle.textarea.style.height, '140px');
    assert.equal(handle.pre.style.height, '140px');
    assert.ok(handle.code.innerHTML.endsWith('\n'));

    // Scroll sync copies scrollTop/scrollLeft from textarea to pre
    handle.textarea.scrollTop = 32;
    handle.textarea.scrollLeft = 14;
    handle.textarea.dispatchEvent(new h.window.Event('scroll'));
    assert.equal(handle.pre.scrollTop, 32);
    assert.equal(handle.pre.scrollLeft, 14);

    // Rapid ResizeObserver callbacks cancel prior RAF and run latest
    assert.ok(roCallback);
    roCallback([{ contentRect: { width: 300 } }]);
    roCallback([{ contentRect: { width: 420 } }]);
    assert.equal(cancelled.length, 1);
    const pendingFn = [...rafQueue.values()][0];
    rafQueue.clear();
    pendingFn();

    // Schedule another RAF and destroy while pending -> cancels RAF & disconnects observer
    roCallback([{ contentRect: { width: 500 } }]);
    handle.setReadOnly(true);
    assert.equal(handle.textarea.readOnly, true);
    handle.destroy();
    assert.equal(cancelled.length, 2);
    assert.equal(disconnected, true);
    assert.equal(handle.wrapper.isConnected, false);
  } finally {
    globalThis.ResizeObserver = origRO;
    globalThis.requestAnimationFrame = origRAF;
    globalThis.cancelAnimationFrame = origCAF;
    h.destroy();
  }
});

test('FloatingOverlay: scroll inside overlay and blur onto child link do not dismiss', () => {
  const h = mountTestEditor('Hello world');
  try {
    const overlayEl = h.document.createElement('div');
    const scrollableChild = h.document.createElement('div');
    const childLink = h.document.createElement('a');
    childLink.href = 'https://example.com';
    childLink.textContent = 'Child link';
    scrollableChild.appendChild(childLink);
    overlayEl.appendChild(scrollableChild);

    const blurAnchor = h.document.createElement('button');
    const outsideEl = h.document.createElement('div');
    h.document.body.appendChild(blurAnchor);
    h.document.body.appendChild(outsideEl);
    h.document.body.appendChild(overlayEl);

    const reasons = [];
    const overlay = createFloatingOverlay({
      doc: h.document,
      el: overlayEl,
      blurTargets: [blurAnchor],
      onClose: (reason) => reasons.push(reason),
    });

    overlay.open(blurAnchor);
    assert.equal(overlay.isOpen(), true);

    // Scroll inside overlay child -> stays open
    scrollableChild.dispatchEvent(new h.window.Event('scroll', { bubbles: false }));
    assert.equal(overlay.isOpen(), true);
    assert.deepEqual(reasons, []);

    // Blur onto child link inside overlay -> stays open
    blurAnchor.dispatchEvent(
      new h.window.FocusEvent('blur', { relatedTarget: childLink }),
    );
    assert.equal(overlay.isOpen(), true);
    assert.deepEqual(reasons, []);

    // Scroll outside overlay -> dismisses with 'scroll'
    outsideEl.dispatchEvent(new h.window.Event('scroll', { bubbles: false }));
    assert.equal(overlay.isOpen(), false);
    assert.deepEqual(reasons, ['scroll']);

    // Re-open and blur to outside element -> dismisses with 'blur'
    overlay.open(blurAnchor);
    assert.equal(overlay.isOpen(), true);
    blurAnchor.dispatchEvent(
      new h.window.FocusEvent('blur', { relatedTarget: outsideEl }),
    );
    assert.equal(overlay.isOpen(), false);
    assert.deepEqual(reasons, ['scroll', 'blur']);

    overlay.destroy();
  } finally {
    h.destroy();
  }
});
