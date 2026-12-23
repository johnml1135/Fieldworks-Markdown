import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { TextSelection } from 'prosemirror-state';
import {
  addColumnAfter,
  addRowAfter,
  createFwmdEditorState,
  createWsResolver,
  deleteColumn,
  deleteRow,
  deleteTable,
  getAvailableWritingSystems,
  highlightFwmd,
  highlightGlossBody,
  highlightYaml,
  parseFwmd,
  parseGlossTiers,
  renderHoverContent,
  serializeFwmd,
} from '../dist/index.js';
import { mountTestEditor } from './_dom-harness.mjs';
import { sameNode } from './_same-node.mjs';

function stripHighlightTags(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function assertHighlightParity(fn, input, label) {
  const html = fn(input);
  assert.equal(stripHighlightTags(html), input, `Highlight parity mismatch for ${label}`);
  // Only our own <span class="fwmd-syn-..."> and </span> tags are allowed in highlighted HTML.
  const withoutAllowedSpans = html
    .replace(/<span class="fwmd-syn-[a-z-]+">/g, '')
    .replace(/<\/span>/g, '');
  assert.equal(
    /[<>]/.test(withoutAllowedSpans),
    false,
    `Unescaped angle brackets found in highlight output for ${label}: ${withoutAllowedSpans}`,
  );
  return html;
}

const NON_CONFLICT_CASES = [
  // 1. Malformed YAML front matter
  { name: 'yaml-unclosed', input: '---\nfwmd: 1\nvernacular: ta' },
  { name: 'yaml-empty-adjacent', input: '---\n---' },
  { name: 'yaml-empty-blank', input: '---\n\n---' },
  {
    name: 'yaml-invalid-indent-colons',
    input: '---\n  bad: indent\nfoo: bar: baz\n: missing\n---\n\nBody',
  },
  {
    name: 'yaml-duplicate-keys',
    input: '---\nfwmd: 1\nvernacular: ta\nvernacular: en\n---\n\nBody',
  },
  { name: 'yaml-bom-crlf', input: '\uFEFF---\r\nfwmd: 1\r\n---\r\n\r\nBody\r\n' },
  {
    name: 'yaml-multi-record',
    input: '---\nfwmd: 1\n---\n---\nvernacular: ta\n---\n\nBody',
  },
  {
    name: 'yaml-non-string-values',
    input: '---\nfwmd: 1\nvernacular: 123\nwriting-systems: null\n---\n\n[hi]{.v}',
  },

  // 2. Malformed & extreme fenced divs
  { name: 'div-unclosed', input: '::: {field=title}\nHello' },
  { name: 'div-stray-close', input: ':::\n\nHello' },
  { name: 'div-empty', input: '::: {field=description}\n:::' },
  {
    name: 'div-4-level-nested',
    input: ':::::: {.a}\n\n::::: {.b}\n\n:::: {.c}\n\n::: {.d}\nDeep\n:::\n\n::::\n\n:::::\n\n::::::',
  },
  { name: 'div-malformed-attrs', input: '::: {lang= bad==attr ??? .123}\nText\n:::' },
  {
    name: 'div-table-gloss-list',
    input: [
      '::: {.example}',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```{.gloss}',
      '\\tx  a',
      '\\mb  a',
      '\\ge  b',
      '```',
      '',
      '- item 1',
      '- item 2',
      '',
      ':::',
    ].join('\n'),
  },

  // 3. Malformed code fences & gloss blocks
  { name: 'fence-unclosed-gloss', input: '```{.gloss}\n\\tx  a' },
  { name: 'gloss-empty', input: '```{.gloss}\n```' },
  { name: 'gloss-missing-mb', input: '```{.gloss}\n\\tx  kata\n\\ge  word\n```' },
  { name: 'gloss-mismatched-words', input: '```{.gloss}\n\\tx  one two\n\\mb  one\n\\ge  one\n```' },
  { name: 'gloss-unknown-tier', input: '```{.gloss}\n\\tx  one\n\\zz  mystery\n```' },
  {
    name: 'gloss-stray-tabs-spaces',
    input: '```{.gloss}\n\\tx\tword1   word2   \n\\mb\tword1\tword2\t\n\\ge\tgloss1\tgloss2   \n```',
  },
  {
    name: 'gloss-20-words',
    input: [
      '```{.gloss}',
      `\\tx  ${Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')}`,
      `\\mb  ${Array.from({ length: 20 }, (_, i) => `m${i}`).join(' ')}`,
      `\\ge  ${Array.from({ length: 20 }, (_, i) => `g${i}`).join(' ')}`,
      '```',
    ].join('\n'),
  },
  {
    name: 'gloss-rtl-empty-cells',
    input: [
      '---',
      'fwmd: 1',
      'vernacular: ar',
      'analysis: en',
      '---',
      '',
      '```{.gloss}',
      '\\tx-ar  كلمة  بيت',
      '\\mb-ar  كلمة  بيت',
      '\\ge-en  word  house',
      '\\ft-ar  ',
      '```',
    ].join('\n'),
  },

  // 4. Malformed tables
  {
    name: 'table-ragged',
    input: '| H1 | H2 | H3 |\n| --- | --- | --- |\n| a |\n| c1 | c2 | c3 | c4 | c5 |',
  },
  {
    name: 'table-empty-cells',
    input: '| | | |\n| --- | --- | --- |\n| | | |',
  },
  {
    name: 'table-escaped-backtick-pipes',
    input: '| A \\| B | `x|y` |\n| --- | --- |\n| c\\|d | `p|q` |',
  },

  // 5. Conflict-like but valid markdown
  { name: 'setext-h1-equals', input: 'Title\n=======' },
  {
    name: 'conflict-in-code-fence',
    input: '```\n<<<<<<< HEAD\nfoo\n=======\nbar\n>>>>>>> branch\n```',
  },
  {
    name: 'conflict-in-tilde-fence',
    input: '~~~\n<<<<<<< HEAD\nfoo\n=======\nbar\n>>>>>>> branch\n~~~',
  },

  // 6. Extreme / hostile inputs
  { name: 'empty', input: '' },
  { name: 'whitespace-only', input: '   \n\n  ' },
  { name: 'lone-bom', input: '\uFEFF' },
  { name: '40-blank-lines', input: '\n'.repeat(40) },
  { name: 'unclosed-span', input: 'Hello [span]{.v world' },
  { name: 'nested-brackets', input: '[[a]{.v}]{.a}' },
  {
    name: 'xss-html-body',
    input:
      '<script>alert(1)</script><img src=x onerror=alert(1)>\n\nHello <img src=x onerror=alert(2)> [click](javascript:alert(1))',
  },
  {
    name: 'xss-gloss-cells',
    input:
      '```{.gloss}\n\\tx  <script>alert(1)</script>\n\\mb  <img src=x onerror=alert(1)>\n\\ge  xss\n```',
  },
  { name: 'mixed-eol', input: '# Heading\r\n\nParagraph 1\r\nParagraph 2\n\r\n- item\r\n' },
  { name: 'null-control-chars', input: 'Hello\x00\x01\x07\x1fWorld' },
];

test('1. Malformed YAML front matter parsing, serializer, WS resolver & Meta drawer', () => {
  // Non-string values must not crash resolver or getAvailableWritingSystems
  const nonStrSrc = '---\nfwmd: 1\nvernacular: 123\nwriting-systems: null\n---\n\n[hi]{.v}';
  const parsedNonStr = parseFwmd(nonStrSrc);
  assert.equal(parsedNonStr.ok, true);
  if (!parsedNonStr.ok) return;

  const resolver = createWsResolver(parsedNonStr.meta);
  assert.equal(resolver.defaults.vernacular, '123');
  assert.equal(resolver.defaults.analysis, undefined);
  assert.deepEqual(getAvailableWritingSystems(parsedNonStr.meta), [{ tag: '123', via: 'v' }]);
  assert.equal(serializeFwmd(parsedNonStr.doc, parsedNonStr).markdown, nonStrSrc);

  // BOM + CRLF round-trips BOM and CRLF cleanly
  const bomCrlf = '\uFEFF---\r\nfwmd: 1\r\n---\r\n\r\nBody\r\n';
  const parsedBom = parseFwmd(bomCrlf);
  assert.equal(parsedBom.ok, true);
  if (!parsedBom.ok) return;
  assert.equal(parsedBom.hasBom, true);
  assert.equal(parsedBom.eol, '\r\n');
  assert.equal(serializeFwmd(parsedBom.doc, parsedBom).markdown, bomCrlf);

  // Meta drawer handles non-string & invalid YAML edits without throwing
  const ed = mountTestEditor(nonStrSrc);
  try {
    ed.clickToolbar('Document metadata');
    const drawer = ed.container.querySelector('.fwmd-toolbar-meta-drawer');
    const metaInput = ed.container.querySelector('.fwmd-meta-textarea');
    assert.ok(drawer && metaInput);
    assert.equal(drawer.hidden, false);

    ed.typeIn(metaInput, '---\n  bad: indent\nfoo: bar: baz\nvernacular: 123\nwriting-systems: null\n---');
    assert.equal(ed.uncaughtErrors.length, 0);
    ed.assertValidMarkdown('meta-invalid-yaml');

    ed.typeIn(metaInput, '---\nfwmd: 1\nvernacular: ta\nanalysis: en\n---');
    assert.ok(ed.container.querySelector('.fwmd-meta-summary')?.textContent?.includes('ta'));
    ed.assertValidMarkdown('meta-recovered');
  } finally {
    ed.destroy();
  }
});

test('2 & 3. Malformed gloss blocks mount in raw fallback and recover to grid mode on edit', () => {
  const invalidCases = [
    { name: 'empty', raw: '' },
    { name: 'missing-mb', raw: '\\tx  kata\n\\ge  word' },
    { name: 'mismatched-words', raw: '\\tx  one two\n\\mb  one\n\\ge  one' },
    { name: 'unknown-tier', raw: '\\tx  one\n\\zz  mystery' },
    { name: 'bad-line', raw: 'plain text without tier' },
  ];

  for (const c of invalidCases) {
    const parsed = parseGlossTiers(c.raw);
    assert.equal(parsed.ok, false, `Expected parseGlossTiers to reject ${c.name}`);
  }

  // Mount missing-\mb gloss in editor -> verify .is-invalid + note -> fix via raw textarea -> grid mode!
  const ed = mountTestEditor('```{.gloss}\n\\tx  kata\n\\ge  word\n```');
  try {
    const glossEl = ed.container.querySelector('.fwmd-gloss');
    assert.ok(glossEl, 'Expected GlossNodeView DOM');
    assert.equal(glossEl.classList.contains('is-invalid'), true);
    assert.equal(glossEl.classList.contains('is-raw'), true);

    const note = glossEl.querySelector('.fwmd-gloss-invalid-note');
    assert.ok(note && note.textContent.length > 0);

    const rawTa = glossEl.querySelector('.fwmd-gloss-raw');
    assert.ok(rawTa, 'Expected raw fallback textarea');

    // Edit raw textarea into valid gloss -> .is-invalid clears & Grid toggle appears -> click Grid -> grid view renders!
    ed.typeIn(rawTa, '\\tx  kata\n\\mb  kata\n\\ge  word');
    assert.equal(glossEl.classList.contains('is-invalid'), false, 'Expected .is-invalid cleared');
    sameNode(glossEl.querySelector('.fwmd-gloss-invalid-note'), null);
    const toggleBtn = glossEl.querySelector('.fwmd-gloss-raw-toggle');
    assert.ok(toggleBtn && toggleBtn.hidden === false && toggleBtn.textContent === 'Grid');
    ed.clickButton(toggleBtn);
    assert.equal(glossEl.classList.contains('is-raw'), false, 'Expected .is-raw cleared');
    assert.ok(glossEl.querySelector('.fwmd-flex-wrap'), 'Expected grid view rendered');
    assert.equal(ed.uncaughtErrors.length, 0);
    ed.assertValidMarkdown('gloss-recovered');
  } finally {
    ed.destroy();
  }
});

test('3b. Valid 20-word gloss and RTL gloss with empty free tier render cleanly', () => {
  const twentyWords = [
    `\\tx  ${Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')}`,
    `\\mb  ${Array.from({ length: 20 }, (_, i) => `m${i}`).join(' ')}`,
    `\\ge  ${Array.from({ length: 20 }, (_, i) => `g${i}`).join(' ')}`,
  ].join('\n');
  const m20 = parseGlossTiers(twentyWords);
  assert.equal(m20.ok, true);
  if (m20.ok) assert.equal(m20.words.length, 20);

  const rtlGloss = '\\tx-ar  كلمة  بيت\n\\mb-ar  كلمة  بيت\n\\ge-en  word  house\n\\ft-ar  ';
  const mRtl = parseGlossTiers(rtlGloss, { vernacular: 'ar', analysis: 'en' });
  assert.equal(mRtl.ok, true);
  if (mRtl.ok) {
    assert.equal(mRtl.words.length, 2);
    assert.equal(mRtl.freeTiers[0].text, '');
  }

  const ed = mountTestEditor(
    '---\nfwmd: 1\nvernacular: ar\nanalysis: en\n---\n\n```{.gloss}\n' + rtlGloss + '\n```',
  );
  try {
    const glossEl = ed.container.querySelector('.fwmd-gloss');
    assert.ok(glossEl);
    assert.equal(glossEl.classList.contains('is-invalid'), false);
    assert.equal(glossEl.classList.contains('is-rtl'), true);
    assert.equal(ed.uncaughtErrors.length, 0);
  } finally {
    ed.destroy();
  }
});

test('4. Malformed tables & deleting every row/column down to deleted table without throwing', () => {
  const ragged = '| H1 | H2 | H3 |\n| --- | --- | --- |\n| a |\n| c1 | c2 | c3 | c4 | c5 |';
  const ed = mountTestEditor(ragged);
  try {
    // Move selection into the first table cell
    ed.setCursorAt('H1', 0);

    // Delete rows down to 1 row, then delete the table via Delete table
    let guard = 0;
    while (ed.container.querySelectorAll('table tr').length > 1 && guard < 10) {
      ed.clickToolbar('Table');
      const items = [...ed.document.querySelectorAll('.fwmd-dropdown-item')];
      const delRowBtn = items.find((b) => b.textContent?.includes('Delete row'));
      if (!delRowBtn) break;
      ed.clickButton(delRowBtn);
      guard++;
    }
    assert.equal(ed.container.querySelectorAll('table tr').length, 1);
    ed.clickToolbar('Table');
    const delTableBtn1 = [...ed.document.querySelectorAll('.fwmd-dropdown-item')].find((b) =>
      b.textContent?.includes('Delete table'),
    );
    assert.ok(delTableBtn1);
    ed.clickButton(delTableBtn1);
    assert.equal(ed.container.querySelectorAll('table').length, 0, 'Deleting table must remove table');
    ed.assertValidMarkdown('after-delete-all-rows');

    // Now test deleting every column down to 1 col, then Delete table
    ed.editor.setText('| A | B |\n| --- | --- |\n| 1 | 2 |');
    ed.setCursorAt('A', 0);
    guard = 0;
    while (ed.container.querySelectorAll('table tr:first-child th, table tr:first-child td').length > 1 && guard < 10) {
      ed.clickToolbar('Table');
      const items = [...ed.document.querySelectorAll('.fwmd-dropdown-item')];
      const delColBtn = items.find((b) => b.textContent?.includes('Delete col'));
      if (!delColBtn) break;
      ed.clickButton(delColBtn);
      guard++;
    }
    assert.equal(
      ed.container.querySelectorAll('table tr:first-child th, table tr:first-child td').length,
      1,
    );
    ed.clickToolbar('Table');
    const delTableBtn2 = [...ed.document.querySelectorAll('.fwmd-dropdown-item')].find((b) =>
      b.textContent?.includes('Delete table'),
    );
    assert.ok(delTableBtn2);
    ed.clickButton(delTableBtn2);
    assert.equal(ed.container.querySelectorAll('table').length, 0, 'Deleting table must remove table');
    ed.assertValidMarkdown('after-delete-all-cols');
    assert.equal(ed.uncaughtErrors.length, 0);
  } finally {
    ed.destroy();
  }

  // Also test pure EditorState table commands directly on ragged + 1x1 tables
  const applyTableCmd = (state, cmd) => {
    let next = state;
    const ok = cmd(state, (tr) => {
      next = state.apply(tr);
    });
    return { ok, state: next };
  };

  const getTableShape = (doc) => {
    const tables = [];
    doc.descendants((node) => {
      if (node.type.name === 'table') {
        const cols = [];
        for (let r = 0; r < node.childCount; r++) cols.push(node.child(r).childCount);
        tables.push({ rows: node.childCount, cols });
        return false;
      }
      return true;
    });
    return tables;
  };

  const putSelectionInFirstCell = (state) => {
    let cellInnerPos = -1;
    state.doc.descendants((node, pos) => {
      if (cellInnerPos < 0 && (node.type.name === 'table_header' || node.type.name === 'table_cell')) {
        cellInnerPos = pos + 2;
        return false;
      }
      return true;
    });
    assert.ok(cellInnerPos >= 0, 'Expected a table cell');
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, cellInnerPos)));
  };

  const exercisePureTable = (label, md, initialShape) => {
    const parsed = parseFwmd(md);
    assert.equal(parsed.ok, true, `${label}: parseFwmd must succeed`);
    if (!parsed.ok) return;

    let state = putSelectionInFirstCell(createFwmdEditorState(parsed.doc));
    assert.deepEqual(getTableShape(state.doc), [initialShape], `${label}: initial shape`);

    const rAdded = applyTableCmd(state, addRowAfter);
    assert.equal(rAdded.ok, true, `${label}: addRowAfter`);
    state = rAdded.state;
    assert.equal(getTableShape(state.doc)[0].rows, initialShape.rows + 1);
    assert.equal(parseFwmd(serializeFwmd(state.doc, parsed).markdown).ok, true);

    const cAdded = applyTableCmd(state, addColumnAfter);
    assert.equal(cAdded.ok, true, `${label}: addColumnAfter`);
    state = cAdded.state;
    assert.equal(getTableShape(state.doc)[0].cols[0], initialShape.cols[0] + 1);
    assert.equal(parseFwmd(serializeFwmd(state.doc, parsed).markdown).ok, true);

    const rDel = applyTableCmd(state, deleteRow);
    assert.equal(rDel.ok, true, `${label}: deleteRow`);
    state = rDel.state;
    assert.equal(getTableShape(state.doc)[0].rows, initialShape.rows);
    assert.equal(parseFwmd(serializeFwmd(state.doc, parsed).markdown).ok, true);

    const cDel = applyTableCmd(state, deleteColumn);
    assert.equal(cDel.ok, true, `${label}: deleteColumn`);
    state = cDel.state;
    assert.equal(getTableShape(state.doc)[0].cols[0], initialShape.cols[0]);
    assert.equal(parseFwmd(serializeFwmd(state.doc, parsed).markdown).ok, true);

    const tDel = applyTableCmd(state, deleteTable);
    assert.equal(tDel.ok, true, `${label}: deleteTable`);
    state = tDel.state;
    assert.deepEqual(getTableShape(state.doc), []);
    assert.equal(parseFwmd(serializeFwmd(state.doc, parsed).markdown).ok, true);
  };

  exercisePureTable('ragged', ragged, { rows: 3, cols: [3, 3, 3] });
  const oneByOneMd = '| Only |\n| --- |';
  exercisePureTable('1x1', oneByOneMd, { rows: 1, cols: [1] });

  // Deleting row/col on an already-1x1 table must cleanly refuse without throwing
  const parsed1x1 = parseFwmd(oneByOneMd);
  assert.equal(parsed1x1.ok, true);
  if (parsed1x1.ok) {
    const s1x1 = putSelectionInFirstCell(createFwmdEditorState(parsed1x1.doc));
    assert.equal(applyTableCmd(s1x1, deleteRow).ok, false);
    assert.equal(applyTableCmd(s1x1, deleteColumn).ok, false);
    assert.deepEqual(getTableShape(s1x1.doc), [{ rows: 1, cols: [1] }]);
  }
});

