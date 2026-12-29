import assert from 'node:assert/strict';
import test from 'node:test';
import { NodeSelection, Selection, TextSelection } from 'prosemirror-state';
import {
  addColumnAfter,
  addRowAfter,
  createFwmdEditorState,
  deleteColumn,
  deleteRow,
  deleteTable,
  exitWritingSystem,
  fwmdSchema,
  getActiveBlockType,
  getActiveWritingSystemFromState,
  insertExampleGroup,
  insertGlossExample,
  insertHorizontalRule,
  insertLanguageSection,
  insertTable,
  isInTable,
  isMarkActive,
  parseFwmd,
  serializeFwmd,
  setHeading,
  setParagraph,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleCode,
  toggleCodeBlock,
  toggleItalic,
  toggleOrderedList,
  toggleStrike,
  toggleWritingSystem,
} from '@fwmd/editor';
import { mountTestEditor } from './_dom-harness.mjs';
import { sameNode } from './_same-node.mjs';

const RICH_FM = [
  '---',
  'fwmd: 1',
  'vernacular: ta',
  'analysis: en',
  'writing-systems:',
  '  fr:',
  '    name: French',
  '  ar:',
  '    name: Arabic',
  '---',
  '',
  '',
].join('\n');

function openFormatRow(h) {
  const aaBtn = h.findToolbarButton('Formatting options');
  assert.ok(aaBtn, 'Aa button should exist');
  const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
  assert.ok(formatRow, 'formatRow should exist');
  if (formatRow.hidden) {
    h.clickButton(aaBtn);
  }
  assert.equal(formatRow.hidden, false, 'formatRow should be visible after opening Aa');
}

