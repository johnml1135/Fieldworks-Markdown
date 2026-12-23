import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { TextSelection } from 'prosemirror-state';
import {
  addColumnAfter,
  addRowAfter,
  buildMenuActions,
  createFwmdEditorState,
  deleteTable,
  filterMenuActions,
  filterSlashItems,
  formatShortcut,
  fwmdSchema,
  getActiveBlockType,
  getActiveLinkAttrs,
  getActiveWritingSystemFromState,
  getAvailableWritingSystems,
  getSlashItems,
  insertExampleGroup,
  insertHorizontalRule,
  insertLanguageSection,
  insertTable,
  isInTable,
  isMarkActive,
  isSlashMenuOpen,
  parseFwmd,
  removeLink,
  serializeFwmd,
  setHeading,
  setLink,
  setParagraph,
  slashMenuPlugin,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleCode,
  toggleCodeBlock,
  toggleItalic,
  toggleOrderedList,
  toggleStrike,
  wsDecorationsPluginKey,
} from '@fwmd/editor';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');
const styleDir = path.resolve(__dirname, '../style');

function applyCmd(state, cmd) {
  let next = state;
  const ok = cmd(state, (tr) => {
    next = state.apply(tr);
  });
  return { ok, state: next };
}

function collectTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(full, out);
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

test('security & boundary: zero window.prompt/alert/confirm and zero vscode/node:*/react imports', () => {
  const files = collectTsFiles(srcDir);
  assert.ok(files.length >= 15);
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    const rel = path.relative(srcDir, f);
    assert.equal(
      /\b(?:window\.)?(?:prompt|alert|confirm)\s*\(/.test(content),
      false,
      `Forbidden blocking dialog in ${rel}`,
    );
    assert.equal(
      /\bfrom\s+['"](?:vscode|node:[^'"]+|react)['"]/.test(content),
      false,
      `Forbidden import in ${rel}`,
    );
  }
});

test('block commands: headings, paragraph, blockquote, lists, code block, hr & serializeFwmd round-trip', () => {
  const parsed = parseFwmd('Hello world.');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
  assert.equal(getActiveBlockType(state), 'paragraph');

  // Heading 2 -> Paragraph
  state = applyCmd(state, setHeading(2)).state;
  assert.equal(getActiveBlockType(state), 'heading2');
  assert.equal(serializeFwmd(state.doc, parsed).markdown, '## Hello world.');

  state = applyCmd(state, setParagraph()).state;
  assert.equal(getActiveBlockType(state), 'paragraph');

  // Blockquote toggle on/off
  state = applyCmd(state, toggleBlockquote()).state;
  assert.equal(getActiveBlockType(state), 'blockquote');
  assert.equal(serializeFwmd(state.doc, parsed).markdown, '> Hello world.');
  state = applyCmd(state, toggleBlockquote()).state;
  assert.equal(getActiveBlockType(state), 'paragraph');

  // Bullet -> Ordered -> Unwrap
  state = applyCmd(state, toggleBulletList()).state;
  assert.equal(serializeFwmd(state.doc, parsed).markdown, '- Hello world.');
  state = applyCmd(state, toggleOrderedList()).state;
  assert.equal(serializeFwmd(state.doc, parsed).markdown, '1. Hello world.');
  state = applyCmd(state, toggleOrderedList()).state;
  assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Hello world.');

  // Code block toggle
  state = applyCmd(state, toggleCodeBlock()).state;
  assert.equal(getActiveBlockType(state), 'code_block');
  assert.equal(serializeFwmd(state.doc, parsed).markdown, '```\nHello world.\n```');
  state = applyCmd(state, toggleCodeBlock()).state;
  assert.equal(getActiveBlockType(state), 'paragraph');

  // Horizontal rule
  state = applyCmd(state, insertHorizontalRule()).state;
  const hrMd = serializeFwmd(state.doc, parsed).markdown;
  assert.ok(hrMd.includes('---'));
  const reHr = parseFwmd(hrMd);
  assert.equal(reHr.ok, true);
});