test('5. Merge conflicts: parse refusal, error banner, Source mode & Current mode recovery', () => {
  const conflictDoc = '# Title\n\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n';
  const badParsed = parseFwmd(conflictDoc);
  assert.equal(badParsed.ok, false);
  if (!badParsed.ok) {
    assert.equal(badParsed.reason, 'merge-conflict');
    assert.equal(badParsed.line, 3);
  }

  // Setext H1 and conflicts inside fenced code blocks must parse cleanly
  const setextParsed = parseFwmd('Title\n=======\n');
  assert.equal(setextParsed.ok, true);
  const fencedConflict = parseFwmd('```\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n```');
  assert.equal(fencedConflict.ok, true);

  // Mounting conflict doc with no onError shows .fwmd-error-banner cleanly without throwing
  const edBanner = mountTestEditor(conflictDoc, { onError: undefined });
  try {
    const banner = edBanner.container.querySelector('.fwmd-error-banner');
    assert.ok(banner, 'Expected .fwmd-error-banner on initial conflict');
    assert.equal(edBanner.uncaughtErrors.length, 0);
  } finally {
    edBanner.destroy();
  }

  // Source mode blocks switching to Rich on conflict, preserves text, and recovers when resolved
  const edSource = mountTestEditor('Hello world.', { onError: undefined });
  try {
    edSource.clickMode('Source');
    assert.equal(edSource.editor.getMode(), 'source');
    const srcTa = edSource.container.querySelector('.fwmd-full-source');
    assert.ok(srcTa);

    edSource.typeIn(srcTa, conflictDoc);
    edSource.clickMode('Rich');

    assert.equal(edSource.editor.getMode(), 'source', 'Must remain in source mode on conflict');
    assert.ok(
      edSource.container.querySelector('.fwmd-error-banner'),
      'Must show error banner when Rich switch is blocked',
    );
    assert.equal(srcTa.value, conflictDoc, 'Must not lose user text in Source mode');

    // Fix conflict markers -> Rich recovers cleanly
    edSource.typeIn(srcTa, '# Title\n\nResolved paragraph.');
    edSource.clickMode('Rich');
    assert.equal(edSource.editor.getMode(), 'rich');
    sameNode(edSource.container.querySelector('.fwmd-error-banner'), null);
    assert.ok(edSource.editor.getText().includes('Resolved paragraph.'));
    assert.equal(edSource.uncaughtErrors.length, 0);
  } finally {
    edSource.destroy();
  }

  // Current mode shows inline card error and preserves text until fixed
  const edCurrent = mountTestEditor('First paragraph.');
  try {
    edCurrent.clickMode('Current');
    assert.equal(edCurrent.editor.getMode(), 'current');
    const curTa = edCurrent.container.querySelector('.fwmd-current-source-input');
    const curErr = edCurrent.container.querySelector('.fwmd-current-source-error');
    assert.ok(curTa && curErr);

    const cardConflict = '<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> C';
    edCurrent.typeIn(curTa, cardConflict);
    edCurrent.clickMode('Rich');

    assert.equal(edCurrent.editor.getMode(), 'current', 'Must stay in Current mode on conflict');
    assert.equal(curErr.hidden, false, 'Inline card error must be visible');
    assert.ok(curErr.textContent.length > 0);
    assert.equal(curTa.value, cardConflict, 'Must keep user text intact in Current mode');

    // Fix conflict -> switches to Rich cleanly
    edCurrent.typeIn(curTa, 'Fixed paragraph.');
    edCurrent.clickMode('Rich');
    assert.equal(edCurrent.editor.getMode(), 'rich');
    assert.ok(edCurrent.editor.getText().includes('Fixed paragraph.'));
    assert.equal(edCurrent.uncaughtErrors.length, 0);
  } finally {
    edCurrent.destroy();
  }
});

