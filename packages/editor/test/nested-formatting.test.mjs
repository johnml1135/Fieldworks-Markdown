import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';

import { TextSelection } from 'prosemirror-state';
import {
  createFwmdEditorState,
  parseFwmd,
  serializeFwmd,
  toggleBold,
  toggleItalic,
  toggleWritingSystem,
} from '../dist/index.js';
import { makePasteEvent, mountTestEditor } from './_dom-harness.mjs';
import { sameNode } from './_same-node.mjs';

function applyCmd(state, cmd) {
  let next = state;
  const ok = cmd(state, (tr) => {
    next = state.apply(tr);
  });
  return { ok, state: next };
}

function collectTextMarkRuns(doc) {
  const runs = [];
  doc.descendants((node) => {
    if (node.isText && node.text) {
      runs.push({
        text: node.text,
        marks: node.marks.map((m) => ({ type: m.type.name, attrs: m.attrs })),
      });
    }
  });
  return runs;
}

function assertWellFormedUtf16(str, label) {
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff, `Unpaired high surrogate at ${i} (${label})`);
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      assert.fail(`Unpaired low surrogate at ${i} (${label})`);
    }
  }
}

// ---------------------------------------------------------------------------
// Pure state / serialization tests (no JSDOM overhead)
// ---------------------------------------------------------------------------

test('1b. Partial-overlap toggles: .v(1-3), bold(2-4), italic(3), unbold(2-3), clear(3) round-trip cleanly', () => {
  const parsed = parseFwmd('one two three four');
  assert.equal(parsed.ok, true);
  let state = createFwmdEditorState(parsed.doc);
  let prev = parsed;

  const checkRoundTrip = (stepLabel) => {
    const ser = serializeFwmd(state.doc, prev);
    prev = ser;
    const reparsed = parseFwmd(ser.markdown);
    assert.equal(reparsed.ok, true, `${stepLabel}: invalid markdown ${ser.markdown}`);
    assert.equal(
      reparsed.doc.textContent,
      'one two three four',
      `${stepLabel}: text corrupted in ${JSON.stringify(ser.markdown)}`,
    );
    return ser.markdown;
  };

  // .v on words 1-3 ("one two three")
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 14)));
  state = applyCmd(state, toggleWritingSystem({ via: 'v' })).state;
  assert.equal(checkRoundTrip('step 1 (.v on 1-3)'), '[one two three]{.v} four');

  // bold on words 2-4 ("two three four")
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5, 19)));
  state = applyCmd(state, toggleBold()).state;
  checkRoundTrip('step 2 (bold on 2-4)');

  // italic on word 3 ("three")
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 9, 14)));
  state = applyCmd(state, toggleItalic()).state;
  checkRoundTrip('step 3 (italic on 3)');

  // unbold words 2-3 ("two three")
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5, 14)));
  state = applyCmd(state, toggleBold()).state;
  checkRoundTrip('step 4 (unbold 2-3)');

  // strip remaining marks on word 3 ("three")
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 9, 14)));
  state = applyCmd(state, toggleItalic()).state;
  state = applyCmd(state, toggleWritingSystem({ via: 'v' })).state;
  checkRoundTrip('step 5 (clear marks on 3)');
});

// ---------------------------------------------------------------------------
// Real DOM + ProseMirror Editor tests (single shared JSDOM mount for speed)
// ---------------------------------------------------------------------------