test('inline mark commands: bold, italic, strike, code, setLink, removeLink', () => {
  const parsed = parseFwmd('Click here today.');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  const from = 1 + 'Click '.length;
  const to = from + 'here'.length;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));

  state = applyCmd(state, toggleBold()).state;
  assert.equal(isMarkActive(state, fwmdSchema.marks.strong), true);

  state = applyCmd(state, toggleItalic()).state;
  assert.equal(isMarkActive(state, fwmdSchema.marks.em), true);

  state = applyCmd(state, toggleStrike()).state;
  assert.equal(isMarkActive(state, fwmdSchema.marks.strike), true);
  assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Click ***~~here~~*** today.');

  // Remove bold/italic/strike, apply code
  state = applyCmd(state, toggleBold()).state;
  state = applyCmd(state, toggleItalic()).state;
  state = applyCmd(state, toggleStrike()).state;
  state = applyCmd(state, toggleCode()).state;
  assert.equal(isMarkActive(state, fwmdSchema.marks.code), true);
  assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Click `here` today.');
  state = applyCmd(state, toggleCode()).state;

  // Link add, read, update, remove
  state = applyCmd(state, setLink('/lexicon/palit(2)')).state;
  assert.equal(isMarkActive(state, fwmdSchema.marks.link), true);
  assert.deepEqual(getActiveLinkAttrs(state), { href: '/lexicon/palit(2)' });
  assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Click [here](/lexicon/palit(2)) today.');

  // Collapse caret inside link and update href
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from + 2)));
  assert.deepEqual(getActiveLinkAttrs(state), { href: '/lexicon/palit(2)' });
  state = applyCmd(state, setLink('https://example.org')).state;
  assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Click [here](https://example.org) today.');

  // Remove link
  state = applyCmd(state, removeLink()).state;
  assert.equal(getActiveLinkAttrs(state), null);
  assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Click here today.');
});

test('table commands: insertTable(3,3), isInTable, addRowAfter, addColumnAfter, deleteTable & valid pipe table', () => {
  const parsed = parseFwmd('');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  assert.equal(isInTable(state), false);

  state = applyCmd(state, insertTable(3, 3)).state;
  assert.equal(isInTable(state), true);
  // Caret starts in first header cell
  assert.equal(state.selection.$from.node(state.selection.$from.depth - 1).type.name, 'table_header');

  // Type into first cell, add row & col
  state = state.apply(state.tr.insertText('Form'));
  state = applyCmd(state, addRowAfter).state;
  state = applyCmd(state, addColumnAfter).state;

  const tableMd = serializeFwmd(state.doc, parsed).markdown;
  assert.ok(tableMd.includes('| Form |'));
  assert.ok(tableMd.includes('| --- | --- | --- | --- |'));
  const reparsed = parseFwmd(tableMd);
  assert.equal(reparsed.ok, true);
  if (reparsed.ok) {
    const tbl = reparsed.doc.child(0);
    assert.equal(tbl.type.name, 'table');
    assert.equal(tbl.childCount, 4); // 3 + 1 added row
    assert.equal(tbl.child(0).childCount, 4); // 3 + 1 added col
  }

  state = applyCmd(state, deleteTable).state;
  assert.equal(isInTable(state), false);
});

test('FWMD sections: insertExampleGroup & insertLanguageSection serialize cleanly with R-L0-2 blank lines', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nIntro.';
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));

  // Insert language section (.v)
  state = applyCmd(state, insertLanguageSection({ via: 'v' })).state;
  state = state.apply(state.tr.insertText('Ndapalita.'));
  // Move back to Intro paragraph and insert example group
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
  state = applyCmd(state, insertExampleGroup()).state;

  const md = serializeFwmd(state.doc, parsed).markdown;
  assert.ok(md.includes('::: {.example}\n\n```{.gloss}\n\\tx-seh  word'));
  assert.ok(md.includes('\n\n:::\n\n::: {.v}\n\nNdapalita.\n\n:::'));

  const reparsed = parseFwmd(md);
  assert.equal(reparsed.ok, true);
});

