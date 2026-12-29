import assert from 'node:assert/strict';
import test from 'node:test';
import { formatShortcut } from '@fwmd/editor';
import { mountTestEditor } from './_dom-harness.mjs';

const WS_DOC = [
  '---',
  'fwmd: 1',
  'vernacular: seh',
  'analysis: en',
  'writing-systems:',
  '  seh:',
  '    name: Sena',
  '    keyboard: Keyman Sena',
  '  en:',
  '    name: English',
  '    keyboard: US',
  '  ar:',
  '    name: Arabic',
  '    direction: rtl',
  '    keyboard: Arabic 101',
  '  fr:',
  '    name: French',
  '  qaa:',
  '    direction: ltr',
  '---',
  '',
  'Plain prose with [ndapalita]{.v} and [كتاب]{lang=ar} and [word]{lang=qaa}.',
  '',
  '::: {lang=ar dir=rtl}',
  'نص عربي',
  ':::',
  '',
].join('\n');

function isHidden(el) {
  if (!el) return true;
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.hidden) return true;
    cur = cur.parentElement;
  }
  return false;
}

test('controls: "fewer" default shows slim toolbar, plain labels, Insert menu, keeps Alt+/ & bubble, disables / menu', () => {
  let sourceClicks = 0;
  const h = mountTestEditor(WS_DOC, { onRequestNativeSource: () => sourceClicks++ });
  try {
    h.triggerResize(1120, 40);
    assert.equal(h.container.querySelector('.fwmd-editor')?.classList.contains('fwmd-controls-fewer'), true);
    assert.equal(h.container.querySelector('.fwmd-editor')?.classList.contains('fwmd-controls-more'), false);

    // Visible controls in slim Google Docs default
    for (const label of [
      'Search menus',
      'Undo',
      'Redo',
      'Block type',
      'Writing system',
      'Bold',
      'Italic',
      'Link',
      'Bullet list',
      'Numbered list',
      'Insert',
      'Document settings',
      'Edit Markdown',
    ]) {
      const btn = h.findToolbarButton(label);
      assert.ok(btn, `Expected toolbar button "${label}" in fewer mode`);
      assert.equal(isHidden(btn), false, `Expected toolbar button "${label}" visible in fewer mode`);
    }

    // Plain labels at the far end (right group order: Document settings, Edit Markdown)
    const rightLabels = [...h.container.querySelectorAll('.fwmd-toolbar-right button')].map((b) =>
      b.textContent?.trim(),
    );
    assert.deepEqual(rightLabels, ['Document settings', 'Edit Markdown']);

    h.clickToolbar('Edit Markdown');
    assert.equal(sourceClicks, 1);

    // Hidden controls in fewer mode (still present in DOM per ADR 0008)
    for (const label of [
      'Formatting options',
      'Vernacular writing system',
      'Analysis writing system',
      'Table',
      'Insert interlinear example',
      'Section',
    ]) {
      const btn = h.findToolbarButton(label);
      assert.ok(btn, `Expected "${label}" to remain in DOM per ADR 0008`);
      assert.equal(isHidden(btn), true, `Expected "${label}" hidden in fewer mode`);
    }

    // Insert dropdown contains table, gloss, footnote, example group, and sections
    h.setCursorAt('Plain prose', 0);
    h.clickToolbar('Insert ▾');
    const insertItems = [...h.document.querySelectorAll('.fwmd-dropdown-item')]
      .filter((el) => !isHidden(el))
      .map((el) => el.textContent?.trim() || '');
    assert.ok(insertItems.some((t) => t.startsWith('Insert 3×3 table')), `missing table in [${insertItems}]`);
    assert.ok(insertItems.some((t) => t.startsWith('Insert interlinear example')), `missing gloss in [${insertItems}]`);
    assert.ok(insertItems.some((t) => t.startsWith('Insert footnote')), `missing footnote in [${insertItems}]`);
    assert.ok(insertItems.some((t) => t.includes('Language section')), `missing section in [${insertItems}]`);
    h.clickDropdownItem('Insert 3×3 table');
    assert.ok(h.container.querySelector('table'));

    // Alt+/ search still works in fewer mode and finds Edit Markdown / Document settings by old & new keywords
    h.pressKey(h.pmEl(), '/', { altKey: true });
    const searchPop = h.document.querySelector('.fwmd-menu-search-popover');
    const searchInput = h.document.querySelector('.fwmd-menu-search-input');
    assert.equal(searchPop.hidden, false);
    h.typeIn(searchInput, 'source');
    assert.ok(
      [...searchPop.querySelectorAll('.fwmd-menu-search-title')].some((el) => el.textContent === 'Edit Markdown'),
    );
    h.typeIn(searchInput, 'meta');
    assert.ok(
      [...searchPop.querySelectorAll('.fwmd-menu-search-title')].some((el) => el.textContent === 'Document settings'),
    );
    h.pressKey(searchInput, 'Escape');
    assert.equal(searchPop.hidden, true);

    // Selection bubble works in fewer mode, hides V/A, keeps WS dropdown
    h.selectText('prose');
    const bubble = h.document.querySelector('.fwmd-bubble-menu');
    assert.equal(bubble.hidden, false);
    assert.equal(bubble.classList.contains('fwmd-controls-fewer'), true);
    assert.equal(isHidden(h.findBubbleButton('Writing system')), false);
    assert.equal(isHidden(h.findBubbleButton('V')), true);
    assert.equal(isHidden(h.findBubbleButton('A')), true);

    // Slash menu is off in fewer mode
    h.editor.setText(WS_DOC.replace('Plain prose', '/'));
    h.setCursorAt('/', 1);
    const slashMenu = h.document.querySelector('.fwmd-slash-menu');
    assert.equal(slashMenu.hidden, true);

    h.assertValidMarkdown('controls fewer');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('controls: live switching fewer <-> more updates toolbar, bubble, format row, and slash menu', () => {
  const h = mountTestEditor(WS_DOC, { controls: 'more' });
  try {
    h.triggerResize(1120, 40);
    assert.equal(h.container.querySelector('.fwmd-editor')?.classList.contains('fwmd-controls-more'), true);
    assert.equal(isHidden(h.findToolbarButton('Formatting options')), false);
    assert.equal(isHidden(h.findToolbarButton('Vernacular writing system')), false);
    assert.equal(isHidden(h.findToolbarButton('Analysis writing system')), false);
    assert.equal(isHidden(h.findToolbarButton('Table')), false);
    assert.equal(isHidden(h.findToolbarButton('Insert interlinear example')), false);
    assert.equal(isHidden(h.findToolbarButton('Section')), false);
    assert.equal(isHidden(h.findToolbarButton('Insert')), true);

    // Bubble shows V and A in more mode
    h.selectText('prose');
    assert.equal(isHidden(h.findBubbleButton('V')), false);
    assert.equal(isHidden(h.findBubbleButton('A')), false);
    assert.equal(isHidden(h.findBubbleButton('Writing system')), false);

    // Open Aa format row and verify Bold is inside format row
    h.clickToolbar('Formatting options');
    const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
    assert.equal(formatRow.hidden, false);
    assert.ok(formatRow.contains(h.findToolbarButton('Bold')));

    // Switch live to fewer -> closes format row, moves Bold to main row, hides V/A in toolbar and bubble
    h.editor.setControls('fewer');
    assert.equal(h.container.querySelector('.fwmd-editor')?.classList.contains('fwmd-controls-fewer'), true);
    assert.equal(formatRow.hidden, true);
    assert.equal(isHidden(h.findToolbarButton('Formatting options')), true);
    assert.equal(isHidden(h.findToolbarButton('Vernacular writing system')), true);
    assert.equal(isHidden(h.findToolbarButton('Insert')), false);
    assert.ok(h.container.querySelector('.fwmd-toolbar-main')?.contains(h.findToolbarButton('Bold')));
    assert.equal(isHidden(h.findBubbleButton('V')), true);
    assert.equal(isHidden(h.findBubbleButton('A')), true);

    // Switch live back to more -> reveals V/A/Aa/Table/Gloss/Section, Bold returns to format row
    h.editor.setControls('more');
    assert.equal(isHidden(h.findToolbarButton('Formatting options')), false);
    assert.equal(isHidden(h.findToolbarButton('Vernacular writing system')), false);
    assert.equal(isHidden(h.findToolbarButton('Insert')), true);
    assert.ok(formatRow.contains(h.findToolbarButton('Bold')));
    assert.equal(isHidden(h.findBubbleButton('V')), false);
    assert.equal(isHidden(h.findBubbleButton('A')), false);

    // Open slash menu in more mode, then switch to fewer -> slash menu closes immediately
    h.editor.setText('Start /');
    h.setCursorAt('/', 1);
    const slashMenu = h.document.querySelector('.fwmd-slash-menu');
    assert.equal(slashMenu.hidden, false);
    h.editor.setControls('fewer');
    assert.equal(slashMenu.hidden, true);

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('writing-system dropdown: active name + keyboard on toolbar & bubble, Vernacular/Analysis first with shortcuts, default as Plain', () => {
  const h = mountTestEditor(WS_DOC, {
    writingSystems: {
      fr: { keyboard: 'AZERTY' },
    },
  });
  try {
    const wsBtn = h.findToolbarButton('Writing system');
    const nameEl = () => wsBtn.querySelector('.fwmd-ws-btn-name');
    const kbdEl = () => wsBtn.querySelector('.fwmd-ws-kbd-badge');

    // 1. Untagged text shows default/analysis language name ("English") + keyboard ("US")
    h.setCursorAt('Plain prose', 2);
    assert.equal(nameEl()?.textContent, 'English');
    assert.equal(kbdEl()?.textContent, 'US');
    assert.equal(kbdEl()?.hidden, false);
    assert.equal(wsBtn.getAttribute('aria-pressed'), 'false');

    // 2. Inside vernacular span -> "Sena" + "Keyman Sena"
    h.setCursorAt('ndapalita', 3);
    assert.equal(nameEl()?.textContent, 'Sena');
    assert.equal(kbdEl()?.textContent, 'Keyman Sena');
    assert.equal(kbdEl()?.hidden, false);
    assert.equal(wsBtn.getAttribute('aria-pressed'), 'true');

    // 3. Inside Arabic span -> "Arabic" + "Arabic 101"
    h.setCursorAt('كتاب', 1);
    assert.equal(nameEl()?.textContent, 'Arabic');
    assert.equal(kbdEl()?.textContent, 'Arabic 101');
    assert.equal(kbdEl()?.hidden, false);

    // 4. Unnamed tag falls back to tag ("qaa") and hides keyboard badge
    h.setCursorAt('word', 1);
    assert.equal(nameEl()?.textContent, 'qaa');
    assert.equal(kbdEl()?.hidden, true);

    // 5. Dropdown lists Vernacular first (Ctrl+Alt+V), Analysis second (Ctrl+Alt+A), then others, with keyboard badges
    h.setCursorAt('Plain prose', 2);
    h.clickButton(wsBtn);
    const items = [...h.document.querySelectorAll('.fwmd-dropdown-item')].filter((el) => !isHidden(el));
    const names = items.map((el) => el.querySelector('.fwmd-ws-item-name')?.textContent);
    const kbds = items.map((el) => el.querySelector('.fwmd-ws-kbd-badge')?.textContent ?? null);
    const metas = items.map((el) => el.querySelector('.fwmd-dropdown-meta')?.textContent ?? '');
    assert.deepEqual(names, ['Sena', 'English', 'Arabic', 'French', 'qaa']);
    assert.deepEqual(kbds, ['Keyman Sena', 'US', 'Arabic 101', 'AZERTY', null]);
    assert.ok(metas[0].includes(formatShortcut('Mod+Alt+V')), `expected V shortcut in "${metas[0]}"`);
    assert.ok(metas[1].includes(formatShortcut('Mod+Alt+A')), `expected A shortcut in "${metas[1]}"`);
    assert.ok(metas[1].includes('Plain'), `expected Plain marker in "${metas[1]}"`);
    // No separate "Plain (exit span)" row when default language is declared
    assert.equal(h.document.querySelector('.fwmd-ws-plain-btn'), null);
    h.pressKey(h.document.body, 'Escape');

    // 6. Selecting text and choosing an entry tags selection; choosing default removes override span
    h.selectText('prose');
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^French/);
    assert.ok(h.editor.getText().includes('Plain [prose]{lang=fr} with'));
    assert.equal(nameEl()?.textContent, 'French');
    assert.equal(kbdEl()?.textContent, 'AZERTY');

    h.selectText('prose');
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^English/);
    assert.ok(h.editor.getText().includes('Plain prose with'));
    assert.equal(nameEl()?.textContent, 'English');

    // 7. Empty selection inside span choosing default exits span (removes stored mark)
    h.setCursorAt('ndapalita', 3);
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'seh');
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^English/);
    assert.equal(h.editor.getActiveWritingSystem(), null);
    assert.equal(nameEl()?.textContent, 'English');

    // 8. Empty selection inside non-default fenced div choosing default sets stored mark to default
    h.setCursorAt('نص عربي', 2);
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'ar');
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^English/);
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'en');
    assert.equal(nameEl()?.textContent, 'English');

    // 9. Empty selection in plain prose choosing Arabic sets stored mark to ar
    h.setCursorAt('Plain prose', 5);
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^Arabic/);
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'ar');
    assert.equal(nameEl()?.textContent, 'Arabic');

    // 10. Bubble WS dropdown shows same name + keyboard and tags/untags selection
    h.selectText('Plain');
    const bubbleWs = h.findBubbleButton('Writing system');
    assert.ok(bubbleWs);
    assert.equal(bubbleWs.querySelector('.fwmd-ws-btn-name')?.textContent, 'English');
    assert.equal(bubbleWs.querySelector('.fwmd-ws-kbd-badge')?.textContent, 'US');
    h.clickButton(bubbleWs);
    h.clickDropdownItem(/^Arabic/);
    assert.ok(h.editor.getText().includes('[Plain]{lang=ar} prose'));
    assert.equal(bubbleWs.querySelector('.fwmd-ws-btn-name')?.textContent, 'Arabic');
    assert.equal(bubbleWs.querySelector('.fwmd-ws-kbd-badge')?.textContent, 'Arabic 101');
    h.clickButton(bubbleWs);
    h.clickDropdownItem(/^English/);
    assert.ok(h.editor.getText().includes('Plain prose'));
    assert.equal(bubbleWs.querySelector('.fwmd-ws-btn-name')?.textContent, 'English');

    h.assertValidMarkdown('ws dropdown');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('PR #221 P2 #1: selectDefaultLanguage respects allowsMarkType in code_block and clears inline-mark language', () => {
  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: seh',
    'analysis: en',
    'writing-systems:',
    '  seh:',
    '    name: Sena',
    '  en:',
    '    name: English',
    '  ar:',
    '    name: Arabic',
    '    direction: rtl',
    '  fr:',
    '    name: French',
    '---',
    '',
    'Say **bonjour**{lang=fr} now.',
    '',
    '::: {lang=ar dir=rtl}',
    '```',
    'code in ar div',
    '```',
    ':::',
    '',
  ].join('\n');

  const h = mountTestEditor(doc);
  try {
    const wsBtn = h.findToolbarButton('Writing system');

    // Code block inside ::: {lang=ar}: picking English must NOT set a stored ws mark or light aria-pressed
    h.setCursorAt('code in ar div', 2);
    const beforeWs = h.editor.getActiveWritingSystem();
    const beforePressed = wsBtn.getAttribute('aria-pressed');
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^English/);
    assert.deepEqual(h.editor.getActiveWritingSystem(), beforeWs);
    assert.equal(wsBtn.getAttribute('aria-pressed'), beforePressed);

    // Selecting **bonjour**{lang=fr} and picking English clears lang=fr via clearLanguageWithin
    h.selectText('bonjour');
    h.clickButton(wsBtn);
    h.clickDropdownItem(/^English/);
    assert.ok(h.editor.getText().includes('Say **bonjour** now.'));
    assert.ok(!h.editor.getText().includes('lang=fr'));

    h.assertValidMarkdown('P2 #1 ws default guards');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('PR #221 P2 #2: narrow viewport (<= 680px) in fewer mode exposes toggle for Undo/Redo/Block/format tools', () => {
  const h = mountTestEditor(WS_DOC);
  try {
    const moreToolsBtn = h.findToolbarButton('More formatting tools');
    const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
    const narrowRow = h.container.querySelector('.fwmd-toolbar-narrow-tools');

    // Wide desktop: toggle hidden, format buttons sit in main row
    h.triggerResize(1120, 40);
    assert.equal(isHidden(moreToolsBtn), true);
    assert.ok(h.container.querySelector('.fwmd-toolbar-main')?.contains(h.findToolbarButton('Bold')));

    // Narrow 640px in fewer mode: toggle visible, clicking it opens narrow tools row with all controls
    h.triggerResize(640, 40);
    assert.equal(isHidden(moreToolsBtn), false);
    assert.equal(moreToolsBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(formatRow.hidden, true);
    for (const label of ['Undo', 'Redo', 'Block type', 'Bold', 'Italic', 'Link', 'Bullet list', 'Numbered list']) {
      assert.ok(narrowRow.contains(h.findToolbarButton(label)), `expected "${label}" in narrowToolsRow at 640px`);
    }

    h.clickButton(moreToolsBtn);
    assert.equal(moreToolsBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(formatRow.hidden, false);
    assert.equal(narrowRow.hidden, false);
    assert.equal(h.container.querySelector('.fwmd-toolbar-format-inline').hidden, true);

    // Widening back restores desktop placement and hides the narrow toggle
    h.triggerResize(1120, 40);
    assert.equal(isHidden(moreToolsBtn), true);
    assert.equal(formatRow.hidden, true);
    assert.ok(h.container.querySelector('.fwmd-toolbar-main')?.contains(h.findToolbarButton('Bold')));

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('PR #221 P2 #3: Toggle formatting row is hidden from Alt+/ and does not leak formatRowOpen in fewer mode', () => {
  const h = mountTestEditor(WS_DOC);
  try {
    h.pressKey(h.pmEl(), '/', { altKey: true });
    const searchPop = h.document.querySelector('.fwmd-menu-search-popover');
    const searchInput = h.document.querySelector('.fwmd-menu-search-input');
    h.typeIn(searchInput, 'Toggle formatting row');
    assert.equal(searchPop.querySelectorAll('.fwmd-menu-search-item').length, 0);
    h.pressKey(searchInput, 'Escape');

    // Calling setFormatRowOpen(true) directly in fewer mode must not leak into more mode
    h.editor.setFormatRowOpen(true);
    const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
    const aaBtn = h.findToolbarButton('Formatting options');
    assert.equal(formatRow.hidden, true);
    assert.equal(aaBtn.getAttribute('aria-expanded'), 'false');

    h.editor.setControls('more');
    assert.equal(formatRow.hidden, true);
    assert.equal(aaBtn.getAttribute('aria-expanded'), 'false');

    // In more mode, Toggle formatting row IS offered and works
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(searchInput, 'Toggle formatting row');
    assert.equal(searchPop.querySelectorAll('.fwmd-menu-search-item').length, 1);
    h.pressKey(searchInput, 'Enter');
    assert.equal(formatRow.hidden, false);
    assert.equal(aaBtn.getAttribute('aria-expanded'), 'true');

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});