describe('DOM editor nested formatting, links, bubble menu & Unicode', () => {
  let h;

  before(() => {
    h = mountTestEditor('Initial text.');
  });

  after(() => {
    h.destroy();
  });

  function reset(text) {
    h.editor.setEditable(true);
    h.editor.setMode('rich');
    h.editor.setText(text);
  }

  test('1a. Nested marks: bold inside .v, .v inside bold, and bold+italic+strike+.v stacked', () => {
    // **bold** inside [vernacular]{.v}
    reset('See hello bold world.');
    h.clickToolbar('Aa');
    h.selectText('hello bold world');
    h.clickToolbar('Vernacular writing system');
    h.selectText('bold');
    h.clickToolbar('Bold');
    const md1 = h.editor.getText();
    assert.equal(md1, 'See [hello **bold** world]{.v}.');
    const re1 = parseFwmd(md1);
    assert.equal(re1.ok, true);
    assert.equal(re1.doc.textContent, 'See hello bold world.');
    assert.deepEqual(
      collectTextMarkRuns(re1.doc).map((r) => [r.text, r.marks.map((m) => m.type)]),
      [
        ['See ', []],
        ['hello ', ['ws']],
        ['bold', ['ws', 'strong']],
        [' world', ['ws']],
        ['.', []],
      ],
    );

    // [vernacular]{.v} inside **bold**
    reset('See hello vern world.');
    h.clickToolbar('Aa');
    h.selectText('hello vern world');
    h.clickToolbar('Bold');
    h.selectText('vern');
    h.clickToolbar('Vernacular writing system');
    const md2 = h.editor.getText();
    const re2 = parseFwmd(md2);
    assert.equal(re2.ok, true);
    assert.equal(re2.doc.textContent, 'See hello vern world.');
    assert.deepEqual(
      collectTextMarkRuns(re2.doc).map((r) => [r.text, r.marks.map((m) => m.type)]),
      [
        ['See ', []],
        ['hello ', ['strong']],
        ['vern', ['ws', 'strong']],
        [' world', ['strong']],
        ['.', []],
      ],
    );

    // bold + italic + strike + .v stacked on the same range
    reset('alpha beta gamma');
    h.clickToolbar('Aa');
    h.selectText('beta');
    h.clickToolbar('Bold');
    h.clickToolbar('Italic');
    h.clickToolbar('Strikethrough');
    h.clickToolbar('Vernacular writing system');
    const md3 = h.editor.getText();
    assert.equal(md3, 'alpha [***~~beta~~***]{.v} gamma');
    const re3 = parseFwmd(md3);
    assert.equal(re3.ok, true);
    assert.equal(re3.doc.textContent, 'alpha beta gamma');
    const betaRun = collectTextMarkRuns(re3.doc).find((r) => r.text === 'beta');
    assert.deepEqual(
      betaRun?.marks.map((m) => m.type),
      ['ws', 'em', 'strong', 'strike'],
    );
  });

  test('1c. Switching writing systems on same span (.v -> .a -> lang=ar -> .v -> off) & exitWritingSystem', () => {
    reset('---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nSee target word.');
    h.selectText('target');
    h.clickToolbar('Vernacular writing system');
    assert.ok(h.editor.getText().includes('[target]{.v}'));
    assert.equal(h.editor.getActiveWritingSystem()?.via, 'v');
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'seh');

    // Switch directly to .a
    h.clickToolbar('Analysis writing system');
    assert.ok(h.editor.getText().includes('[target]{.a}'));
    assert.equal(h.editor.getActiveWritingSystem()?.via, 'a');
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'en');

    // Switch to lang=ar via Lang dropdown custom input
    h.clickToolbar('Language writing system');
    const tagInput = h.document.querySelector('.fwmd-ws-tag-input');
    assert.ok(tagInput);
    h.typeIn(tagInput, 'ar');
    h.pressKey(tagInput, 'Enter');
    assert.ok(h.editor.getText().includes('[target]{lang=ar}'));
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'ar');
    assert.equal(h.editor.getActiveWritingSystem()?.via, null);

    // Switch back to .v and verify single ws mark (no duplicate/conflicting ws marks)
    h.clickToolbar('Vernacular writing system');
    const afterBackToV = h.editor.getText();
    assert.ok(afterBackToV.includes('[target]{.v}'));
    const reV = parseFwmd(afterBackToV);
    assert.equal(reV.ok, true);
    const targetRuns = collectTextMarkRuns(reV.doc).filter((r) => r.text === 'target');
    assert.equal(targetRuns.length, 1);
    assert.equal(targetRuns[0].marks.filter((m) => m.type === 'ws').length, 1);

    // Place caret inside [target]{.v} and click Plain (exitWritingSystem) to clear storedMarks
    h.setCursorAt('target', 3);
    assert.equal(h.editor.getActiveWritingSystem()?.via, 'v');
    h.clickToolbar('Aa');
    h.clickToolbar('Exit writing-system span');
    assert.equal(h.editor.getActiveWritingSystem(), null);

    // Toggle .v off on selected range
    h.selectText('target');
    h.clickToolbar('Vernacular writing system');
    assert.ok(h.editor.getText().includes('See target word.'));
  });

  test('1d. Inline code interacting with bold, italic, strike, .v, .a without corrupting backticks', () => {
    reset('Use ``a`b`` or token here.');
    h.clickToolbar('Aa');

    // Backtick-containing code span wrapped in .v and .a
    h.selectText('a`b');
    h.clickToolbar('Vernacular writing system');
    assert.equal(h.editor.getText(), 'Use [``a`b``]{.v} or token here.');
    h.clickToolbar('Analysis writing system');
    assert.equal(h.editor.getText(), 'Use [``a`b``]{.a} or token here.');

    // Toggling bold/italic/strike on code span is excluded by schema without corrupting code/backticks
    h.clickToolbar('Bold');
    h.clickToolbar('Italic');
    h.clickToolbar('Strikethrough');
    assert.equal(h.editor.getText(), 'Use [``a`b``]{.a} or token here.');

    // Toggle .a and code off cleanly
    h.clickToolbar('Analysis writing system');
    assert.equal(h.editor.getText(), 'Use ``a`b`` or token here.');
    const re = parseFwmd(h.editor.getText());
    assert.equal(re.ok, true);
    assert.equal(re.doc.textContent, 'Use a`b or token here.');

    // Applying code on stacked bold+italic+strike+.v strips bold/italic/strike while keeping .v
    h.selectText('token');
    h.clickToolbar('Bold');
    h.clickToolbar('Italic');
    h.clickToolbar('Strikethrough');
    h.clickToolbar('Vernacular writing system');
    assert.ok(h.editor.getText().includes('[***~~token~~***]{.v}'));

    h.clickToolbar('Inline code');
    assert.ok(h.editor.getText().includes('[`token`]{.v}'));
    h.clickToolbar('Inline code');
    h.clickToolbar('Vernacular writing system');
    assert.equal(h.editor.getText(), 'Use ``a`b`` or token here.');
  });

  test('2a. Applying, editing, and removing links on plain, .v, and **bold** preserves .v and bold', () => {
    reset('See Plain [vern]{.v} and **bold** end.');
    h.clickToolbar('Aa');

    // Link on plain text via Apply button
    h.selectText('Plain');
    h.clickToolbar('Link');
    let pop = h.document.querySelector('.fwmd-link-popover');
    assert.ok(pop);
    h.typeIn(pop.querySelector('.fwmd-link-input'), 'https://example.org/plain');
    h.clickButton(pop.querySelector('.is-primary'));
    sameNode(h.document.querySelector('.fwmd-link-popover'), null);
    assert.ok(h.editor.getText().includes('[Plain](https://example.org/plain)'));

    // Link on [vern]{.v} via Enter
    h.selectText('vern');
    h.clickToolbar('Link');
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/vern');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.ok(h.editor.getText().includes('[[vern](/lexicon/vern)]{.v}'));

    // Link on **bold**
    h.selectText('bold');
    h.clickToolbar('Link');
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/bold');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.ok(h.editor.getText().includes('[**bold**](/lexicon/bold)'));

    // Edit existing link URL on vern
    h.setCursorAt('vern', 2);
    h.clickToolbar('Link');
    pop = h.document.querySelector('.fwmd-link-popover');
    const input = pop.querySelector('.fwmd-link-input');
    assert.equal(input.value, '/lexicon/vern');
    h.typeIn(input, '/lexicon/vern-2');
    h.clickButton(pop.querySelector('.is-primary'));
    assert.ok(h.editor.getText().includes('[[vern](/lexicon/vern-2)]{.v}'));

    // Remove link on vern -> .v survives!
    h.setCursorAt('vern', 2);
    h.clickToolbar('Link');
    h.clickButton(h.document.querySelector('.fwmd-link-popover .is-danger'));
    assert.ok(h.editor.getText().includes('[vern]{.v}'));

    // Remove link on bold -> **bold** survives!
    h.setCursorAt('bold', 2);
    h.clickToolbar('Link');
    h.clickButton(h.document.querySelector('.fwmd-link-popover .is-danger'));
    assert.ok(h.editor.getText().includes('**bold**'));

    h.assertValidMarkdown('links on plain/.v/bold');
  });

  test('2b. LinkPopover via Alt+/ when Aa collapsed, Escape cancel, and empty URL behavior', () => {
    reset('See [item](https://example.org) and plain.');
    const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
    assert.equal(formatRow.hidden, true);

    // Open LinkPopover via Alt+/ menu search while Aa row is collapsed
    h.selectText('plain');
    h.pressKey(h.pmEl(), '/', { altKey: true });
    const searchPop = h.document.querySelector('.fwmd-menu-search-popover');
    assert.equal(searchPop.hidden, false);
    const searchInput = searchPop.querySelector('.fwmd-menu-search-input');
    h.typeIn(searchInput, 'Link');
    h.pressKey(searchInput, 'Enter');

    let pop = h.document.querySelector('.fwmd-link-popover');
    assert.ok(pop, 'LinkPopover should open from Alt+/ even when Aa row is collapsed');

    // Escape cancels without modifying document
    h.typeIn(pop.querySelector('.fwmd-link-input'), 'https://should-not-apply.org');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Escape');
    sameNode(h.document.querySelector('.fwmd-link-popover'), null);
    assert.equal(h.editor.getText(), 'See [item](https://example.org) and plain.');

    // Submitting empty URL on plain text no-ops cleanly
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(searchInput, 'Link');
    h.pressKey(searchInput, 'Enter');
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '   ');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.equal(h.editor.getText(), 'See [item](https://example.org) and plain.');

    // Submitting empty URL on an existing link removes the link cleanly
    h.setCursorAt('item', 2);
    h.pressKey(h.pmEl(), '/', { altKey: true });
    h.typeIn(searchInput, 'Link');
    h.pressKey(searchInput, 'Enter');
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '');
    h.clickButton(pop.querySelector('.is-primary'));
    assert.equal(h.editor.getText(), 'See item and plain.');
  });

  test('2c. FWMD guid= link: collapsed edit preserves guid=, removal works, and selected edit preserves guid=', () => {
    const guid = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
    reset(`See [palit](/lexicon/palit){guid=${guid}} and [drop](/lexicon/drop){guid=${guid}}.`);
    h.clickToolbar('Aa');

    // Collapsed caret inside guid= link preserves guid=
    h.setCursorAt('palit', 2);
    h.clickToolbar('Link');
    let pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/palit(2)');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.ok(h.editor.getText().includes(`[palit](/lexicon/palit(2)){guid=${guid}}`));

    // Removing a guid= link strips both href and guid cleanly
    h.setCursorAt('drop', 2);
    h.clickToolbar('Link');
    pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.is-danger'));
    assert.equal(
      h.editor.getText(),
      `See [palit](/lexicon/palit(2)){guid=${guid}} and drop.`,
    );

    // Non-empty selection edit via LinkPopover must also preserve guid=
    h.selectText('palit');
    h.clickToolbar('Link');
    pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/palit(3)');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.equal(
      h.editor.getText(),
      `See [palit](/lexicon/palit(3)){guid=${guid}} and drop.`,
    );
  });

  test('3a. BubbleMenu visibility: rich selection vs collapsed, code_block, Current, Source, read-only, Escape', () => {
    reset('Alpha beta gamma.\n\n```js\nconst x = 1;\n```');
    const getMenu = () => h.document.querySelector('.fwmd-bubble-menu');

    // Collapsed cursor -> hidden
    h.setCursorAt('beta', 2);
    assert.equal(getMenu().hidden, true);

    // Non-empty TextSelection in Rich mode -> visible
    h.selectText('beta');
    assert.equal(getMenu().hidden, false);

    // Escape suppresses until selection changes
    h.pressKey(h.pmEl(), 'Escape');
    assert.equal(getMenu().hidden, true);
    h.selectText('gamma');
    assert.equal(getMenu().hidden, false);

    // Hidden inside code_block
    h.selectText('const');
    assert.equal(getMenu().hidden, true);

    // Hidden in Current mode
    h.selectText('beta');
    assert.equal(getMenu().hidden, false);
    h.clickMode('Current');
    assert.equal(getMenu().hidden, true);

    // Hidden in Source mode
    h.clickMode('Rich');
    h.selectText('beta');
    assert.equal(getMenu().hidden, false);
    h.clickMode('Source');
    assert.equal(getMenu().hidden, true);

    // Hidden in read-only mode
    h.clickMode('Rich');
    h.selectText('beta');
    assert.equal(getMenu().hidden, false);
    h.editor.setEditable(false);
    assert.equal(getMenu().hidden, true);
  });

  test('3b. BubbleMenu buttons (B, I, S, </>, Link, V, A, Lang/Plain) mutate selection, is-active, and FWMD', () => {
    reset('---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nAlpha beta gamma.');
    h.selectText('beta');
    const doc = h.document;
    const bBtn = h.findBubbleButton('B');
    const iBtn = h.findBubbleButton('I');
    const sBtn = h.findBubbleButton('S');
    const codeBtn = h.findBubbleButton('</>');
    const linkBtn = h.findBubbleButton('Link');
    const vBtn = h.findBubbleButton('V');
    const aBtn = h.findBubbleButton('A');
    const langBtn = h.findBubbleButton('Lang ▾');
    assert.ok(bBtn && iBtn && sBtn && codeBtn && linkBtn && vBtn && aBtn && langBtn);

    // Bold + Italic + Strikethrough
    h.clickButton(bBtn);
    assert.equal(bBtn.classList.contains('is-active'), true);
    h.clickButton(iBtn);
    assert.equal(iBtn.classList.contains('is-active'), true);
    h.clickButton(sBtn);
    assert.equal(sBtn.classList.contains('is-active'), true);
    assert.ok(h.editor.getText().includes('Alpha ***~~beta~~*** gamma.'));

    // Inline code excludes B/I/S and sets </> active
    h.clickButton(codeBtn);
    assert.equal(codeBtn.classList.contains('is-active'), true);
    assert.equal(bBtn.classList.contains('is-active'), false);
    assert.equal(iBtn.classList.contains('is-active'), false);
    assert.equal(sBtn.classList.contains('is-active'), false);
    assert.ok(h.editor.getText().includes('Alpha `beta` gamma.'));
    h.clickButton(codeBtn);
    assert.equal(codeBtn.classList.contains('is-active'), false);

    // V and A buttons
    h.clickButton(vBtn);
    assert.equal(vBtn.classList.contains('is-active'), true);
    assert.equal(aBtn.classList.contains('is-active'), false);
    assert.ok(h.editor.getText().includes('Alpha [beta]{.v} gamma.'));

    h.clickButton(aBtn);
    assert.equal(aBtn.classList.contains('is-active'), true);
    assert.equal(vBtn.classList.contains('is-active'), false);
    assert.ok(h.editor.getText().includes('Alpha [beta]{.a} gamma.'));

    // Lang ▾ custom tag & Plain (exit span)
    h.clickButton(langBtn);
    const customInput = doc.querySelector('.fwmd-dropdown .fwmd-ws-tag-input');
    assert.ok(customInput);
    h.typeIn(customInput, 'ar');
    h.pressKey(customInput, 'Enter');
    assert.ok(h.editor.getText().includes('Alpha [beta]{lang=ar} gamma.'));
    assert.equal(h.findBubbleButton('ar ▾')?.classList.contains('is-active'), true);

    // Plain (exit span) inside Lang ▾ clears active ws mark when caret is inside span
    h.setCursorAt('beta', 2);
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'ar');
    h.selectText('beta');
    h.clickBubble('ar ▾');
    h.clickDropdownItem(/Plain \(exit span\)/);
    // Toggle off via V -> V
    h.clickButton(vBtn);
    h.clickButton(vBtn);
    assert.ok(h.editor.getText().includes('Alpha beta gamma.'));

    // Link button on BubbleMenu opens LinkPopover and sets Link active
    h.clickButton(linkBtn);
    const pop = doc.querySelector('.fwmd-link-popover');
    assert.ok(pop);
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/beta');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');
    assert.equal(linkBtn.classList.contains('is-active'), true);
    assert.ok(h.editor.getText().includes('Alpha [beta](/lexicon/beta) gamma.'));

    h.assertValidMarkdown('bubble menu sequence');
  });

  test('4a. Unicode, Tamil combining marks, Arabic harakat, emoji surrogates & mixed BiDi line round-trip', () => {
    const initial = 'Hello [உலகத்தை]{.v} and [كتاب]{lang=ar} world 🧪🔥 قَرَأْتُ كِتَابًا சென்றான்';
    const expectedPlain = parseFwmd(initial).doc.textContent;
    reset(initial);
    h.clickToolbar('Aa');

    // Bold Tamil substring inside existing .v
    h.selectText('உல');
    h.clickToolbar('Bold');

    // Italic Arabic substring inside existing lang=ar
    h.selectText('كتاب');
    h.clickToolbar('Italic');

    // Bold Arabic word with harakat
    h.selectText('قَرَأْتُ');
    h.clickToolbar('Bold');

    // .v on second Arabic word with harakat
    h.selectText('كِتَابًا');
    h.clickToolbar('Vernacular writing system');

    // Italic first surrogate-pair emoji, .a on second surrogate-pair emoji
    h.selectText('🧪');
    h.clickToolbar('Italic');
    h.selectText('🔥');
    h.clickToolbar('Analysis writing system');

    // Link on Tamil substring
    h.selectText('சென்');
    h.clickToolbar('Link');
    const pop = h.document.querySelector('.fwmd-link-popover');
    h.typeIn(pop.querySelector('.fwmd-link-input'), '/lexicon/sen');
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Enter');

    const md = h.editor.getText();
    assertWellFormedUtf16(md, 'mixed Unicode/BiDi serialized markdown');
    assert.ok(md.includes('[**உல**கத்தை]{.v}'));
    assert.ok(md.includes('[*كتاب*]{lang=ar}'));
    assert.ok(md.includes('**قَرَأْتُ**'));
    assert.ok(md.includes('[كِتَابًا]{.v}'));
    assert.ok(md.includes('*🧪*[🔥]{.a}'));
    assert.ok(md.includes('[சென்](/lexicon/sen)றான்'));

    const { parsed } = h.assertValidMarkdown('mixed Unicode/BiDi');
    assert.equal(parsed.doc.textContent, expectedPlain);

    // Toggling marks back off restores exact original textContent & well-formed UTF-16
    h.selectText('உல');
    h.clickToolbar('Bold');
    h.selectText('🔥');
    h.clickToolbar('Analysis writing system');
    const mdAfterToggle = h.editor.getText();
    assertWellFormedUtf16(mdAfterToggle, 'after toggle off');
    const re2 = parseFwmd(mdAfterToggle);
    assert.equal(re2.ok, true);
    assert.equal(re2.doc.textContent, expectedPlain);
  });

  test('4b. revealRange / selectText at document offset 0 selects first-position Unicode/BiDi substring', () => {
    reset('قَرَأْتُ كِتَابًا 🧪🔥 சென்றான்');
    h.clickToolbar('Aa');
    h.selectText('قَرَأْتُ');
    h.clickToolbar('Bold');
    const md = h.editor.getText();
    assertWellFormedUtf16(md, 'offset-0 Arabic bold');
    assert.equal(md, '**قَرَأْتُ** كِتَابًا 🧪🔥 சென்றான்');
  });
});