test('getAvailableWritingSystems deduplicates case-insensitively and resolves defaults', () => {
  const meta = {
    fwmd: '1',
    vernacular: 'seh',
    analysis: 'en',
    'writing-systems': {
      SEH: { name: 'Sena', direction: 'ltr' },
      ar: { name: 'Arabic', direction: 'rtl' },
    },
  };
  const list = getAvailableWritingSystems(meta, {
    AR: { font: 'Amiri' },
    ta: { name: 'Tamil' },
  });

  assert.deepEqual(
    list.map((w) => w.tag),
    ['seh', 'en', 'ar', 'ta'],
  );
  assert.equal(list[0].via, 'v');
  assert.equal(list[0].name, 'Sena');
  assert.equal(list[1].via, 'a');
  assert.equal(list[2].direction, 'rtl');
  assert.equal(list[2].font, 'Amiri');
  assert.equal(list[3].name, 'Tamil');
  assert.equal(list[3].font, 'Noto Serif Tamil');
});

test('slash-items & slashMenuPlugin: filtering and trigger detection', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\nwriting-systems:\n  ar: {name: Arabic}\n---\n\n';
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  const items = getSlashItems(state);
  assert.ok(items.some((i) => i.id === 'gloss'));
  assert.ok(items.some((i) => i.id === 'example_group'));
  assert.ok(items.some((i) => i.id === 'table'));
  assert.ok(items.some((i) => i.id === 'section_v'));
  assert.ok(items.some((i) => i.id === 'section_lang_ar'));

  assert.deepEqual(
    filterSlashItems(items, 'gloss').map((i) => i.id),
    ['gloss'],
  );
  assert.ok(filterSlashItems(items, 'h2').some((i) => i.id === 'heading2'));
  assert.ok(filterSlashItems(items, 'arabic').some((i) => i.id === 'section_lang_ar'));

  // Slash trigger detection
  let slashState = createFwmdEditorState(parsed.doc);
  // Recreate with slashMenuPlugin enabled
  slashState = slashState.reconfigure({
    plugins: [...slashState.plugins, slashMenuPlugin({ isEditable: () => true })],
  });
  assert.equal(isSlashMenuOpen(slashState), false);
  const bodyPos = 2; // inside empty paragraph after front_matter (size 1)
  slashState = slashState.apply(slashState.tr.insertText('/glo', bodyPos, bodyPos));
  assert.equal(isSlashMenuOpen(slashState), true);
  slashState = slashState.apply(slashState.tr.insertText(' '));
  assert.equal(isSlashMenuOpen(slashState), false);
});

test('no \\XY or raw \\XY strings exist anywhere in packages/editor/src or style', () => {
  const files = [...collectTsFiles(srcDir), path.join(styleDir, 'fwmd-editor.css')];
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    const rel = path.relative(path.resolve(srcDir, '..'), f);
    assert.equal(content.includes('\\XY'), false, `Found forbidden \\XY in ${rel}`);
  }
});

test('buildMenuActions & filterMenuActions match table, gloss, source, bold, and Arabic', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    'writing-systems:',
    '  ar: {name: Arabic, direction: rtl}',
    '---',
    '',
    'Body paragraph.',
  ].join('\n');
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  let sourceRequests = 0;
  let formatToggles = 0;
  let metaToggles = 0;

  const actions = buildMenuActions({
    state,
    dispatch(tr) {
      state = state.apply(tr);
    },
    openSource() {
      sourceRequests++;
    },
    toggleFormatRow() {
      formatToggles++;
    },
    toggleMetaDrawer() {
      metaToggles++;
    },
  });

  assert.ok(filterMenuActions(actions, 'table').some((a) => a.id === 'ins-table'));
  assert.ok(filterMenuActions(actions, 'gloss').some((a) => a.id === 'ins-gloss'));
  assert.ok(filterMenuActions(actions, 'source').some((a) => a.id === 'view-source'));
  assert.ok(filterMenuActions(actions, 'bold').some((a) => a.id === 'fmt-bold'));
  assert.ok(filterMenuActions(actions, 'arabic').some((a) => a.id === 'ws-lang-ar'));
  assert.ok(filterMenuActions(actions, 'arabic').some((a) => a.id === 'ins-section-ar'));

  // Execute View: Source & toggleFormatRow & toggleMetaDrawer
  filterMenuActions(actions, 'source')[0].run();
  assert.equal(sourceRequests, 1);
  filterMenuActions(actions, 'formatting row')[0].run();
  assert.equal(formatToggles, 1);
  filterMenuActions(actions, 'metadata')[0].run();
  assert.equal(metaToggles, 1);
});