test('6a. highlightFwmd, highlightYaml & highlightGlossBody preserve exact 1:1 character parity on all malformed inputs', () => {
  for (const c of NON_CONFLICT_CASES) {
    assertHighlightParity(highlightFwmd, c.input, `highlightFwmd:${c.name}`);
  }
  assertHighlightParity(highlightFwmd, '<<<<<<< HEAD\nfoo\n=======\nbar\n>>>>>>> b', 'highlightFwmd:conflict');

  const yamlCases = [
    '',
    '---\n---',
    '\uFEFF---\r\nfwmd: 1\r\nvernacular: 123\r\nwriting-systems: null\r\n---\r\n',
    '---\n  bad: indent\nfoo: bar: baz\n: missing\n# comment\n  ar: {name: "<script>alert(1)</script>", direction: rtl}\n---',
  ];
  for (let i = 0; i < yamlCases.length; i++) {
    assertHighlightParity(highlightYaml, yamlCases[i], `highlightYaml:${i}`);
  }

  const glossCases = [
    '',
    '\\tx\tword1   word2\r\n\\zz  <script>alert(1)</script>\r\nplain bad line\t',
    '\\tx-ar  كلمة\n\\ft-en  ',
  ];
  for (let i = 0; i < glossCases.length; i++) {
    assertHighlightParity(highlightGlossBody, glossCases[i], `highlightGlossBody:${i}`);
  }
});