// ---------------------------------------------------------------------------
// Suite 5: External Host Mutation & Race Matrix
// ---------------------------------------------------------------------------

describe('External Host Mutation & Race Matrix', () => {
  let h;

  before(() => {
    h = mountTestEditor('Initial.');
  });

  after(() => {
    h.destroy();
  });

  function reset(text) {
    h.editor.setEditable(true);
    h.editor.setMode('rich');
    h.editor.setText(text);
  }

  test('5a. setText in dirty Current mode replaces cleanly without stale card text', () => {
    reset('First block.\n\nSecond block.');
    h.clickMode('Current');
    const csInput = h.container.querySelector('.fwmd-current-source-input');
    assert.ok(csInput);
    h.typeIn(csInput, 'Dirty uncommitted edit');

    h.editor.setText('Brand new external doc.');
    assert.equal(h.uncaughtErrors.length, 0);
    assert.equal(h.editor.getMode(), 'current');
    const nextCsInput = h.container.querySelector('.fwmd-current-source-input');
    assert.ok(nextCsInput);
    assert.equal(nextCsInput.value, 'Brand new external doc.');
    assert.equal(h.editor.getText(), 'Brand new external doc.');

    h.clickMode('Rich');
    assert.equal(h.editor.getText(), 'Brand new external doc.');
  });

  test('5b. setText in dirty Source mode updates source & PM without spurious onChange', () => {
    reset('Initial doc.');
    h.clickMode('Source');
    const srcTa = h.container.querySelector('.fwmd-full-source');
    assert.ok(srcTa);
    h.typeIn(srcTa, 'Dirty source text');

    const changesBefore = h.changes.length;
    h.editor.setText('Host replaced text.');
    assert.equal(h.uncaughtErrors.length, 0);
    assert.equal(srcTa.value, 'Host replaced text.');
    assert.equal(h.changes.length, changesBefore);

    h.clickMode('Rich');
    assert.equal(h.changes.length, changesBefore);
    assert.equal(h.editor.getText(), 'Host replaced text.');
    assert.ok(h.pmEl().textContent.includes('Host replaced text.'));
  });

  test('5c. setText while toolbar dropdown, LinkPopover, or MenuSearch is open', () => {
    // Toolbar dropdown open
    reset('Hello world.');
    h.clickToolbar('Block type');
    const visibleDropdown = [...h.document.querySelectorAll('.fwmd-dropdown')].find((el) => !el.hidden);
    assert.ok(visibleDropdown, 'expected open dropdown');
    h.editor.setText('After dropdown.');
    assert.equal(h.uncaughtErrors.length, 0);
    assert.equal(h.editor.getText(), 'After dropdown.');
    assert.equal(
      [...h.document.querySelectorAll('.fwmd-dropdown')].filter((el) => !el.hidden).length,
      0,
    );

    // LinkPopover open
    reset('Hello world.');
    h.selectText('Hello');
    h.clickToolbar('Aa');
    h.clickToolbar('Link');
    assert.ok(h.document.querySelector('.fwmd-link-popover'));
    h.editor.setText('After link popover.');
    assert.equal(h.uncaughtErrors.length, 0);
    assert.equal(h.editor.getText(), 'After link popover.');
    sameNode(h.document.querySelector('.fwmd-link-popover'), null);

    // MenuSearch open
    reset('Hello world.');
    h.pressKey(h.pmEl(), '/', { altKey: true });
    const searchPop = [...h.document.querySelectorAll('.fwmd-menu-search-popover')].find(
      (el) => !el.hidden,
    );
    assert.ok(searchPop, 'expected open MenuSearch popover');
    h.editor.setText('After menu search.');
    assert.equal(h.uncaughtErrors.length, 0);
    assert.equal(h.editor.getText(), 'After menu search.');
    assert.equal(
      [...h.document.querySelectorAll('.fwmd-menu-search-popover')].filter((el) => !el.hidden)
        .length,
      0,
    );
  });

  test('5d. applyEdits in Rich, Current, Source, read-only (ignored), and merge-conflict (onError)', () => {
    reset('Alpha beta gamma.');

    // Rich mode
    h.editor.applyEdits([{ from: 6, to: 10, insert: 'BETA' }]);
    assert.equal(h.editor.getText(), 'Alpha BETA gamma.');

    // Current mode
    h.clickMode('Current');
    h.editor.applyEdits([{ from: 6, to: 10, insert: 'delta' }]);
    const csInput = h.container.querySelector('.fwmd-current-source-input');
    assert.ok(csInput);
    assert.equal(csInput.value, 'Alpha delta gamma.');
    assert.equal(h.editor.getText(), 'Alpha delta gamma.');

    // Source mode
    h.clickMode('Source');
    h.editor.applyEdits([{ from: 0, to: 5, insert: 'Omega' }]);
    const srcTa = h.container.querySelector('.fwmd-full-source');
    assert.ok(srcTa);
    assert.equal(srcTa.value, 'Omega delta gamma.');
    h.clickMode('Rich');
    assert.equal(h.editor.getText(), 'Omega delta gamma.');

    // Read-only mode -> ignored
    h.editor.setEditable(false);
    const changesBeforeRo = h.changes.length;
    h.editor.applyEdits([{ from: 0, to: 5, insert: 'Ignored' }]);
    assert.equal(h.editor.getText(), 'Omega delta gamma.');
    assert.equal(h.changes.length, changesBeforeRo);

    // Invalid / merge-conflict edit -> calls onError without crashing or destroying view
    h.editor.setEditable(true);
    const errorsBefore = h.errors.length;
    h.editor.applyEdits([
      { from: 0, to: 0, insert: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n' },
    ]);
    assert.equal(h.errors.length, errorsBefore + 1);
    assert.ok(h.pmEl(), 'ProseMirror view must remain intact after failed applyEdits');
    assert.equal(h.editor.getText(), 'Omega delta gamma.');
    assert.equal(h.uncaughtErrors.length, 0);
  });

  test('5e. setWritingSystems live update re-decorates .v/.a/lang= spans cleanly', () => {
    reset('---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nSee [vern]{.v}, [gloss]{.a}, and [word]{lang=ar}.');
    h.editor.setWritingSystems({
      seh: { font: 'Gentium Plus', direction: 'ltr' },
      ar: { font: 'Amiri', direction: 'rtl' },
    });

    const getSpans = () => [...h.pmEl().querySelectorAll('.fwmd-ws-span')];
    let spans = getSpans();
    assert.equal(spans.length, 3);
    assert.equal(spans[0].getAttribute('lang'), 'seh');
    assert.equal(spans[0].getAttribute('dir'), 'ltr');
    assert.ok(spans[0].getAttribute('style')?.includes('Gentium Plus'));
    assert.equal(spans[2].getAttribute('lang'), 'ar');
    assert.equal(spans[2].getAttribute('dir'), 'rtl');
    assert.ok(spans[2].getAttribute('style')?.includes('Amiri'));

    // Live update overrides
    h.editor.setWritingSystems({
      seh: { font: 'Charis SIL', direction: 'rtl' },
      en: { font: 'Inter' },
      ar: { font: 'Scheherazade New', direction: 'rtl' },
    });
    spans = getSpans();
    assert.equal(spans.length, 3);
    assert.equal(spans[0].getAttribute('lang'), 'seh');
    assert.equal(spans[0].getAttribute('dir'), 'rtl');
    assert.ok(spans[0].getAttribute('style')?.includes('Charis SIL'));
    assert.equal(spans[1].getAttribute('lang'), 'en');
    assert.ok(spans[1].getAttribute('style')?.includes('Inter'));
    assert.equal(spans[2].getAttribute('lang'), 'ar');
    assert.ok(spans[2].getAttribute('style')?.includes('Scheherazade New'));
  });

  test('5f. setDiagnostics drops stale versions (< current version) and renders current version', () => {
    reset('First sentence. Second sentence.');
    h.selectText('First');
    h.clickToolbar('Aa');
    h.clickToolbar('Bold');
    const curVersion = h.changes.at(-1)?.version;
    assert.ok(typeof curVersion === 'number' && curVersion > 0);

    // Stale version must be dropped
    h.editor.setDiagnostics(
      [{ from: 0, to: 5, severity: 'error', message: 'Stale error' }],
      curVersion - 1,
    );
    assert.equal(h.pmEl().querySelectorAll('.fwmd-diag-error').length, 0);

    // Current version must be applied
    h.editor.setDiagnostics(
      [{ from: 2, to: 7, severity: 'warning', message: 'Current warn' }],
      curVersion,
    );
    assert.ok(h.pmEl().querySelectorAll('.fwmd-diag-warning').length >= 1);

    // Empty diagnostics at current version clears them
    h.editor.setDiagnostics([], curVersion);
    assert.equal(h.pmEl().querySelectorAll('.fwmd-diag-warning').length, 0);
  });

  test('5g. revealRange while in Source mode switches cleanly to Rich and selects target text', () => {
    reset('Alpha beta gamma.');
    h.clickMode('Source');
    assert.equal(h.editor.getMode(), 'source');

    h.editor.revealRange(6, 10); // "beta"
    assert.equal(h.editor.getMode(), 'rich');
    sameNode(h.container.querySelector('.fwmd-full-source'), null);
    assert.notEqual(h.pmEl().style.display, 'none');

    // Bold applies to the revealed selection ("beta")
    h.clickToolbar('Aa');
    h.clickToolbar('Bold');
    assert.equal(h.editor.getText(), 'Alpha **beta** gamma.');
  });
});

// ---------------------------------------------------------------------------
// Suite 6: Cross-Mode & Cross-Widget Undo/Redo
// ---------------------------------------------------------------------------

describe('Cross-Mode & Cross-Widget Undo/Redo', () => {
  let h;

  before(() => {
    h = mountTestEditor('Initial.');
  });

  after(() => {
    h.destroy();
  });

  function reset(text) {
    h.editor.setEditable(true);
    h.editor.setMode('rich');
    h.editor.setText(text);
  }

  test('6a. Rich edit -> Current edit -> Rich -> Undo -> Redo restores exact text', () => {
    reset('Alpha line.\n\nSecond line.');
    h.clickToolbar('Aa');
    h.selectText('Alpha');
    h.clickToolbar('Bold');
    assert.equal(h.editor.getText(), '**Alpha** line.\n\nSecond line.');

    // Move caret into second paragraph and switch to Current mode
    h.setCursorAt('Second', 2);
    h.clickMode('Current');
    const csInput = h.container.querySelector('.fwmd-current-source-input');
    assert.ok(csInput);
    h.typeIn(csInput, 'Updated second.');
    h.clickMode('Rich');
    assert.equal(h.editor.getText(), '**Alpha** line.\n\nUpdated second.');

    // Undo Current edit, then Undo Rich edit
    h.clickToolbar('Undo');
    assert.equal(h.editor.getText(), '**Alpha** line.\n\nSecond line.');
    h.clickToolbar('Undo');
    assert.equal(h.editor.getText(), 'Alpha line.\n\nSecond line.');

    // Redo both back to exact final text
    h.clickToolbar('Redo');
    assert.equal(h.editor.getText(), '**Alpha** line.\n\nSecond line.');
    h.clickToolbar('Redo');
    assert.equal(h.editor.getText(), '**Alpha** line.\n\nUpdated second.');
  });

  test('6b. Source edit -> Rich -> Undo does NOT revert past Source sync boundary', () => {
    reset('Original text.');
    h.clickToolbar('Aa');
    h.selectText('Original');
    h.clickToolbar('Bold');
    assert.equal(h.editor.getText(), '**Original** text.');

    h.clickMode('Source');
    const srcTa = h.container.querySelector('.fwmd-full-source');
    assert.ok(srcTa);
    h.typeIn(srcTa, 'Edited in source.');
    h.clickMode('Rich');
    assert.equal(h.editor.getText(), 'Edited in source.');

    // Undo button is disabled / Mod-z cannot cross the Source sync boundary
    const undoBtn = h.findToolbarButton('Undo');
    assert.equal(undoBtn.disabled, true);
    h.pressKey(h.pmEl(), 'z', { ctrlKey: true });
    assert.equal(h.editor.getText(), 'Edited in source.');
  });

  test('6c. Meta drawer edit -> Undo restores previous front matter', () => {
    const initial = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\nBody.';
    reset(initial);

    h.clickToolbar('Document metadata');
    const metaTa = h.container.querySelector('.fwmd-meta-textarea');
    assert.ok(metaTa);
    const updatedFm = '---\nfwmd: 1\nvernacular: ta\nanalysis: fr\n---';
    h.typeIn(metaTa, updatedFm);
    assert.ok(h.editor.getText().includes('vernacular: ta'));

    h.clickToolbar('Undo');
    assert.equal(h.editor.getText(), initial);
    assert.equal(metaTa.value, '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---');
  });

  test('6d. Table edit (edit cell + add row) -> Undo -> Redo AND Source <-> Rich preserves alignment colons', () => {
    const initialTable = [
      '| Left | Center | Right |',
      '| :--- | :---: | ---: |',
      '| a | b | c |',
    ].join('\n');
    reset(initialTable);

    // Edit cell 'a' -> 'alpha' and add row via Table menu
    h.setCursorAt('a |', 1);
    h.clickToolbar('Table');
    h.clickDropdownItem('+ Row below');
    // Verify row added and alignment preserved
    const afterAddRow = h.editor.getText();
    assert.ok(afterAddRow.includes('| :--- | :---: | ---: |'));
    const rowsBefore = afterAddRow.split('\n');
    assert.equal(rowsBefore.length, 4);

    // Edit header cell 'Left' -> 'Left!'
    h.setCursorAt('Left', 4);
    h.pressKey(h.pmEl(), 'b', { ctrlKey: true }); // mark/change or insert via selectText + bold
    h.selectText('Left');
    h.clickToolbar('Aa');
    h.clickToolbar('Bold');
    const afterEdit = h.editor.getText();
    assert.ok(afterEdit.includes('| **Left** | Center | Right |'));
    assert.ok(afterEdit.includes('| :--- | :---: | ---: |'));

    // Undo cell edit, then Undo add row -> restores initial table
    h.clickToolbar('Undo');
    assert.equal(h.editor.getText(), afterAddRow);
    h.clickToolbar('Undo');
    assert.equal(h.editor.getText(), initialTable);

    // Redo both -> exact edited table with alignment colons restored
    h.clickToolbar('Redo');
    assert.equal(h.editor.getText(), afterAddRow);
    h.clickToolbar('Redo');
    assert.equal(h.editor.getText(), afterEdit);

    // Source <-> Rich round-trip preserves alignment colons (:---, :---:, ---:)
    h.clickMode('Source');
    const srcTa = h.container.querySelector('.fwmd-full-source');
    assert.ok(srcTa);
    assert.ok(srcTa.value.includes('| :--- | :---: | ---: |'));
    h.typeIn(srcTa, `${afterEdit}\n| x | y | z |`);
    h.clickMode('Rich');
    assert.equal(h.editor.getText(), `${afterEdit}\n| x | y | z |`);
    assert.ok(h.editor.getText().includes('| :--- | :---: | ---: |'));
  });
});

// ---------------------------------------------------------------------------
// Suite 7: Paste & HTML parseDOM edge cases
// ---------------------------------------------------------------------------

describe('Paste & HTML parseDOM edge cases', () => {
  let h;

  before(() => {
    h = mountTestEditor('Initial.');
  });

  after(() => {
    h.destroy();
  });

  function reset(text) {
    h.editor.setEditable(true);
    h.editor.setMode('rich');
    h.editor.setText(text);
  }

  test('7a. Pasting HTML <a> with href, data-guid, and title preserves all attributes in FWMD', () => {
    const guid = '7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
    reset('See SLOT end.');
    h.selectText('SLOT');

    const html = `<a href="https://example.com/entry" data-guid="${guid}" title="Lex">palit</a>`;
    h.pmEl().dispatchEvent(makePasteEvent(h.window, 'palit', html));
    h.flushRaf();

    const { md, parsed } = h.assertValidMarkdown('pasted guid link');
    assert.equal(
      md,
      `See [palit](https://example.com/entry "Lex"){guid=${guid}} end.`,
    );
    const linkRun = collectTextMarkRuns(parsed.doc).find((r) => r.text === 'palit');
    const linkMark = linkRun?.marks.find((m) => m.type === 'link');
    assert.ok(linkMark, 'link mark should exist on pasted text');
    assert.equal(linkMark.attrs.href, 'https://example.com/entry');
    assert.equal(linkMark.attrs.title, 'Lex');
    assert.equal(linkMark.attrs.guid, guid);

    const aEl = h.pmEl().querySelector('a[href]');
    assert.ok(aEl);
    assert.equal(aEl.getAttribute('href'), 'https://example.com/entry');
    assert.equal(aEl.getAttribute('title'), 'Lex');
    assert.equal(aEl.getAttribute('data-guid'), guid);
    assert.deepEqual(h.uncaughtErrors, []);
  });

  test('7b. Pasting HTML writing-system spans (.fwmd-v lang=ta and lang=ar dir=rtl) preserves ws marks', () => {
    reset('Start SLOT end.');
    h.selectText('SLOT');

    const html = '<span class="fwmd-v" lang="ta">உலகத்தை</span> <span lang="ar" dir="rtl">كتاب</span>';
    h.pasteText(h.pmEl(), 'உலகத்தை كتاب', html);

    const { md, parsed } = h.assertValidMarkdown('pasted ws spans');
    assert.equal(md, 'Start [உலகத்தை]{lang=ta} [كتاب]{lang=ar dir=rtl} end.');

    const runs = collectTextMarkRuns(parsed.doc);
    const taRun = runs.find((r) => r.text === 'உலகத்தை');
    const taWs = taRun?.marks.find((m) => m.type === 'ws');
    assert.ok(taWs, 'Tamil ws mark should be preserved');
    assert.equal(taWs.attrs.lang, 'ta');

    const arRun = runs.find((r) => r.text === 'كتاب');
    const arWs = arRun?.marks.find((m) => m.type === 'ws');
    assert.ok(arWs, 'Arabic ws mark should be preserved');
    assert.equal(arWs.attrs.lang, 'ar');
    assert.equal(arWs.attrs.dir, 'rtl');

    const wsSpans = [...h.pmEl().querySelectorAll('span[data-fwmd-ws]')];
    assert.ok(wsSpans.some((s) => s.getAttribute('lang') === 'ta' && s.textContent === 'உலகத்தை'));
    assert.ok(
      wsSpans.some(
        (s) => s.getAttribute('lang') === 'ar' && s.getAttribute('dir') === 'rtl' && s.textContent === 'كتاب',
      ),
    );
    assert.deepEqual(h.uncaughtErrors, []);
  });

  test('7c. Pasting HTML <img> preserves src, alt, and title', () => {
    reset('Figure: SLOT.');
    h.selectText('SLOT');

    const html = '<img src="https://example.com/fig.png" alt="Figure 1" title="Chart">';
    h.pasteText(h.pmEl(), '', html);

    const { md, parsed } = h.assertValidMarkdown('pasted image');
    assert.equal(md, 'Figure: ![Figure 1](https://example.com/fig.png "Chart").');

    let imgNode = null;
    parsed.doc.descendants((node) => {
      if (node.type.name === 'image') imgNode = node;
    });
    assert.ok(imgNode, 'image node should exist in parsed doc');
    assert.equal(imgNode.attrs.src, 'https://example.com/fig.png');
    assert.equal(imgNode.attrs.alt, 'Figure 1');
    assert.equal(imgNode.attrs.title, 'Chart');

    const imgEl = h.pmEl().querySelector('img');
    assert.ok(imgEl);
    assert.equal(imgEl.getAttribute('src'), 'https://example.com/fig.png');
    assert.equal(imgEl.getAttribute('alt'), 'Figure 1');
    assert.equal(imgEl.getAttribute('title'), 'Chart');
    assert.deepEqual(h.uncaughtErrors, []);
  });

  test('7d. Pasting malicious javascript: links rejects unsafe href in DOM and serialized Markdown', () => {
    reset('Check SLOT1 and SLOT2 here.');
    h.selectText('SLOT1');
    h.pasteText(h.pmEl(), 'evil', '<a href="javascript:alert(1)">evil</a>');

    h.selectText('SLOT2');
    h.pasteText(h.pmEl(), 'evil2', '<a href="\x7fjavascript:alert(1)">evil2</a>');

    const { md, parsed } = h.assertValidMarkdown('malicious link paste');
    assert.equal(md, 'Check evil and evil2 here.');
    assert.equal(md.toLowerCase().includes('javascript:'), false, `Unsafe scheme leaked into markdown: ${md}`);
    sameNode(h.pmEl().querySelector('a[href]'), null, 'No a[href] element should be rendered');
    assert.equal(
      h.pmEl().innerHTML.toLowerCase().includes('javascript:'),
      false,
      'Unsafe scheme must not appear in DOM',
    );

    let hasLinkMark = false;
    parsed.doc.descendants((node) => {
      if (node.marks.some((m) => m.type.name === 'link')) hasLinkMark = true;
    });
    assert.equal(hasLinkMark, false, 'Unsafe links must not produce link marks');
    assert.deepEqual(h.uncaughtErrors, []);
  });

  test('7e. Pasting plain multi-line text in paragraph, .v span, table cell, and code_block succeeds cleanly', () => {
    const multi = 'line one\nline two';

    // 1. Inside a paragraph
    reset('Before SLOT after.');
    h.selectText('SLOT');
    h.pasteText(h.pmEl(), multi);
    let res = h.assertValidMarkdown('multiline paste in paragraph');
    assert.equal(res.md, 'Before line one\n\nline two after.');

    // 2. Inside a .v span
    reset('See [vern SLOT]{.v} end.');
    h.selectText('SLOT');
    h.pasteText(h.pmEl(), multi);
    res = h.assertValidMarkdown('multiline paste in .v span');
    assert.equal(res.md, 'See [vern line one]{.v}\n\n[line two]{.v} end.');

    // 3. Inside a table cell
    reset('| Col1 | Col2 |\n| --- | --- |\n| SLOT | val |');
    h.selectText('SLOT');
    h.pasteText(h.pmEl(), multi);
    res = h.assertValidMarkdown('multiline paste in table cell');
    assert.equal(res.md, '| Col1 | Col2 |\n| --- | --- |\n| line one line two | val |');

    // 4. Inside a code_block
    reset('```js\nconst a = 1;\nSLOT\n```');
    h.selectText('SLOT');
    h.pasteText(h.pmEl(), multi);
    res = h.assertValidMarkdown('multiline paste in code_block');
    assert.equal(res.md, '```js\nconst a = 1;\nline one\nline two\n```');

    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.uncaughtErrors, []);
  });
});