test('ws-decorations: non-empty selection spanning an entire .v or .a mark reports active WS', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    '---',
    '',
    'From [விலிருந்து]{.v} and [gloss]{.a} here.',
  ].join('\n');
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  const fullText = state.doc.textContent;
  const vWord = 'விலிருந்து';
  const vIdx = fullText.indexOf(vWord);
  // Paragraph starts at pos 2 (after front_matter size 1 + paragraph open 1)
  const pmVFrom = 2 + vIdx;
  const pmVTo = pmVFrom + vWord.length;

  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pmVFrom, pmVTo)));
  const activeV = getActiveWritingSystemFromState(state);
  assert.equal(activeV?.via, 'v');
  assert.equal(activeV?.lang, 'ta');

  const aWord = 'gloss';
  const aIdx = fullText.indexOf(aWord);
  const pmAFrom = 2 + aIdx;
  const pmATo = pmAFrom + aWord.length;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pmAFrom, pmATo)));
  const activeA = getActiveWritingSystemFromState(state);
  assert.equal(activeA?.via, 'a');
  assert.equal(activeA?.lang, 'en');

  // Mixed selection ("From விலிருந்து") must not highlight .v
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2, pmVTo)));
  assert.equal(getActiveWritingSystemFromState(state), null);
});

test('formatShortcut formats Mod safely without navigator in headless Node', () => {
  assert.equal(formatShortcut('Mod+B'), 'Ctrl+B');
  assert.equal(formatShortcut('Mod+Shift+G'), 'Ctrl+Shift+G');
});

test('fenced_div decorations emit semantic Option B classes and data-fwmd-label', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'writing-systems:',
    '  ta: {name: Tamil, direction: ltr}',
    '  ar: {name: Arabic, direction: rtl}',
    '---',
    '',
    '::: {lang=ta}',
    '',
    'Tamil section.',
    '',
    ':::',
    '',
    '::: {lang=ar dir=rtl}',
    '',
    'Arabic section.',
    '',
    ':::',
    '',
    '::: {field=title}',
    '',
    'Entry Title',
    '',
    ':::',
    '',
    '::: {field=description}',
    '',
    ':::',
    '',
    '::: {.example #ex-grp}',
    '',
    '```{.gloss}',
    '\\tx-ta  word',
    '```',
    '',
    ':::',
  ].join('\n');

  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const state = createFwmdEditorState(parsed.doc);
  const decos = wsDecorationsPluginKey.getState(state).decorations;

  const divAttrs = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'fenced_div') {
      const matched = decos
        .find(pos, pos + node.nodeSize)
        .filter((d) => d.from === pos && d.to === pos + node.nodeSize);
      assert.equal(matched.length, 1);
      divAttrs.push(matched[0].type.attrs);
    }
  });

  assert.equal(divAttrs.length, 5);

  // Tamil lang div
  assert.ok(divAttrs[0].class.includes('fwmd-div-lang'));
  assert.equal(divAttrs[0].class.includes('is-rtl'), false);
  assert.equal(divAttrs[0]['data-fwmd-label'], 'TAMIL · TA');

  // Arabic RTL div
  assert.ok(divAttrs[1].class.includes('fwmd-div-lang'));
  assert.ok(divAttrs[1].class.includes('is-rtl'));
  assert.equal(divAttrs[1]['data-fwmd-label'], 'ARABIC · AR · RTL');

  // field=title
  assert.ok(divAttrs[2].class.includes('fwmd-div-field'));
  assert.ok(divAttrs[2].class.includes('fwmd-div-field-title'));
  assert.equal(divAttrs[2].class.includes('fwmd-div-empty'), false);
  assert.equal(divAttrs[2]['data-fwmd-label'], 'title');

  // empty field=description
  assert.ok(divAttrs[3].class.includes('fwmd-div-field'));
  assert.ok(divAttrs[3].class.includes('fwmd-div-empty'));
  assert.equal(divAttrs[3]['data-fwmd-label'], 'description');
  assert.equal(divAttrs[3]['data-fwmd-placeholder'], 'Add a description…');

  // .example group has no label
  assert.ok(divAttrs[4].class.includes('fwmd-div-example'));
  assert.equal(divAttrs[4]['data-fwmd-label'], undefined);
});