test('6b. renderHoverContent neutralizes hostile HTML/XSS in DOMParser mode, without DOMParser, and Markdown mode', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const { window } = dom;
  const { document } = window;
  const prevDomParser = globalThis.DOMParser;

  const hostileHtml =
    '<div onclick="alert(1)" style="background:url(javascript:alert(1));color:red">' +
    '<script>alert(1)</script>' +
    '<img src="x" onerror="alert(1)">' +
    '<svg onload="alert(1)"><script>alert(2)</script></svg>' +
    '<iframe src="javascript:alert(1)"></iframe>' +
    '<a href="javascript:alert(1)">js</a>' +
    '<a href="JaVaScRiPt:alert(1)">JS</a>' +
    '<a href="data:text/html,<script>alert(1)</script>">data</a>' +
    '<a href="command:evil.run">cmd</a>' +
    '<p>safe text</p>' +
    '<script>unclosed' +
    '</div>';

  const assertFragSafe = (frag, label) => {
    const holder = document.createElement('div');
    holder.appendChild(frag);
    assert.equal(holder.querySelectorAll('script,img,svg,iframe').length, 0, `${label}: dangerous tags`);
    for (const el of holder.querySelectorAll('*')) {
      for (const attr of el.attributes) {
        assert.equal(attr.name.toLowerCase().startsWith('on'), false, `${label}: event attr ${attr.name}`);
      }
      const href = el.getAttribute('href');
      if (href !== null) {
        assert.match(href, /^https?:/i, `${label}: unsafe href ${href}`);
      }
    }
    assert.ok(holder.textContent.includes('safe text'), `${label}: safe text preserved`);
  };

  try {
    // 1. DOMParser mode (untrusted)
    const fragDom = renderHoverContent(document, {
      contents: hostileHtml,
      isHtml: true,
      trusted: false,
    });
    assertFragSafe(fragDom, 'DOMParser');

    // 2. Without DOMParser the HTML is shown as text, and nothing in it becomes an element
    const fakeDoc = {
      createTextNode: (txt) => document.createTextNode(txt),
      createDocumentFragment: () => document.createDocumentFragment(),
    };
    globalThis.DOMParser = undefined;
    const fragNoParser = renderHoverContent(fakeDoc, { contents: hostileHtml, isHtml: true, trusted: false });
    assert.equal(fragNoParser.querySelectorAll('*').length, 0);
    assert.equal(fragNoParser.textContent, hostileHtml);

    // 3. Markdown hover mode (isHtml: false)
    const mdPayload = {
      contents:
        'safe text <script>alert(1)</script> <img src=x onerror=alert(1)> [bad](javascript:alert(1)) **ok**',
      isHtml: false,
      trusted: false,
    };
    const fragMd = renderHoverContent(document, mdPayload);
    assertFragSafe(fragMd, 'markdown');
    const mdHolder = document.createElement('div');
    mdHolder.appendChild(renderHoverContent(document, mdPayload));
    assert.ok(mdHolder.textContent.includes('<script>alert(1)</script>'));
  } finally {
    if (prevDomParser === undefined) delete globalThis.DOMParser;
    else globalThis.DOMParser = prevDomParser;
    window.close();
  }
});