function getDropdownItems(doc) {
  return [...doc.querySelectorAll('.fwmd-dropdown-item')].filter((el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function isBtnActive(btn) {
  return btn.getAttribute('aria-pressed') === 'true' && btn.classList.contains('is-active');
}

test('toolbar full suite (Aa row, Block, WS, Table, Gloss, Section, Undo/Redo, State matrix)', async (t) => {
  const h = mountTestEditor(`${RICH_FM}Hello world today.\n\nSee [vanakkam]{.v} next.`, { controls: 'more' });
  try {
    await t.test('1. Aa format-row buttons: inline marks, LinkPopover, lists, blockquote, hr, and Plain', () => {
      const aaBtn = h.findToolbarButton('Formatting options');
      const formatRow = h.container.querySelector('.fwmd-toolbar-format-row');
      assert.equal(formatRow.hidden, true);
      assert.equal(aaBtn.getAttribute('aria-expanded'), 'false');

      h.clickButton(aaBtn);
      assert.equal(formatRow.hidden, false);
      assert.equal(aaBtn.getAttribute('aria-expanded'), 'true');
      assert.equal(aaBtn.classList.contains('is-active'), true);

      // Bold, Italic, Strikethrough, Inline code on selection
      h.selectText('world');
      h.clickToolbar('Bold');
      assert.match(h.editor.getText(), /\*\*world\*\*/);
      assert.equal(isBtnActive(h.findToolbarButton('Bold')), true);
      h.clickToolbar('Bold');
      assert.doesNotMatch(h.editor.getText(), /\*\*world\*\*/);
      assert.equal(isBtnActive(h.findToolbarButton('Bold')), false);

      h.selectText('world');
      h.clickToolbar('Italic');
      assert.match(h.editor.getText(), /\*world\*/);
      assert.equal(isBtnActive(h.findToolbarButton('Italic')), true);
      h.clickToolbar('Italic');
      assert.doesNotMatch(h.editor.getText(), /\*world\*/);

      h.selectText('world');
      h.clickToolbar('Strikethrough');
      assert.match(h.editor.getText(), /~~world~~/);
      assert.equal(isBtnActive(h.findToolbarButton('Strikethrough')), true);
      h.clickToolbar('Strikethrough');
      assert.doesNotMatch(h.editor.getText(), /~~world~~/);

      h.selectText('world');
      h.clickToolbar('Inline code');
      assert.match(h.editor.getText(), /`world`/);
      assert.equal(isBtnActive(h.findToolbarButton('Inline code')), true);
      h.clickToolbar('Inline code');
      assert.doesNotMatch(h.editor.getText(), /`world`/);

      // Link popover: add link on selection, edit/remove existing link, Escape close
      h.selectText('world');
      h.clickToolbar('Link');
      let pop = h.document.querySelector('.fwmd-link-popover');
      assert.ok(pop, 'LinkPopover should open');
      let linkInput = pop.querySelector('.fwmd-link-input');
      h.typeIn(linkInput, 'https://example.org');
      h.clickButton(pop.querySelector('.is-primary'));
      sameNode(h.document.querySelector('.fwmd-link-popover'), null);
      assert.match(h.editor.getText(), /\[world\]\(https:\/\/example\.org\)/);

      // Cursor inside link -> reopen -> Remove button should appear
      h.setCursorAt('world', 2);
      assert.equal(isBtnActive(h.findToolbarButton('Link')), true);
      h.clickToolbar('Link');
      pop = h.document.querySelector('.fwmd-link-popover');
      assert.ok(pop, 'LinkPopover should reopen on existing link');
      linkInput = pop.querySelector('.fwmd-link-input');
      assert.equal(linkInput.value, 'https://example.org');
      const removeBtn = pop.querySelector('.is-danger');
      assert.ok(removeBtn, 'Remove button should appear for existing link');
      h.clickButton(removeBtn);
      assert.doesNotMatch(h.editor.getText(), /https:\/\/example\.org/);

      // Escape closes LinkPopover without modifying text
      const beforeEsc = h.editor.getText();
      h.setCursorAt('world', 1);
      h.clickToolbar('Link');
      pop = h.document.querySelector('.fwmd-link-popover');
      assert.ok(pop);
      h.pressKey(pop.querySelector('.fwmd-link-input'), 'Escape');
      sameNode(h.document.querySelector('.fwmd-link-popover'), null);
      assert.equal(h.editor.getText(), beforeEsc);

      // Bullet list -> Numbered list -> unwrap
      h.setCursorAt('Hello', 2);
      h.clickToolbar('Bullet list');
      assert.match(h.editor.getText(), /^- Hello world today\./m);
      assert.equal(isBtnActive(h.findToolbarButton('Bullet list')), true);

      h.clickToolbar('Numbered list');
      assert.match(h.editor.getText(), /^1\. Hello world today\./m);
      assert.equal(isBtnActive(h.findToolbarButton('Numbered list')), true);
      assert.equal(isBtnActive(h.findToolbarButton('Bullet list')), false);

      h.clickToolbar('Numbered list');
      assert.match(h.editor.getText(), /^Hello world today\./m);
      assert.equal(isBtnActive(h.findToolbarButton('Numbered list')), false);

      // Blockquote toggle
      h.clickToolbar('Blockquote');
      assert.match(h.editor.getText(), /^> Hello world today\./m);
      assert.equal(isBtnActive(h.findToolbarButton('Blockquote')), true);
      h.clickToolbar('Blockquote');
      assert.doesNotMatch(h.editor.getText(), /^> /m);

      // Horizontal rule
      h.setCursorAt('today.', 6);
      h.clickToolbar('Insert divider');
      assert.match(h.editor.getText(), /^---$/m);

      // Clear writing system via Plain button
      h.setCursorAt('vanakkam', 4);
      assert.equal(h.editor.getActiveWritingSystem()?.via, 'v');
      h.clickToolbar('Exit writing-system span');
      assert.equal(h.editor.getActiveWritingSystem(), null);

      h.assertValidMarkdown('after Aa buttons');
      assert.deepEqual(h.uncaughtErrors, []);
    });

    await t.test('2. Block dropdown: Paragraph, Heading 1..4, Quote, Code block', () => {
      h.editor.setText('Alpha line.');
      h.setCursorAt('Alpha', 2);
      const blockBtn = h.findToolbarButton('Block type');
      assert.equal(blockBtn.textContent, 'Paragraph ▾');

      const cases = [
        ['Heading 1', 'H1 ▾', /^# Alpha line\.$/],
        ['Heading 2', 'H2 ▾', /^## Alpha line\.$/],
        ['Heading 3', 'H3 ▾', /^### Alpha line\.$/],
        ['Heading 4', 'H4 ▾', /^#### Alpha line\.$/],
        ['Paragraph', 'Paragraph ▾', /^Alpha line\.$/],
        ['Quote', 'Quote ▾', /^> Alpha line\.$/],
        ['Quote', 'Paragraph ▾', /^Alpha line\.$/],
        ['Code block', 'Code ▾', /^```\nAlpha line\.\n```$/],
        ['Code block', 'Paragraph ▾', /^Alpha line\.$/],
      ];

      for (const [itemLabel, expectedBtnText, mdRegex] of cases) {
        h.clickToolbar('Block type');
        h.clickDropdownItem(itemLabel);
        assert.equal(blockBtn.textContent, expectedBtnText);
        assert.match(h.editor.getText(), mdRegex);
        h.assertValidMarkdown(`block ${itemLabel}`);
      }

      assert.deepEqual(h.uncaughtErrors, []);
    });

    await t.test('3. Writing systems: V, A, and Writing system dropdown (declared WS, switch WS, custom tag, Plain)', () => {
      h.editor.setText(`${RICH_FM}Speak word here.`);
      const vBtn = h.findToolbarButton('Vernacular writing system');
      const aBtn = h.findToolbarButton('Analysis writing system');
      const langBtn = h.findToolbarButton('Writing system');

      // Untagged text shows default/analysis display name fallback ('English' via Intl.DisplayNames)
      h.setCursorAt('Speak', 1);
      assert.equal(langBtn.querySelector('.fwmd-label-full')?.textContent, 'English');
      assert.equal(isBtnActive(langBtn), false);

      h.selectText('word');
      h.clickButton(vBtn);
      assert.match(h.editor.getText(), /\[word\]\{\.v\}/);
      assert.equal(isBtnActive(vBtn), true);
      assert.equal(h.editor.getActiveWritingSystem()?.via, 'v');

      // Switch to Analysis
      h.clickButton(aBtn);
      assert.match(h.editor.getText(), /\[word\]\{\.a\}/);
      assert.equal(isBtnActive(aBtn), true);
      assert.equal(isBtnActive(vBtn), false);

      // Open Writing system dropdown and select declared French (fr)
      h.clickButton(langBtn);
      h.clickDropdownItem(/^French/);
      assert.match(h.editor.getText(), /\[word\]\{lang=fr\}/);
      assert.equal(isBtnActive(langBtn), true);
      assert.equal(langBtn.querySelector('.fwmd-label-full')?.textContent, 'French');

      // Select another declared WS: Arabic (ar)
      h.clickButton(langBtn);
      h.clickDropdownItem(/^Arabic/);
      assert.match(h.editor.getText(), /\[word\]\{lang=ar\}/);
      assert.equal(langBtn.querySelector('.fwmd-label-full')?.textContent, 'Arabic');

      // Enter custom BCP-47 tag (sw)
      h.clickButton(langBtn);
      const tagInput = h.document.querySelector('.fwmd-ws-tag-input');
      const applyBtn = h.document.querySelector('.fwmd-ws-tag-apply');
      assert.ok(tagInput && applyBtn);
      h.typeIn(tagInput, 'sw');
      h.clickButton(applyBtn);
      assert.match(h.editor.getText(), /\[word\]\{lang=sw\}/);
      assert.equal(langBtn.querySelector('.fwmd-label-full')?.textContent, 'Swahili');

      // Default language entry (English · en · Plain) clears explicit override span on caret/selection
      h.setCursorAt('word', 2);
      assert.equal(h.editor.getActiveWritingSystem()?.lang, 'sw');
      h.clickButton(langBtn);
      h.clickDropdownItem(/^English/);
      assert.equal(h.editor.getActiveWritingSystem(), null);
      assert.equal(langBtn.querySelector('.fwmd-label-full')?.textContent, 'English');

      h.assertValidMarkdown('after WS toolbar actions');
      assert.deepEqual(h.uncaughtErrors, []);
    });

    await t.test('4. Table dropdown: Insert 3x3 table and all 7 in-table mutations', () => {
      h.editor.setText('Before table.');
      const tableBtn = h.findToolbarButton('Table');
      h.setCursorAt('Before table.', 0);

      // Outside table: only Insert 3x3 table
      h.clickButton(tableBtn);
      assert.deepEqual(
        getDropdownItems(h.document).map((el) => el.textContent.trim()),
        ['Insert 3×3 table'],
      );
      h.clickDropdownItem('Insert 3×3 table');
      assert.equal(isBtnActive(tableBtn), true);
      assert.equal(h.container.querySelectorAll('table tr').length, 3);
      assert.equal(h.container.querySelectorAll('table tr:first-child th').length, 3);

      // Inside table: + Row above, + Row below, Delete row, + Col left, + Col right, Delete col, Delete table
      h.clickButton(tableBtn);
      h.clickDropdownItem('+ Row above');
      assert.equal(h.container.querySelectorAll('table tr').length, 4);

      h.clickButton(tableBtn);
      h.clickDropdownItem('+ Row below');
      assert.equal(h.container.querySelectorAll('table tr').length, 5);

      h.clickButton(tableBtn);
      h.clickDropdownItem('Delete row');
      assert.equal(h.container.querySelectorAll('table tr').length, 4);

      h.clickButton(tableBtn);
      h.clickDropdownItem('+ Col left');
      assert.equal(h.container.querySelectorAll('table tr:first-child > *').length, 4);

      h.clickButton(tableBtn);
      h.clickDropdownItem('+ Col right');
      assert.equal(h.container.querySelectorAll('table tr:first-child > *').length, 5);

      h.clickButton(tableBtn);
      h.clickDropdownItem('Delete col');
      assert.equal(h.container.querySelectorAll('table tr:first-child > *').length, 4);

      h.assertValidMarkdown('after table row/col mutations');

      h.clickButton(tableBtn);
      h.clickDropdownItem('Delete table');
      assert.equal(h.container.querySelectorAll('table').length, 0);
      assert.equal(isBtnActive(tableBtn), false);

      h.assertValidMarkdown('after Delete table');
      assert.deepEqual(h.uncaughtErrors, []);
    });

    await t.test('5. Gloss button & Section dropdown (Example group, Language section)', () => {
      h.editor.setText(`${RICH_FM}Intro.`);
      h.setCursorAt('Intro.', 6);
      h.clickToolbar('Insert interlinear gloss');
      assert.match(h.editor.getText(), /\\tx-ta\s+word/);
      assert.match(h.editor.getText(), /\\ge-en\s+gloss/);
      h.assertValidMarkdown('after Gloss button');

      h.clickToolbar('Section');
      h.clickDropdownItem('Example group (:::)');
      assert.match(h.editor.getText(), /:::\s*\{\.example\}/);
      h.assertValidMarkdown('after Example group');

      h.clickToolbar('Section');
      h.clickDropdownItem('Language section: Vernacular (.v)');
      assert.match(h.editor.getText(), /:::\s*\{\.v\}/);
      h.assertValidMarkdown('after .v section');

      h.clickToolbar('Section');
      h.clickDropdownItem('Language section: Analysis (.a)');
      assert.match(h.editor.getText(), /:::\s*\{\.a\}/);
      h.assertValidMarkdown('after .a section');

      h.clickToolbar('Section');
      h.clickDropdownItem('Language section: French (fr)');
      assert.match(h.editor.getText(), /:::\s*\{lang=fr\}/);
      h.assertValidMarkdown('after fr section');

      assert.deepEqual(h.uncaughtErrors, []);
    });

    await t.test('6. Undo & Redo buttons across multi-step button presses and disabled states', () => {
      const initial = `${RICH_FM}Alpha beta gamma.`;
      h.editor.setText(initial);
      openFormatRow(h);
      const undoBtn = h.findToolbarButton('Undo');
      const redoBtn = h.findToolbarButton('Redo');
      // A text from outside is itself a step of the history, so Undo can go back past it.
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, true);

      // Step 1: Bold 'beta'
      h.selectText('beta');
      h.clickToolbar('Bold');
      const step1 = h.editor.getText();
      assert.notEqual(step1, initial);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, true);

      // Step 2: Heading 2
      h.clickToolbar('Block type');
      h.clickDropdownItem('Heading 2');
      const step2 = h.editor.getText();
      assert.notEqual(step2, step1);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, true);

      // Step 3: Vernacular on 'gamma'
      h.selectText('gamma');
      h.clickToolbar('Vernacular writing system');
      const step3 = h.editor.getText();
      assert.notEqual(step3, step2);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, true);

      // Undo back to initial
      h.clickButton(undoBtn);
      assert.equal(h.editor.getText(), step2);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, false);

      h.clickButton(undoBtn);
      assert.equal(h.editor.getText(), step1);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, false);

      h.clickButton(undoBtn);
      assert.equal(h.editor.getText(), initial);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, false);

      // Redo forward to step 3
      h.clickButton(redoBtn);
      assert.equal(h.editor.getText(), step1);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, false);

      h.clickButton(redoBtn);
      assert.equal(h.editor.getText(), step2);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, false);

      h.clickButton(redoBtn);
      assert.equal(h.editor.getText(), step3);
      assert.equal(undoBtn.disabled, false);
      assert.equal(redoBtn.disabled, true);

      // Undo once then make a new edit -> redo clears
      h.clickButton(undoBtn);
      assert.equal(redoBtn.disabled, false);
      h.selectText('Alpha');
      h.clickToolbar('Italic');
      assert.equal(redoBtn.disabled, true);
      assert.equal(undoBtn.disabled, false);

      h.assertValidMarkdown('after multi-step undo/redo');
      assert.deepEqual(h.uncaughtErrors, []);
    });

    await t.test('7a. Pure EditorState weird-states × commands combinatorial invariant matrix', () => {
      const PARA_MD = 'Para [vanakkam]{.v} body.';
      const HEAD_MD = '## Head text';
      const LIST_MD = '- List item one\n- List item two';
      const NESTED_LIST_MD = '- Outer item\n  - Inner item\n- Second outer';
      const QUOTE_MD = '> Quote body text';
      const CODE_MD = '```js\nconst x = 1;\n```';
      const TABLE_MD = '| H1 | H2 |\n| --- | --- |\n| C1 | C2 |';
      const DIV_MD = '::: {field=discussion}\nInside div text.\n:::';
      const CROSS_HP_MD = '## Head text\n\nPara body.';
      const CROSS_PL_MD = 'Para body.\n\n- List item one\n- List item two';
      const GLOSS_MD = '```{.gloss}\n\\tx-ta  word\n\\mb-ta  word\n\\ge-en  gloss\n\\ft-en  \'\'\n```';
      const HR_MD = 'Before.\n\n---\n\nAfter.';
      const FM_ONLY_MD = '---\nfwmd: 1\nvernacular: ta\nanalysis: en\n---\n';
      const FM_BODY_MD = `${FM_ONLY_MD}\nBody line.`;

      const countNodes = (doc, typeName) => {
        let count = 0;
        doc.descendants((node) => {
          if (node.type.name === typeName) count++;
        });
        return count;
      };

      const findNodePos = (doc, typeName) => {
        let found = -1;
        doc.descendants((node, pos) => {
          if (found < 0 && node.type.name === typeName) {
            found = pos;
            return false;
          }
          return true;
        });
        return found;
      };

      const hasAncestor = (state, typeName) => {
        const { $from } = state.selection;
        for (let d = $from.depth; d >= 1; d--) {
          if ($from.node(d).type.name === typeName) return true;
        }
        return false;
      };

      const selAtMd = (parsed, state, mdFrom, mdTo = mdFrom) => {
        const r = parsed.sourceMap.mdRangeToPm(mdFrom, mdTo);
        const max = state.doc.content.size;
        const from = Math.max(0, Math.min(max, r.from));
        const to = Math.max(from, Math.min(max, r.to));
        if (from < to) {
          const $from = state.doc.resolve(from);
          const $to = state.doc.resolve(to);
          const sf = $from.parent.isTextblock ? from : Selection.near($from, 1).from;
          const st = $to.parent.isTextblock ? to : Selection.near($to, -1).to;
          return TextSelection.create(state.doc, sf, st);
        }
        return Selection.near(state.doc.resolve(from));
      };

      const weirdStates = [
        { name: 'empty-doc', md: '', makeSel: (_p, s) => Selection.atStart(s.doc) },
        { name: 'fm-only', md: FM_ONLY_MD, makeSel: (_p, s) => Selection.atEnd(s.doc) },
        { name: 'paragraph-start', md: PARA_MD, makeSel: (p, s) => selAtMd(p, s, 0) },
        {
          name: 'paragraph-middle',
          md: PARA_MD,
          makeSel: (p, s) => selAtMd(p, s, PARA_MD.indexOf('vanakkam') + 4),
        },
        { name: 'paragraph-end', md: PARA_MD, makeSel: (p, s) => selAtMd(p, s, PARA_MD.length) },
        {
          name: 'paragraph-selection',
          md: PARA_MD,
          makeSel: (p, s) => selAtMd(p, s, PARA_MD.indexOf('body'), PARA_MD.indexOf('body') + 4),
        },
        { name: 'heading-start', md: HEAD_MD, makeSel: (p, s) => selAtMd(p, s, HEAD_MD.indexOf('Head')) },
        {
          name: 'heading-middle',
          md: HEAD_MD,
          makeSel: (p, s) => selAtMd(p, s, HEAD_MD.indexOf('Head') + 4),
        },
        { name: 'heading-end', md: HEAD_MD, makeSel: (p, s) => selAtMd(p, s, HEAD_MD.length) },
        { name: 'list-start', md: LIST_MD, makeSel: (p, s) => selAtMd(p, s, LIST_MD.indexOf('List')) },
        {
          name: 'list-middle',
          md: LIST_MD,
          makeSel: (p, s) => selAtMd(p, s, LIST_MD.indexOf('List') + 5),
        },
        { name: 'list-end', md: LIST_MD, makeSel: (p, s) => selAtMd(p, s, LIST_MD.indexOf('one') + 3) },
        {
          name: 'nested-list-middle',
          md: NESTED_LIST_MD,
          makeSel: (p, s) => selAtMd(p, s, NESTED_LIST_MD.indexOf('Inner') + 3),
        },
        {
          name: 'blockquote-start',
          md: QUOTE_MD,
          makeSel: (p, s) => selAtMd(p, s, QUOTE_MD.indexOf('Quote')),
        },
        {
          name: 'blockquote-middle',
          md: QUOTE_MD,
          makeSel: (p, s) => selAtMd(p, s, QUOTE_MD.indexOf('Quote') + 6),
        },
        { name: 'blockquote-end', md: QUOTE_MD, makeSel: (p, s) => selAtMd(p, s, QUOTE_MD.length) },
        {
          name: 'codeblock-start',
          md: CODE_MD,
          makeSel: (p, s) => selAtMd(p, s, CODE_MD.indexOf('const')),
        },
        {
          name: 'codeblock-middle',
          md: CODE_MD,
          makeSel: (p, s) => selAtMd(p, s, CODE_MD.indexOf('const') + 6),
        },
        {
          name: 'codeblock-end',
          md: CODE_MD,
          makeSel: (p, s) => selAtMd(p, s, CODE_MD.indexOf('1;') + 2),
        },
        {
          name: 'tablecell-start',
          md: TABLE_MD,
          makeSel: (p, s) => selAtMd(p, s, TABLE_MD.indexOf('C1')),
        },
        {
          name: 'tablecell-middle',
          md: TABLE_MD,
          makeSel: (p, s) => selAtMd(p, s, TABLE_MD.indexOf('C1') + 1),
        },
        {
          name: 'tablecell-end',
          md: TABLE_MD,
          makeSel: (p, s) => selAtMd(p, s, TABLE_MD.indexOf('C1') + 2),
        },
        {
          name: 'fenced-div-start',
          md: DIV_MD,
          makeSel: (p, s) => selAtMd(p, s, DIV_MD.indexOf('Inside')),
        },
        {
          name: 'fenced-div-middle',
          md: DIV_MD,
          makeSel: (p, s) => selAtMd(p, s, DIV_MD.indexOf('Inside') + 7),
        },
        {
          name: 'fenced-div-end',
          md: DIV_MD,
          makeSel: (p, s) => selAtMd(p, s, DIV_MD.indexOf('text.') + 5),
        },
        {
          name: 'cross-block-heading-para',
          md: CROSS_HP_MD,
          makeSel: (p, s) => selAtMd(p, s, CROSS_HP_MD.indexOf('text'), CROSS_HP_MD.indexOf('body')),
        },
        {
          name: 'cross-block-para-list',
          md: CROSS_PL_MD,
          makeSel: (p, s) => selAtMd(p, s, CROSS_PL_MD.indexOf('body'), CROSS_PL_MD.indexOf('item')),
        },
        {
          name: 'cross-block-table-cells',
          md: TABLE_MD,
          makeSel: (p, s) => selAtMd(p, s, TABLE_MD.indexOf('C1'), TABLE_MD.indexOf('C2') + 2),
        },
        {
          name: 'nodesel-gloss',
          md: GLOSS_MD,
          makeSel: (_p, s) => NodeSelection.create(s.doc, findNodePos(s.doc, 'gloss_block')),
        },
        {
          name: 'nodesel-hr',
          md: HR_MD,
          makeSel: (_p, s) => NodeSelection.create(s.doc, findNodePos(s.doc, 'horizontal_rule')),
        },
        {
          name: 'nodesel-frontmatter',
          md: FM_BODY_MD,
          makeSel: (_p, s) => NodeSelection.create(s.doc, findNodePos(s.doc, 'front_matter')),
        },
      ];

      const commands = [
        { name: 'toggleBold', cmd: toggleBold() },
        { name: 'toggleItalic', cmd: toggleItalic() },
        { name: 'toggleStrike', cmd: toggleStrike() },
        { name: 'toggleCode', cmd: toggleCode() },
        { name: 'setParagraph', cmd: setParagraph() },
        { name: 'setHeading(1)', cmd: setHeading(1) },
        { name: 'setHeading(2)', cmd: setHeading(2) },
        { name: 'setHeading(3)', cmd: setHeading(3) },
        { name: 'setHeading(4)', cmd: setHeading(4) },
        { name: 'toggleBlockquote', cmd: toggleBlockquote() },
        { name: 'toggleCodeBlock', cmd: toggleCodeBlock() },
        { name: 'toggleBulletList', cmd: toggleBulletList() },
        { name: 'toggleOrderedList', cmd: toggleOrderedList() },
        { name: 'insertHorizontalRule', cmd: insertHorizontalRule() },
        { name: 'toggleWritingSystem(v)', cmd: toggleWritingSystem({ via: 'v' }) },
        { name: 'toggleWritingSystem(a)', cmd: toggleWritingSystem({ via: 'a' }) },
        { name: 'toggleWritingSystem(lang:fr)', cmd: toggleWritingSystem({ lang: 'fr' }) },
        { name: 'exitWritingSystem', cmd: exitWritingSystem() },
        { name: 'insertTable(3,3)', cmd: insertTable(3, 3) },
        { name: 'addRowAfter', cmd: addRowAfter },
        { name: 'deleteRow', cmd: deleteRow },
        { name: 'addColumnAfter', cmd: addColumnAfter },
        { name: 'deleteColumn', cmd: deleteColumn },
        { name: 'deleteTable', cmd: deleteTable },
        { name: 'insertGlossExample', cmd: insertGlossExample() },
        { name: 'insertExampleGroup', cmd: insertExampleGroup() },
        { name: 'insertLanguageSection', cmd: insertLanguageSection({ via: 'v' }) },
      ];

      const tableOps = new Set(['addRowAfter', 'deleteRow', 'addColumnAfter', 'deleteColumn', 'deleteTable']);
      const inlineMarkOps = new Map([
        ['toggleBold', fwmdSchema.marks.strong],
        ['toggleItalic', fwmdSchema.marks.em],
        ['toggleStrike', fwmdSchema.marks.strike],
        ['toggleCode', fwmdSchema.marks.code],
      ]);

      let checks = 0;
      const parsedCache = new Map();

      for (const st of weirdStates) {
        let parsed = parsedCache.get(st.md);
        if (!parsed) {
          parsed = parseFwmd(st.md);
          assert.equal(parsed.ok, true, `Initial parse failed for ${st.name}`);
          parsedCache.set(st.md, parsed);
        }
        let baseState = createFwmdEditorState(parsed.doc);
        baseState = baseState.apply(baseState.tr.setSelection(st.makeSel(parsed, baseState)));

        if (st.name === 'nodesel-gloss') {
          assert.equal(baseState.selection.node?.type.name, 'gloss_block');
        } else if (st.name === 'nodesel-hr') {
          assert.equal(baseState.selection.node?.type.name, 'horizontal_rule');
        } else if (st.name === 'nodesel-frontmatter') {
          assert.equal(baseState.selection.node?.type.name, 'front_matter');
        }

        const inTable = isInTable(baseState);
        const baseSerialized = serializeFwmd(baseState.doc, parsed);
        assert.equal(parseFwmd(baseSerialized.markdown).ok, true, `Base round-trip failed for ${st.name}`);

        for (const { name: cname, cmd } of commands) {
          let nextState = baseState;
          const ok = cmd(baseState, (tr) => {
            nextState = baseState.apply(tr);
          });
          nextState.doc.check();
          const docChanged = nextState.doc !== baseState.doc;
          let md = baseSerialized.markdown;

          if (docChanged) {
            const ser = serializeFwmd(nextState.doc, parsed);
            md = ser.markdown;
            const reparsed = parseFwmd(md);
            assert.equal(
              reparsed.ok,
              true,
              `Invalid markdown after ${st.name} × ${cname}: ${reparsed.ok ? '' : reparsed.message}\n${md}`,
            );
          }

          // Concrete expected mutation invariants
          if (tableOps.has(cname)) {
            if (!inTable) {
              assert.equal(ok, false, `${st.name} × ${cname} should be disabled outside table`);
              assert.equal(docChanged, false, `${st.name} × ${cname} should not mutate outside table`);
            } else {
              assert.equal(ok, true, `${st.name} × ${cname} should succeed inside table`);
              assert.equal(docChanged, true, `${st.name} × ${cname} should mutate inside table`);
              if (cname === 'addRowAfter') {
                assert.equal(countNodes(nextState.doc, 'table_row'), countNodes(baseState.doc, 'table_row') + 1);
              } else if (cname === 'deleteRow') {
                assert.equal(countNodes(nextState.doc, 'table_row'), countNodes(baseState.doc, 'table_row') - 1);
              } else if (cname === 'addColumnAfter') {
                const beforeCells = countNodes(baseState.doc, 'table_cell') + countNodes(baseState.doc, 'table_header');
                const afterCells = countNodes(nextState.doc, 'table_cell') + countNodes(nextState.doc, 'table_header');
                assert.equal(afterCells, beforeCells + countNodes(baseState.doc, 'table_row'));
              } else if (cname === 'deleteColumn') {
                const beforeCells = countNodes(baseState.doc, 'table_cell') + countNodes(baseState.doc, 'table_header');
                const afterCells = countNodes(nextState.doc, 'table_cell') + countNodes(nextState.doc, 'table_header');
                assert.equal(afterCells, beforeCells - countNodes(baseState.doc, 'table_row'));
              } else if (cname === 'deleteTable') {
                assert.equal(countNodes(nextState.doc, 'table'), 0);
              }
            }
          }

          if (inlineMarkOps.has(cname)) {
            const markType = inlineMarkOps.get(cname);
            if (st.name === 'paragraph-selection' || st.name === 'cross-block-heading-para') {
              assert.equal(ok, true, `${st.name} × ${cname} should apply`);
              assert.equal(docChanged, true, `${st.name} × ${cname} should mutate selection`);
              assert.equal(isMarkActive(nextState, markType), true, `${st.name} × ${cname} mark should be active`);
            } else if (st.name.startsWith('codeblock-') || st.name.startsWith('nodesel-')) {
              assert.equal(ok, false, `${st.name} × ${cname} should be disallowed`);
              assert.equal(docChanged, false);
            }
          }

          if (st.name === 'paragraph-selection') {
            if (cname === 'toggleWritingSystem(v)') {
              assert.equal(ok, true);
              assert.match(md, /\[body\]\{\.v\}/);
            } else if (cname === 'toggleWritingSystem(a)') {
              assert.equal(ok, true);
              assert.match(md, /\[body\]\{\.a\}/);
            } else if (cname === 'toggleWritingSystem(lang:fr)') {
              assert.equal(ok, true);
              assert.match(md, /\[body\]\{lang=fr\}/);
            }
          } else if (st.name.startsWith('nodesel-') && cname.startsWith('toggleWritingSystem')) {
            assert.equal(ok, false);
            assert.equal(docChanged, false);
          }

          if (cname === 'exitWritingSystem') {
            if (st.name === 'paragraph-middle') {
              assert.equal(ok, true);
              assert.equal(getActiveWritingSystemFromState(nextState), null);
            } else if (st.name === 'empty-doc') {
              assert.equal(ok, false);
              assert.equal(docChanged, false);
            }
          }

          if (
            (st.name === 'paragraph-start' || st.name === 'paragraph-middle' || st.name === 'paragraph-end') &&
            cname.startsWith('setHeading(')
          ) {
            const lvl = cname.match(/\d/)?.[0];
            assert.equal(ok, true);
            assert.equal(getActiveBlockType(nextState), `heading${lvl}`);
          }
          if (st.name.startsWith('heading-') && cname === 'setParagraph') {
            assert.equal(ok, true);
            assert.equal(getActiveBlockType(nextState), 'paragraph');
          }
          if (st.name.startsWith('codeblock-') && (cname === 'setParagraph' || cname === 'toggleCodeBlock')) {
            assert.equal(ok, true);
            assert.equal(getActiveBlockType(nextState), 'paragraph');
          }
          if (st.name.startsWith('blockquote-') && cname === 'toggleBlockquote') {
            assert.equal(ok, true);
            assert.equal(hasAncestor(nextState, 'blockquote'), false);
          }
          if (st.name.startsWith('list-')) {
            if (cname === 'toggleBulletList') {
              assert.equal(ok, true);
              assert.equal(hasAncestor(nextState, 'bullet_list'), false);
            } else if (cname === 'toggleOrderedList') {
              assert.equal(ok, true);
              assert.equal(hasAncestor(nextState, 'ordered_list'), true);
            }
          }

          if (cname === 'insertTable(3,3)') {
            assert.equal(ok, true);
            assert.equal(docChanged, true);
            assert.equal(countNodes(nextState.doc, 'table'), countNodes(baseState.doc, 'table') + 1);
          } else if (cname === 'insertHorizontalRule') {
            assert.equal(ok, true);
            assert.equal(docChanged, true);
            assert.ok(countNodes(nextState.doc, 'horizontal_rule') >= 1);
          } else if (cname === 'insertGlossExample') {
            assert.equal(ok, true);
            assert.equal(docChanged, true);
            assert.equal(countNodes(nextState.doc, 'gloss_block'), countNodes(baseState.doc, 'gloss_block') + 1);
            if (st.name === 'fm-only' || st.name === 'nodesel-frontmatter') {
              assert.match(md, /\\tx-ta\s+word/);
              assert.match(md, /\\ge-en\s+gloss/);
            }
          } else if (cname === 'insertExampleGroup') {
            assert.equal(ok, true);
            assert.equal(docChanged, true);
            assert.equal(countNodes(nextState.doc, 'gloss_block'), countNodes(baseState.doc, 'gloss_block') + 1);
            assert.equal(countNodes(nextState.doc, 'fenced_div'), countNodes(baseState.doc, 'fenced_div') + 1);
          } else if (cname === 'insertLanguageSection') {
            assert.equal(ok, true);
            assert.equal(docChanged, true);
            assert.equal(countNodes(nextState.doc, 'fenced_div'), countNodes(baseState.doc, 'fenced_div') + 1);
          }

          checks++;
        }
      }

      assert.ok(weirdStates.length >= 29, `Expected >=29 states, got ${weirdStates.length}`);
      assert.ok(commands.length >= 20, `Expected >=20 commands, got ${commands.length}`);
      assert.equal(checks, weirdStates.length * commands.length);
    });

    await t.test('7b. Live DOM toolbar & dropdown press sweep across 6 representative weird states', () => {
      const PARA_MD = 'Para [vanakkam]{.v} body.';
      const HEAD_MD = '## Head text';
      const TABLE_MD = '| H1 | H2 |\n| --- | --- |\n| C1 | C2 |';
      const GLOSS_MD = '```{.gloss}\n\\tx-ta  word\n\\mb-ta  word\n\\ge-en  gloss\n\\ft-en  \'\'\n```';
      const FM_BODY_MD = '---\nfwmd: 1\nvernacular: ta\nanalysis: en\n---\n\nBody line.';

      // A click on its frame selects a block; a jump does not. jsdom has no layout: it is told what is under it.
      const clickOn = (selector) => () => {
        const block = h.container.querySelector(selector);
        h.document.elementFromPoint = () => block;
        for (const type of ['mousedown', 'mouseup']) {
          block.dispatchEvent(new h.window.MouseEvent(type, { bubbles: true, button: 0 }));
        }
      };

      const resetAndOpen = (md, selectFn) => {
        h.editor.setText(md);
        selectFn();
        openFormatRow(h);
        // Re-query live DOM after every setText — never reuse detached nodes
        assert.equal(h.container.querySelector('.fwmd-toolbar-format-row')?.hidden, false);
        assert.equal(h.document.querySelector('.fwmd-dropdown')?.hidden, true);
      };

      // 1. empty-doc: Gloss insert + Undo/Redo + Table insert
      resetAndOpen('', () => h.editor.revealRange(0, 0));
      h.clickToolbar('Insert interlinear gloss');
      assert.match(h.editor.getText(), /\\tx\s+word/);
      assert.equal(h.findToolbarButton('Undo').disabled, false);
      h.assertValidMarkdown('7b empty-doc gloss');
      h.clickToolbar('Undo');
      assert.equal(h.editor.getText(), '');
      assert.equal(h.findToolbarButton('Redo').disabled, false);
      h.clickToolbar('Redo');
      assert.match(h.editor.getText(), /\\tx\s+word/);
      h.clickToolbar('Table');
      h.clickDropdownItem('Insert 3×3 table');
      assert.equal(h.container.querySelectorAll('table tr').length, 3);
      assert.equal(isBtnActive(h.findToolbarButton('Table')), true);
      h.assertValidMarkdown('7b empty-doc table');

      // 2. paragraph-middle (inside [vanakkam]{.v}): WS active -> Plain -> Blockquote -> Block H2
      resetAndOpen(PARA_MD, () => h.setCursorAt('vanakkam', 4));
      assert.equal(h.editor.getActiveWritingSystem()?.via, 'v');
      assert.equal(isBtnActive(h.findToolbarButton('Vernacular writing system')), true);
      h.clickToolbar('Exit writing-system span');
      assert.equal(h.editor.getActiveWritingSystem(), null);
      h.clickToolbar('Blockquote');
      assert.match(h.editor.getText(), /^> Para \[vanakkam\]\{\.v\} body\./m);
      assert.equal(isBtnActive(h.findToolbarButton('Blockquote')), true);
      h.clickToolbar('Block type');
      h.clickDropdownItem('Heading 2');
      assert.equal(h.findToolbarButton('Block type').textContent, 'H2 ▾');
      assert.match(h.editor.getText(), /## Para \[vanakkam\]\{\.v\} body\./);
      h.assertValidMarkdown('7b paragraph-middle');

      // 3. heading-selection: Bold, LinkPopover Apply + Undo/Redo, Heading 1 via Block dropdown
      resetAndOpen(HEAD_MD, () => h.selectText('Head'));
      h.clickToolbar('Bold');
      assert.match(h.editor.getText(), /^## \*\*Head\*\* text$/);
      assert.equal(isBtnActive(h.findToolbarButton('Bold')), true);
      h.clickToolbar('Link');
      const pop = h.document.querySelector('.fwmd-link-popover');
      assert.ok(pop, 'LinkPopover should open on heading selection');
      h.typeIn(pop.querySelector('.fwmd-link-input'), 'https://example.test');
      h.clickButton(pop.querySelector('.is-primary'));
      sameNode(h.document.querySelector('.fwmd-link-popover'), null);
      assert.match(h.editor.getText(), /\[\*\*Head\*\*\]\(https:\/\/example\.test\)/);
      const afterLink = h.editor.getText();
      h.clickToolbar('Undo');
      assert.equal(h.editor.getText(), '## **Head** text');
      h.clickToolbar('Redo');
      assert.equal(h.editor.getText(), afterLink);
      h.clickToolbar('Block type');
      h.clickDropdownItem('Heading 1');
      assert.equal(h.findToolbarButton('Block type').textContent, 'H1 ▾');
      assert.match(h.editor.getText(), /^# \[\*\*Head\*\*\]\(https:\/\/example\.test\) text$/);
      h.assertValidMarkdown('7b heading-selection');

      // 4. tablecell-middle: + Row below, + Col right, Delete table
      resetAndOpen(TABLE_MD, () => h.setCursorAt('C1', 1));
      assert.equal(isBtnActive(h.findToolbarButton('Table')), true);
      h.clickToolbar('Table');
      h.clickDropdownItem('+ Row below');
      assert.equal(h.container.querySelectorAll('table tr').length, 3);
      h.clickToolbar('Table');
      h.clickDropdownItem('+ Col right');
      assert.equal(h.container.querySelectorAll('table tr:first-child > *').length, 3);
      h.clickToolbar('Table');
      h.clickDropdownItem('Delete table');
      assert.equal(h.container.querySelectorAll('table').length, 0);
      assert.equal(isBtnActive(h.findToolbarButton('Table')), false);
      h.assertValidMarkdown('7b tablecell-middle');

      // 5. nodesel-gloss: NodeSelection preserved, Bold no-op, Insert gloss + Undo/Redo
      resetAndOpen(GLOSS_MD, clickOn('.fwmd-gloss'));
      assert.ok(
        h.container.querySelector('.fwmd-gloss.ProseMirror-selectednode'),
        'nodesel-gloss should select gloss_block node',
      );
      h.clickToolbar('Bold');
      assert.equal(h.editor.getText(), GLOSS_MD);
      h.clickToolbar('Insert interlinear gloss');
      assert.equal(h.container.querySelectorAll('.fwmd-gloss').length, 2);
      h.clickToolbar('Undo');
      assert.equal(h.container.querySelectorAll('.fwmd-gloss').length, 1);
      h.clickToolbar('Redo');
      assert.equal(h.container.querySelectorAll('.fwmd-gloss').length, 2);
      h.assertValidMarkdown('7b nodesel-gloss');

      // 6. reveal-frontmatter: a jump selects no block; WS dropdown no-op, Section Example group + Undo/Redo
      resetAndOpen(FM_BODY_MD, () => h.editor.revealRange(0, 0));
      sameNode(h.container.querySelector('.ProseMirror-selectednode'), null);
      h.clickToolbar('Writing system');
      h.clickDropdownItem(/^ta|^Vernacular|^Tamil|^French/);
      assert.equal(h.editor.getText(), FM_BODY_MD);
      h.clickToolbar('Section');
      h.clickDropdownItem('Example group (:::)');
      assert.match(h.editor.getText(), /:::\s*\{\.example\}/);
      assert.match(h.editor.getText(), /\\tx-ta\s+word/);
      h.clickToolbar('Undo');
      assert.equal(h.editor.getText(), FM_BODY_MD);
      h.clickToolbar('Redo');
      assert.match(h.editor.getText(), /:::\s*\{\.example\}/);
      h.assertValidMarkdown('7b reveal-frontmatter');

      sameNode(h.document.querySelector('.fwmd-link-popover'), null);
      assert.equal(h.document.querySelector('.fwmd-dropdown')?.hidden, true);
      assert.deepEqual(h.errors, []);
      assert.deepEqual(h.uncaughtErrors, []);
    });
  } finally {
    h.destroy();
  }
});

test('8a. Toolbar variant: compact', () => {
  const compact = mountTestEditor(`${RICH_FM}Make Compact text.`, { toolbar: 'compact' });
  try {
    assert.ok(compact.container.querySelector('.fwmd-toolbar.is-compact'));
    assert.ok(compact.findToolbarButton('Formatting options'));
    assert.ok(compact.findToolbarButton('Vernacular writing system'));
    assert.ok(compact.findToolbarButton('Analysis writing system'));
    assert.ok(compact.findToolbarButton('Writing system'));
    assert.ok(compact.findToolbarButton('Insert interlinear gloss'));
    assert.ok(compact.findToolbarButton('Undo'));
    assert.ok(compact.findToolbarButton('Redo'));

    assert.equal(compact.findToolbarButton('Block type'), undefined);
    assert.equal(compact.findToolbarButton('Table'), undefined);
    assert.equal(compact.findToolbarButton('Section'), undefined);
    assert.equal(compact.findToolbarButton('Document settings'), undefined);

    openFormatRow(compact);
    assert.ok(compact.findToolbarButton('Bold'));
    assert.ok(compact.findToolbarButton('Italic'));
    assert.ok(compact.findToolbarButton('Strikethrough'));
    assert.ok(compact.findToolbarButton('Inline code'));
    assert.ok(compact.findToolbarButton('Link'));
    assert.ok(compact.findToolbarButton('Bullet list'));
    assert.equal(compact.findToolbarButton('Numbered list'), undefined);
    assert.equal(compact.findToolbarButton('Blockquote'), undefined);
    assert.equal(compact.findToolbarButton('Insert divider'), undefined);
    assert.equal(compact.findToolbarButton('Exit writing-system span'), undefined);

    compact.selectText('Compact');
    compact.clickToolbar('Bold');
    assert.match(compact.editor.getText(), /\*\*Compact\*\*/);
    compact.assertValidMarkdown('compact bold');
    assert.deepEqual(compact.uncaughtErrors, []);
  } finally {
    compact.destroy();
  }
});

test('8b. Toolbar variant: none', () => {
  const none = mountTestEditor('Plain none mode.', { toolbar: 'none' });
  try {
    sameNode(none.container.querySelector('.fwmd-toolbar'), null);
    assert.ok(none.pmEl());
    none.selectText('none');
    none.pressKey(none.pmEl(), 'b', { ctrlKey: true });
    assert.match(none.editor.getText(), /\*\*none\*\*/);
    none.assertValidMarkdown('none mode shortcut');
    assert.deepEqual(none.uncaughtErrors, []);
  } finally {
    none.destroy();
  }
});

test('8c. Read-only guard: initial editable: false', () => {
  const roText = `${RICH_FM}Read only words.`;
  const ro = mountTestEditor(roText, { editable: false });
  try {
    const tb = ro.container.querySelector('.fwmd-toolbar');
    assert.ok(tb);
    assert.equal(tb.hidden, true);
    assert.equal(ro.container.querySelector('.fwmd-editor.fwmd-readonly') !== null, true);

    ro.selectText('words');
    ro.pressKey(ro.pmEl(), 'b', { ctrlKey: true });
    ro.pressKey(ro.pmEl(), 'i', { ctrlKey: true });
    ro.pressKey(ro.pmEl(), 'g', { ctrlKey: true, shiftKey: true });
    ro.clickToolbar('Bold');
    ro.clickToolbar('Italic');
    ro.clickToolbar('Vernacular writing system');
    ro.clickToolbar('Insert interlinear gloss');

    assert.equal(ro.editor.getText(), roText);
    assert.equal(ro.changes.length, 0);
    assert.deepEqual(ro.uncaughtErrors, []);
  } finally {
    ro.destroy();
  }
});

test('8d. Read-only guard: dynamic setEditable(false) -> setEditable(true)', () => {
  const dynText = `${RICH_FM}Dynamic words.`;
  const dyn = mountTestEditor(dynText, { editable: true, controls: 'more' });
  try {
    const tb = dyn.container.querySelector('.fwmd-toolbar');
    assert.equal(tb.hidden, false);

    // Open a dropdown & format row first, then lock read-only
    openFormatRow(dyn);
    dyn.clickToolbar('Block type');
    assert.equal(dyn.document.querySelector('.fwmd-dropdown').hidden, false);

    dyn.editor.setEditable(false);
    assert.equal(tb.hidden, true);
    assert.equal(dyn.document.querySelector('.fwmd-dropdown').hidden, true);

    dyn.selectText('words');
    dyn.pressKey(dyn.pmEl(), 'b', { ctrlKey: true });
    dyn.clickToolbar('Bold');
    dyn.clickToolbar('Insert interlinear gloss');
    assert.equal(dyn.editor.getText(), dynText);
    assert.equal(dyn.changes.length, 0);

    // Re-enable editing
    dyn.editor.setEditable(true);
    assert.equal(tb.hidden, false);
    dyn.selectText('words');
    dyn.clickToolbar('Bold');
    assert.match(dyn.editor.getText(), /\*\*words\*\*/);
    assert.ok(dyn.changes.length >= 1);
    dyn.assertValidMarkdown('after re-enabling editable');
    assert.deepEqual(dyn.uncaughtErrors, []);
  } finally {
    dyn.destroy();
  }
});