// ---------------------------------------------------------------------------
// buildFwmdInputRules() & buildFwmdKeymap() pure-state tests
// ---------------------------------------------------------------------------

function typeTextWithInputRules(initialState, text) {
  let state = initialState;
  const irPlugin = state.plugins.find((p) => p.spec.isInputRules);
  assert.ok(irPlugin, 'expected inputRules plugin in createFwmdEditorState');
  const mockView = {
    get state() {
      return state;
    },
    dispatch(tr) {
      state = state.apply(tr);
    },
    composing: false,
  };
  for (const ch of text) {
    const { from, to } = state.selection;
    const handled = irPlugin.props.handleTextInput(mockView, from, to, ch);
    if (!handled) {
      state = state.apply(state.tr.insertText(ch, from, to));
    }
  }
  return state;
}

function pressFwmdKey(initialState, { key, keyCode, mod = false, shift = false, alt = false }) {
  let state = initialState;
  const keymapPlugin = state.plugins.find((p) => typeof p.props?.handleKeyDown === 'function');
  assert.ok(keymapPlugin, 'expected buildFwmdKeymap plugin in createFwmdEditorState');
  const mockView = {
    get state() {
      return state;
    },
    dispatch(tr) {
      state = state.apply(tr);
    },
  };
  const event = {
    key,
    keyCode,
    ctrlKey: mod,
    metaKey: false,
    shiftKey: shift,
    altKey: alt,
  };
  const handled = Boolean(keymapPlugin.props.handleKeyDown(mockView, event));
  return { handled, state };
}

test('buildFwmdInputRules: block rules (#, ##, ###, >, -, 1., ```js, ---) transform at paragraph start', () => {
  const emptyParsed = parseFwmd('');
  assert.equal(emptyParsed.ok, true);
  if (!emptyParsed.ok) return;

  // # -> H1, ## -> H2, ### -> H3
  for (const [prefix, level] of [
    ['# ', 1],
    ['## ', 2],
    ['### ', 3],
  ]) {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, `${prefix}Title`);
    assert.equal(getActiveBlockType(state), `heading${level}`);
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, `${'#'.repeat(level)} Title`);
  }

  // > -> blockquote
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, '> Quote');
    assert.equal(getActiveBlockType(state), 'blockquote');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, '> Quote');
  }

  // - -> bullet_list
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, '- Item');
    assert.equal(state.doc.child(0).type.name, 'bullet_list');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, '- Item');
  }

  // 1. -> ordered_list
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, '1. First');
    assert.equal(state.doc.child(0).type.name, 'ordered_list');
    assert.equal(state.doc.child(0).attrs.order, 1);
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, '1. First');
  }

  // ```js<space> -> code_block with info="js"
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, '```js const x = 1;');
    assert.equal(getActiveBlockType(state), 'code_block');
    assert.equal(state.doc.child(0).attrs.info, 'js');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, '```js\nconst x = 1;\n```');
  }

  // ---<space> -> horizontal_rule + following paragraph
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, '--- After');
    assert.equal(state.doc.child(0).type.name, 'horizontal_rule');
    assert.equal(state.doc.child(1).type.name, 'paragraph');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, '---\n\nAfter');
  }
});