test('6c. Pure-state round-trip on all 34 malformed inputs + live DOM Aa->Bold + V + Current + Rich + Source + Rich on 8 archetypes', () => {
  for (const { name, input } of NON_CONFLICT_CASES) {
    const parsed = parseFwmd(input);
    assert.equal(parsed.ok, true, `Expected parseFwmd.ok for ${name}`);
    if (!parsed.ok) continue;
    const ser = serializeFwmd(parsed.doc, parsed);
    assert.equal(typeof ser.markdown, 'string', `Expected string markdown for ${name}`);
    assert.equal(parseFwmd(ser.markdown).ok, true, `Serialized markdown must re-parse for ${name}`);
    const state = createFwmdEditorState(parsed.doc);
    assert.ok(state.doc, `Expected EditorState.doc for ${name}`);
  }

  const archetypes = [
    'empty',
    'lone-bom',
    'yaml-non-string-values',
    'div-4-level-nested',
    'gloss-rtl-empty-cells',
    'table-ragged',
    'xss-html-body',
    'null-control-chars',
  ];

  const ed = mountTestEditor(NON_CONFLICT_CASES.find((x) => x.name === 'empty').input);
  try {
    for (let i = 0; i < archetypes.length; i++) {
      const name = archetypes[i];
      const c = NON_CONFLICT_CASES.find((x) => x.name === name);
      assert.ok(c, `Missing archetype ${name}`);
      if (i > 0) {
        ed.editor.setText(c.input);
      }

      const formatRow = ed.container.querySelector('.fwmd-toolbar-format-row');
      assert.ok(formatRow, `Expected format row for ${name}`);
      if (formatRow.hidden) {
        ed.clickToolbar('Aa');
      }
      assert.equal(formatRow.hidden, false, `Format row must be open before clicking Bold (${name})`);
      const boldBtn = ed.findToolbarButton('Bold');
      assert.ok(boldBtn && !boldBtn.closest('[hidden]'), `Bold button must be visible (${name})`);
      ed.clickButton(boldBtn);

      ed.clickToolbar('Vernacular writing system');
      ed.clickMode('Current');
      ed.clickMode('Rich');
      ed.clickMode('Source');
      ed.clickMode('Rich');

      assert.equal(
        ed.container.querySelectorAll('script').length,
        0,
        `No <script> element allowed in DOM for ${name}`,
      );
      assert.equal(
        ed.container.querySelectorAll('img[onerror]').length,
        0,
        `No img[onerror] allowed in DOM for ${name}`,
      );
      assert.equal(ed.errors.length, 0, `Expected zero host errors for ${name}`);
      assert.equal(ed.uncaughtErrors.length, 0, `Expected zero uncaught errors for ${name}`);
      ed.assertValidMarkdown(`archetype:${name}`);
    }
  } finally {
    ed.destroy();
  }
  ed.assertNoLeftoverFloating('6c');
});

async function flushMicrotasks(turns = 4) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