test('buildFwmdInputRules: inline mark rules (**bold**, *italic*, `code`, ~~strike~~) and code guards', () => {
  const emptyParsed = parseFwmd('');
  assert.equal(emptyParsed.ok, true);
  if (!emptyParsed.ok) return;

  // **bold**
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, 'Say **bold** end');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, 'Say **bold** end');
    assert.equal(state.doc.textContent, 'Say bold end');
  }

  // *italic*
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, 'Say *italic* end');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, 'Say *italic* end');
    assert.equal(state.doc.textContent, 'Say italic end');
  }

  // `code`
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, 'Say `code` end');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, 'Say `code` end');
    assert.equal(state.doc.textContent, 'Say code end');
  }

  // ~~strike~~
  {
    let state = createFwmdEditorState(emptyParsed.doc);
    state = typeTextWithInputRules(state, 'Say ~~strike~~ end');
    assert.equal(serializeFwmd(state.doc, emptyParsed).markdown, 'Say ~~strike~~ end');
    assert.equal(state.doc.textContent, 'Say strike end');
  }

  // Guard 1: mark input rules MUST NOT fire inside code_block
  {
    const cbParsed = parseFwmd('```js\n\n```');
    assert.equal(cbParsed.ok, true);
    if (!cbParsed.ok) return;
    let state = createFwmdEditorState(cbParsed.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
    state = typeTextWithInputRules(state, '**bold** *italic* ~~strike~~ `code`');
    assert.equal(state.doc.child(0).type.name, 'code_block');
    assert.equal(state.doc.child(0).textContent, '**bold** *italic* ~~strike~~ `code`');
    let sawAnyMark = false;
    state.doc.descendants((node) => {
      if (node.isInline && node.marks.length > 0) sawAnyMark = true;
    });
    assert.equal(sawAnyMark, false);
  }

  // Guard 2: **bold**, *italic*, ~~strike~~ MUST NOT fire inside an inline code mark
  {
    const codeParsed = parseFwmd('`x`');
    assert.equal(codeParsed.ok, true);
    if (!codeParsed.ok) return;
    let state = createFwmdEditorState(codeParsed.doc);
    // Caret inside existing `x` code mark (pos 2 is after 'x', which carries code mark;
    // explicitly add stored code mark so typing extends the code span).
    state = state.apply(
      state.tr
        .setSelection(TextSelection.create(state.doc, 2))
        .addStoredMark(fwmdSchema.marks.code.create()),
    );
    state = typeTextWithInputRules(state, ' **bold** *italic* ~~strike~~');
    assert.equal(state.doc.textContent, 'x **bold** *italic* ~~strike~~');
    state.doc.descendants((node) => {
      if (node.isInline) {
        assert.deepEqual(
          node.marks.map((m) => m.type.name),
          ['code'],
          `Unexpected non-code mark on "${node.text}"`,
        );
      }
    });
  }
});