test('7a. diagnostics.ts hover lifecycle, grace period, command: URI click, and Escape/mousedown/blur dismissal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const commandUri = 'command:vern.showAnalysis?%7B%22word%22%3A%22ndapalita%22%7D';
  const ed = mountTestEditor('Word ndapalita here.', {
    getHover: async () => ({
      contents: `<div class="vern-hover"><b>ndapalita</b> <a href="${commandUri}">Show analysis</a></div>`,
      isHtml: true,
      trusted: true,
    }),
  });
  try {
    ed.hoverAt(48, 84);
    t.mock.timers.tick(249);
    await flushMicrotasks();
    const tipBefore = ed.document.querySelector('.fwmd-tooltip');
    assert.ok(!tipBefore || tipBefore.hidden, 'Tooltip must not show before 250ms delay');

    t.mock.timers.tick(1);
    await flushMicrotasks();
    const tip = ed.document.querySelector('.fwmd-tooltip');
    assert.ok(tip && !tip.hidden, 'Tooltip must appear after 250ms delay');
    assert.ok(tip.textContent.includes('ndapalita'));

    // Move pointer from .fwmd-pm into .fwmd-tooltip within 180ms grace -> stays open
    ed.pmEl().dispatchEvent(new ed.window.MouseEvent('mouseleave', { bubbles: false }));
    t.mock.timers.tick(100);
    assert.equal(tip.hidden, false, 'Tooltip must remain open during 180ms grace');
    tip.dispatchEvent(new ed.window.MouseEvent('mouseenter', { bubbles: false }));
    t.mock.timers.tick(250);
    assert.equal(tip.hidden, false, 'Tooltip must remain open while hovered');

    // Clicking command: link invokes onHoverCommand and hides tooltip
    const link = tip.querySelector('a[href^="command:"]');
    assert.ok(link, 'Expected command: link in trusted Vern hover HTML');
    ed.clickButton(link);
    assert.deepEqual(ed.hoverCommands, [commandUri]);
    assert.equal(tip.hidden, true, 'Tooltip must hide after clicking command: link');

    // Re-open, hover tooltip, then mouseleave from tooltip -> hides after 180ms grace
    ed.hoverAt(48, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(tip.hidden, false);
    tip.dispatchEvent(new ed.window.MouseEvent('mouseenter', { bubbles: false }));
    tip.dispatchEvent(new ed.window.MouseEvent('mouseleave', { bubbles: false }));
    t.mock.timers.tick(179);
    assert.equal(tip.hidden, false, 'Tooltip must stay open until 180ms grace elapses');
    t.mock.timers.tick(1);
    assert.equal(tip.hidden, true, 'Tooltip must hide after 180ms grace on mouseleave');

    // Escape dismisses open tooltip
    ed.hoverAt(48, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(tip.hidden, false);
    ed.pressKey(ed.pmEl(), 'Escape');
    assert.equal(tip.hidden, true, 'Escape must dismiss tooltip');

    // Outside mousedown dismisses open tooltip
    ed.hoverAt(48, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(tip.hidden, false);
    ed.document.body.dispatchEvent(new ed.window.MouseEvent('mousedown', { bubbles: true }));
    assert.equal(tip.hidden, true, 'Outside mousedown must dismiss tooltip');

    // Blur dismisses open tooltip
    ed.hoverAt(48, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(tip.hidden, false);
    ed.pmEl().dispatchEvent(new ed.window.FocusEvent('blur', { bubbles: false }));
    assert.equal(tip.hidden, true, 'Blur must dismiss tooltip');

    assert.deepEqual(ed.errors, []);
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7b. diagnostics.ts cancels stale async getHover on mouseleave and on newer hover', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deferreds = [];
  const ed = mountTestEditor('Word alpha beta.', {
    getHover: () =>
      new Promise((resolve) => {
        deferreds.push(resolve);
      }),
  });
  try {
    // 1. Slow hover #1, then mouseleave before it resolves -> resolving late must NOT show tooltip
    ed.hoverAt(48, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(deferreds.length, 1);

    ed.pmEl().dispatchEvent(new ed.window.MouseEvent('mouseleave', { bubbles: false }));
    t.mock.timers.tick(180);
    deferreds[0]({ contents: 'STALE-LEAVE', isHtml: false, trusted: false });
    await flushMicrotasks();
    const tip1 = ed.document.querySelector('.fwmd-tooltip');
    assert.ok(!tip1 || tip1.hidden, 'Stale hover resolved after mouseleave must stay hidden');

    // 2. Slow hover #2 superseded by fast hover #3 -> resolving #2 late must NOT overwrite #3
    ed.hoverAt(48, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(deferreds.length, 2);

    ed.hoverAt(50, 84);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(deferreds.length, 3);

    deferreds[2]({ contents: 'FRESH-3', isHtml: false, trusted: false });
    await flushMicrotasks();
    const tip2 = ed.document.querySelector('.fwmd-tooltip');
    assert.ok(tip2 && !tip2.hidden);
    assert.ok(tip2.textContent.includes('FRESH-3'));

    deferreds[1]({ contents: 'STALE-2', isHtml: false, trusted: false });
    await flushMicrotasks();
    assert.equal(tip2.hidden, false);
    assert.ok(tip2.textContent.includes('FRESH-3'));
    assert.equal(tip2.textContent.includes('STALE-2'), false);
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7c. diagnostics.ts Quick Fix popover via Mod+. and Quick Fix… button, empty state, and read-only guard', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let nextActions = [
    {
      title: 'Replace with "the"',
      edits: [{ from: 0, to: 3, insert: 'the' }],
    },
  ];
  const ed = mountTestEditor('teh typo.', {
    getCodeActions: async () => nextActions,
  });
  try {
    ed.editor.setDiagnostics([
      {
        id: 'c1',
        severity: 'info',
        source: 'cSpell',
        message: '"teh": Unknown word.',
        from: 0,
        to: 3,
      },
    ]);
    ed.setCursorAt('teh', 1);

    // 1. Hover Quick Fix… button opens popover
    ed.hoverAt(48, 60);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    const tip = ed.document.querySelector('.fwmd-tooltip');
    const fixBtn = tip?.querySelector('.fwmd-tooltip-action');
    assert.ok(fixBtn && fixBtn.textContent === 'Quick Fix…', 'Expected Quick Fix… button in tooltip');
    ed.clickButton(fixBtn);
    await flushMicrotasks();
    const pop = ed.document.querySelector('.fwmd-quickfix-popover');
    assert.ok(pop && !pop.hidden, 'Quick Fix… button must open quickfix popover');
    assert.ok(pop.querySelector('.fwmd-quickfix-item')?.textContent === 'Replace with "the"');
    ed.pressKey(ed.pmEl(), 'Escape');
    assert.equal(pop.hidden, true);

    // 2. Empty actions shows "No code actions available"
    nextActions = [];
    ed.pressKey(ed.pmEl(), '.', { ctrlKey: true, code: 'Period' });
    await flushMicrotasks();
    assert.equal(pop.hidden, false);
    assert.equal(pop.querySelector('.fwmd-quickfix-empty')?.textContent, 'No code actions available');
    ed.pressKey(ed.pmEl(), 'Escape');
    assert.equal(pop.hidden, true);

    // 3. Mod+. + click action applies edits and closes popover
    nextActions = [
      {
        title: 'Replace with "the"',
        edits: [{ from: 0, to: 3, insert: 'the' }],
      },
    ];
    ed.pressKey(ed.pmEl(), '.', { ctrlKey: true, code: 'Period' });
    await flushMicrotasks();
    assert.equal(pop.hidden, false);
    const itemBtn = pop.querySelector('.fwmd-quickfix-item');
    assert.ok(itemBtn);
    ed.clickButton(itemBtn);
    assert.equal(ed.editor.getText(), 'the typo.');
    assert.ok(ed.changes.length > 0);
    assert.equal(pop.hidden, true, 'Popover must close after applying quick fix');
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }

  // 4. Read-only (editable: false) blocks Mod+. and omits Quick Fix… button
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ro = mountTestEditor('teh typo.', {
    editable: false,
    getCodeActions: async () => [{ title: 'Should not appear', edits: [] }],
  });
  try {
    ro.editor.setDiagnostics([
      {
        id: 'c1',
        severity: 'info',
        source: 'cSpell',
        message: '"teh": Unknown word.',
        from: 0,
        to: 3,
      },
    ]);
    ro.setCursorAt('teh', 1);
    ro.pressKey(ro.pmEl(), '.', { ctrlKey: true, code: 'Period' });
    await flushMicrotasks();
    const roPop = ro.document.querySelector('.fwmd-quickfix-popover');
    assert.ok(!roPop || roPop.hidden, 'Read-only editor must block Mod+. quick fix');

    ro.hoverAt(48, 60);
    t.mock.timers.tick(250);
    await flushMicrotasks();
    const roTip = ro.document.querySelector('.fwmd-tooltip');
    assert.ok(roTip && !roTip.hidden, 'Diagnostic tooltip should still appear in read-only mode');
    sameNode(roTip.querySelector('.fwmd-tooltip-action'), null, 'Read-only tooltip must omit Quick Fix…');
    assert.deepEqual(ro.uncaughtErrors, []);
  } finally {
    ro.destroy();
    t.mock.timers.reset();
  }
});

/** An editor with one diagnostic whose code actions and hover answer when the test says so. */
function mountHoverAndMenu() {
  const actions = [];
  const hovers = [];
  const ed = mountTestEditor('teh typo.', {
    getCodeActions: () => new Promise((resolve) => actions.push(resolve)),
    getHover: () => new Promise((resolve) => hovers.push(resolve)),
  });
  ed.editor.setDiagnostics([
    { id: 'c1', severity: 'info', source: 'cSpell', message: '"teh": Unknown word.', from: 0, to: 3 },
  ]);
  ed.setCursorAt('teh', 1);
  return { ed, actions, hovers };
}

const FIX = [{ title: 'Replace with "the"', edits: [{ from: 0, to: 3, insert: 'the' }] }];
const isShown = (ed, selector) => ed.document.querySelector(selector)?.hidden === false;

async function showHover(t, ed, hovers) {
  ed.hoverAt(48, 60);
  t.mock.timers.tick(250);
  await flushMicrotasks();
  hovers.at(-1)?.(null);
  await flushMicrotasks();
}

test('7e. diagnostics.ts the quick-fix menu replaces the hover: at once by Mod+., when it opens by the hover button', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ed, actions, hovers } = mountHoverAndMenu();
  try {
    for (const byButton of [false, true]) {
      await showHover(t, ed, hovers);
      assert.ok(isShown(ed, '.fwmd-tooltip'));
      if (byButton) ed.clickButton(ed.document.querySelector('.fwmd-tooltip-action'));
      else ed.pressKey(ed.pmEl(), '.', { ctrlKey: true, code: 'Period' });
      // Leaving the hover and moving on does not take it away while the fixes are found.
      ed.document.querySelector('.fwmd-tooltip').dispatchEvent(new ed.window.MouseEvent('mouseleave'));
      await showHover(t, ed, hovers);
      t.mock.timers.tick(500);
      if (byButton) assert.ok(isShown(ed, '.fwmd-tooltip'), 'the hover stays until the menu opens');
      actions.at(-1)(FIX);
      await flushMicrotasks();
      assert.ok(isShown(ed, '.fwmd-quickfix-popover'));
      assert.equal(isShown(ed, '.fwmd-tooltip'), false);
      ed.pressKey(ed.pmEl(), 'Escape');
    }
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7h. diagnostics.ts fixes that cannot be loaded are said so, and Escape on the waiting hover takes the request back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const ed = mountTestEditor('teh typo.', {
    getCodeActions: () => new Promise((resolve, reject) => asked.push({ resolve, reject })),
  });
  try {
    ed.editor.setDiagnostics([{ severity: 'info', message: 'Unknown word.', from: 0, to: 3 }]);
    const ask = async () => {
      ed.hoverAt(48, 60);
      t.mock.timers.tick(250);
      await flushMicrotasks();
      ed.clickButton(ed.document.querySelector('.fwmd-tooltip-action'));
    };
    await ask();
    asked.at(-1).reject(new Error('no answer'));
    await flushMicrotasks();
    assert.equal(ed.document.querySelector('.fwmd-quickfix-popover .fwmd-quickfix-empty').textContent, 'Quick fixes could not be loaded');
    assert.equal(isShown(ed, '.fwmd-tooltip'), false);
    ed.pressKey(ed.pmEl(), 'Escape');

    await ask();
    ed.pressKey(ed.pmEl(), 'Escape');
    asked.at(-1).resolve(FIX);
    await flushMicrotasks();
    assert.equal(isShown(ed, '.fwmd-quickfix-popover'), false);
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7f. diagnostics.ts no hover opens over the quick-fix menu, whether pending, late or new', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ed, actions, hovers } = mountHoverAndMenu();
  const openMenu = async () => {
    ed.pressKey(ed.pmEl(), '.', { ctrlKey: true, code: 'Period' });
    actions.at(-1)(FIX);
    await flushMicrotasks();
    assert.ok(isShown(ed, '.fwmd-quickfix-popover'));
  };
  const closeMenu = () => ed.pressKey(ed.pmEl(), 'Escape');
  try {
    // A hover timer that has not fired yet.
    ed.hoverAt(48, 60);
    await openMenu();
    t.mock.timers.tick(250);
    await flushMicrotasks();
    hovers.at(-1)?.(null);
    await flushMicrotasks();
    assert.equal(isShown(ed, '.fwmd-tooltip'), false, 'pending timer');
    closeMenu();

    // A provider answer that arrives after the menu opened.
    ed.hoverAt(48, 60);
    t.mock.timers.tick(250);
    await openMenu();
    hovers.at(-1)({ contents: 'LATE', isHtml: false, trusted: false });
    await flushMicrotasks();
    assert.equal(isShown(ed, '.fwmd-tooltip'), false, 'late provider answer');

    // A mouse move while the menu is open.
    await showHover(t, ed, hovers);
    assert.equal(isShown(ed, '.fwmd-tooltip'), false, 'new hover');
    closeMenu();

    // A hover that appeared while the code actions were being fetched.
    ed.pressKey(ed.pmEl(), '.', { ctrlKey: true, code: 'Period' });
    await showHover(t, ed, hovers);
    actions.at(-1)(FIX);
    await flushMicrotasks();
    assert.equal(isShown(ed, '.fwmd-tooltip'), false, 'hover shown during the fetch');
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7g. diagnostics.ts hovers work again after the menu closes, even if it closed one under the mouse', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ed, actions, hovers } = mountHoverAndMenu();
  try {
    await showHover(t, ed, hovers);
    const tip = ed.document.querySelector('.fwmd-tooltip');
    tip.dispatchEvent(new ed.window.MouseEvent('mouseenter'));
    ed.pressKey(ed.pmEl(), '.', { ctrlKey: true, code: 'Period' });
    assert.equal(tip.hidden, true);
    actions.at(-1)(FIX);
    await flushMicrotasks();
    ed.pressKey(ed.pmEl(), 'Escape');
    await showHover(t, ed, hovers);
    assert.equal(tip.hidden, false);
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7h. diagnostics.ts a context menu closes the hover and drops a pending one, and later hovers work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ed, hovers } = mountHoverAndMenu();
  const contextMenu = (el) =>
    el.dispatchEvent(new ed.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  try {
    // Opened from the keyboard: no mousedown comes first to dismiss anything.
    await showHover(t, ed, hovers);
    const tip = ed.document.querySelector('.fwmd-tooltip');
    contextMenu(tip);
    assert.equal(tip.hidden, false, "the hover's own menu keeps it, so its text can be copied");
    tip.dispatchEvent(new ed.window.MouseEvent('mouseenter'));
    contextMenu(ed.pmEl());
    assert.equal(tip.hidden, true);

    ed.hoverAt(48, 60);
    contextMenu(ed.pmEl());
    t.mock.timers.tick(250);
    await flushMicrotasks();
    assert.equal(tip.hidden, true, 'pending timer');

    ed.hoverAt(48, 60);
    t.mock.timers.tick(250);
    contextMenu(ed.pmEl());
    hovers.at(-1)({ contents: 'LATE', isHtml: false, trusted: false });
    await flushMicrotasks();
    assert.equal(tip.hidden, true, 'late provider answer');

    await showHover(t, ed, hovers);
    assert.equal(tip.hidden, false);
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
    t.mock.timers.reset();
  }
});

test('7d. diagnostics.ts live cSpell suppression re-filters on .v toggle, front_matter analysis edit, and setIgnoreDiagnosticSourcesInVernacular', () => {
  const src = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    '---',
    '',
    'English teh and tamilword and [palabra]{lang=es}.',
  ].join('\n');

  const ed = mountTestEditor(src, {
    ignoreDiagnosticSourcesInVernacular: ['cSpell'],
  });
  try {
    const diagFor = (id, needle) => {
      const from = src.indexOf(needle);
      return {
        id,
        severity: 'info',
        source: 'cSpell',
        message: `"${needle}": Unknown word.`,
        from,
        to: from + needle.length,
      };
    };

    ed.editor.setDiagnostics([
      diagFor('c-en', 'teh'),
      diagFor('c-ta', 'tamilword'),
      diagFor('c-es', 'palabra'),
    ]);

    const infoTexts = () =>
      [...ed.pmEl().querySelectorAll('.fwmd-diag-info')].map((el) => el.textContent).sort();

    // Initially: 'teh' + 'tamilword' visible; [palabra]{lang=es} suppressed under analysis: en
    assert.deepEqual(infoTexts(), ['tamilword', 'teh']);

    // 1. Toggle .v mark on 'tamilword' -> suppressed immediately
    ed.selectText('tamilword');
    ed.clickToolbar('Vernacular writing system');
    assert.deepEqual(infoTexts(), ['teh']);

    // 2. Edit front_matter analysis: en -> es -> [palabra]{lang=es} un-suppresses immediately
    const fmToggle = ed.pmEl().querySelector('.fwmd-fm-strip');
    const fmTa = ed.pmEl().querySelector('.fwmd-fm-textarea');
    assert.ok(fmToggle && fmTa);
    ed.clickButton(fmToggle);
    ed.typeIn(fmTa, '---\nfwmd: 1\nvernacular: ta\nanalysis: es\n---');
    assert.deepEqual(infoTexts(), ['palabra', 'teh']);

    // 3. Disable cSpell suppression -> [tamilword]{.v} also reappears immediately
    ed.editor.setIgnoreDiagnosticSourcesInVernacular([]);
    assert.deepEqual(infoTexts(), ['palabra', 'tamilword', 'teh']);

    // 4. Re-enable suppression -> [tamilword]{.v} disappears again
    ed.editor.setIgnoreDiagnosticSourcesInVernacular(['cSpell']);
    assert.deepEqual(infoTexts(), ['palabra', 'teh']);

    assert.deepEqual(ed.errors, []);
    assert.deepEqual(ed.uncaughtErrors, []);
  } finally {
    ed.destroy();
  }
});