test('buildFwmdKeymap: inline marks, WS bindings, Escape guard, and undo/redo', () => {
  const src = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nhello world';
  const parsed = parseFwmd(src);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  let state = createFwmdEditorState(parsed.doc);
  // front_matter size 1 + paragraph open 1 = pos 2
  const helloFrom = 2;
  const helloTo = helloFrom + 'hello'.length;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, helloFrom, helloTo)));

  // Mod-b, Mod-i, Mod-Shift-x
  ({ state } = pressFwmdKey(state, { key: 'b', keyCode: 66, mod: true }));
  assert.equal(isMarkActive(state, fwmdSchema.marks.strong), true);

  ({ state } = pressFwmdKey(state, { key: 'i', keyCode: 73, mod: true }));
  assert.equal(isMarkActive(state, fwmdSchema.marks.em), true);

  ({ state } = pressFwmdKey(state, { key: 'X', keyCode: 88, mod: true, shift: true }));
  assert.equal(isMarkActive(state, fwmdSchema.marks.strike), true);
  assert.ok(serializeFwmd(state.doc, parsed).markdown.endsWith('***~~hello~~*** world'));

  // Mod-` toggles code on (excludes strong/em/strike) and off
  ({ state } = pressFwmdKey(state, { key: '`', keyCode: 192, mod: true }));
  assert.equal(isMarkActive(state, fwmdSchema.marks.code), true);
  assert.equal(isMarkActive(state, fwmdSchema.marks.strong), false);
  assert.ok(serializeFwmd(state.doc, parsed).markdown.endsWith('`hello` world'));

  ({ state } = pressFwmdKey(state, { key: '`', keyCode: 192, mod: true }));
  assert.equal(isMarkActive(state, fwmdSchema.marks.code), false);

  // Mod-Shift-v and Mod-Shift-a
  ({ state } = pressFwmdKey(state, { key: 'V', keyCode: 86, mod: true, shift: true }));
  assert.equal(getActiveWritingSystemFromState(state)?.via, 'v');
  assert.ok(serializeFwmd(state.doc, parsed).markdown.endsWith('[hello]{.v} world'));

  ({ state } = pressFwmdKey(state, { key: 'A', keyCode: 65, mod: true, shift: true }));
  assert.equal(getActiveWritingSystemFromState(state)?.via, 'a');
  assert.ok(serializeFwmd(state.doc, parsed).markdown.endsWith('[hello]{.a} world'));

  // Escape with non-empty selection MUST return false and NOT break selection or WS mark
  const escNonEmpty = pressFwmdKey(state, { key: 'Escape', keyCode: 27 });
  assert.equal(escNonEmpty.handled, false);
  state = escNonEmpty.state;
  assert.equal(state.selection.empty, false);
  assert.equal(getActiveWritingSystemFromState(state)?.via, 'a');

  // Escape with collapsed caret inside WS span exits WS span
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, helloFrom + 2)));
  assert.equal(getActiveWritingSystemFromState(state)?.via, 'a');
  const escCollapsed = pressFwmdKey(state, { key: 'Escape', keyCode: 27 });
  assert.equal(escCollapsed.handled, true);
  state = escCollapsed.state;
  assert.equal(getActiveWritingSystemFromState(state), null);

  // Mod-Shift-Space also exits WS span
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, helloFrom + 3)));
  assert.equal(getActiveWritingSystemFromState(state)?.via, 'a');
  const exitSpace = pressFwmdKey(state, { key: ' ', keyCode: 32, mod: true, shift: true });
  assert.equal(exitSpace.handled, true);
  state = exitSpace.state;
  assert.equal(getActiveWritingSystemFromState(state), null);

  // Mod-z (undo), Mod-y (redo), Mod-Shift-z (redo)
  const beforeUndoMd = serializeFwmd(state.doc, parsed).markdown;
  ({ state } = pressFwmdKey(state, { key: 'z', keyCode: 90, mod: true }));
  assert.notEqual(serializeFwmd(state.doc, parsed).markdown, beforeUndoMd);

  ({ state } = pressFwmdKey(state, { key: 'y', keyCode: 89, mod: true }));
  assert.equal(serializeFwmd(state.doc, parsed).markdown, beforeUndoMd);

  ({ state } = pressFwmdKey(state, { key: 'z', keyCode: 90, mod: true }));
  assert.notEqual(serializeFwmd(state.doc, parsed).markdown, beforeUndoMd);

  ({ state } = pressFwmdKey(state, { key: 'Z', keyCode: 90, mod: true, shift: true }));
  assert.equal(serializeFwmd(state.doc, parsed).markdown, beforeUndoMd);
});

test('buildFwmdKeymap: headings, Shift-Enter, lists (Enter/Tab/Shift-Tab), tables (Tab/Shift-Tab), Mod-Shift-g', () => {
  // Headings Mod-Alt-1..4 -> Mod-Alt-0
  {
    const parsed = parseFwmd('Alpha');
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    let state = createFwmdEditorState(parsed.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));

    for (const [digit, code] of [
      ['1', 49],
      ['2', 50],
      ['3', 51],
      ['4', 52],
    ]) {
      ({ state } = pressFwmdKey(state, { key: digit, keyCode: code, mod: true, alt: true }));
      assert.equal(getActiveBlockType(state), `heading${digit}`);
    }
    ({ state } = pressFwmdKey(state, { key: '0', keyCode: 48, mod: true, alt: true }));
    assert.equal(getActiveBlockType(state), 'paragraph');

    // Shift-Enter in paragraph inserts hard_break
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3))); // between l and p
    const hbRes = pressFwmdKey(state, { key: 'Enter', keyCode: 13, shift: true });
    assert.equal(hbRes.handled, true);
    state = hbRes.state;
    assert.equal(serializeFwmd(state.doc, parsed).markdown, 'Al\\\npha');
  }

  // Shift-Enter inside code_block triggers exitCode -> new paragraph below
  {
    const parsed = parseFwmd('```js\ncode\n```');
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    let state = createFwmdEditorState(parsed.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    const exitRes = pressFwmdKey(state, { key: 'Enter', keyCode: 13, shift: true });
    assert.equal(exitRes.handled, true);
    state = exitRes.state;
    assert.equal(state.doc.childCount, 2);
    assert.equal(state.doc.child(1).type.name, 'paragraph');
    assert.equal(getActiveBlockType(state), 'paragraph');
  }

  // Lists: Mod-Shift-8, Enter (splitListItem), Tab (sinkListItem), Shift-Tab (liftListItem), Mod-Shift-9
  {
    const parsed = parseFwmd('one');
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    let state = createFwmdEditorState(parsed.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)));

    ({ state } = pressFwmdKey(state, { key: '*', keyCode: 56, mod: true, shift: true }));
    assert.equal(state.doc.child(0).type.name, 'bullet_list');

    // Enter splits list item
    const enterRes = pressFwmdKey(state, { key: 'Enter', keyCode: 13 });
    assert.equal(enterRes.handled, true);
    state = enterRes.state;
    state = state.apply(state.tr.insertText('two'));
    assert.equal(state.doc.child(0).childCount, 2);

    // Tab sinks second item into nested list
    const tabRes = pressFwmdKey(state, { key: 'Tab', keyCode: 9 });
    assert.equal(tabRes.handled, true);
    state = tabRes.state;
    assert.equal(state.doc.child(0).childCount, 1);
    assert.equal(state.doc.child(0).child(0).childCount, 2); // paragraph + nested bullet_list

    // Shift-Tab lifts nested item back
    const shiftTabRes = pressFwmdKey(state, { key: 'Tab', keyCode: 9, shift: true });
    assert.equal(shiftTabRes.handled, true);
    state = shiftTabRes.state;
    assert.equal(state.doc.child(0).childCount, 2);

    // Mod-Shift-9 converts bullet_list -> ordered_list
    ({ state } = pressFwmdKey(state, { key: '(', keyCode: 57, mod: true, shift: true }));
    assert.equal(state.doc.child(0).type.name, 'ordered_list');
    assert.equal(serializeFwmd(state.doc, parsed).markdown, '1. one\n2. two');
  }

  // Table: Tab (goToNextCell(1)) and Shift-Tab (goToNextCell(-1))
  {
    const parsed = parseFwmd('');
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    let state = createFwmdEditorState(parsed.doc);
    state = applyCmd(state, insertTable(2, 2)).state;
    assert.equal(isInTable(state), true);

    const tab1 = pressFwmdKey(state, { key: 'Tab', keyCode: 9 });
    assert.equal(tab1.handled, true);
    state = tab1.state;
    state = state.apply(state.tr.insertText('Col2'));

    const tab2 = pressFwmdKey(state, { key: 'Tab', keyCode: 9 });
    assert.equal(tab2.handled, true);
    state = tab2.state;
    state = state.apply(state.tr.insertText('Row2Col1'));

    const shiftTab = pressFwmdKey(state, { key: 'Tab', keyCode: 9, shift: true });
    assert.equal(shiftTab.handled, true);
    state = shiftTab.state;
    // goToNextCell(-1) selects the previous cell's text ('Col2')
    assert.equal(state.doc.textBetween(state.selection.from, state.selection.to), 'Col2');
    state = state.apply(state.tr.insertText('!', state.selection.to));

    const md = serializeFwmd(state.doc, parsed).markdown;
    assert.ok(md.includes('|  | Col2! |'));
    assert.ok(md.includes('| Row2Col1 |  |'));
  }

  // Mod-Shift-g inserts gloss_block
  {
    const parsed = parseFwmd('---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n');
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    let state = createFwmdEditorState(parsed.doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    const glossRes = pressFwmdKey(state, { key: 'G', keyCode: 71, mod: true, shift: true });
    assert.equal(glossRes.handled, true);
    state = glossRes.state;
    assert.equal(state.doc.child(1).type.name, 'gloss_block');
  }
});
