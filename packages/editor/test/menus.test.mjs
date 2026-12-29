// What a writer finds in the menus: one entry for each language section, and one name for each action.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMenuActions, getSlashItems } from '@fwmd/editor';
import { open } from './_operate.mjs';

const DOC = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\nwriting-systems:\n  fr:\n    name: French\n---\n\npara one\n';

const LANGUAGES = [
  ['Sena', '{.v}'],
  ['English', '{.a}'],
  ['French', '{lang=fr}'],
];

/** The attribute line of the section `insert` writes. */
function written(insert) {
  const h = open(DOC);
  h.setCursorAt('para', 2);
  insert(h);
  const line = /^::: ?(.*)$/m.exec(h.text())?.[1];
  h.destroy();
  return line;
}

const insertMenuTitles = (h) => {
  h.clickToolbar('Insert');
  return [...document.querySelectorAll('.fwmd-dropdown-item > span:first-child')].map((e) => e.textContent);
};

test('the Insert menu has one section entry for each language, by its display name', () => {
  const h = open(DOC);
  assert.deepEqual(
    insertMenuTitles(h).filter((t) => t.startsWith('Language section')),
    LANGUAGES.map(([name]) => `Language section: ${name}`),
  );
  h.destroy();
});

test('each menu writes the role for the document\'s two languages and lang= for another', () => {
  for (const [name, attrs] of LANGUAGES) {
    const title = `Language section: ${name}`;
    assert.equal(written((h) => (insertMenuTitles(h), h.clickDropdownItem(title))), attrs, `Insert menu, ${name}`);
    const slash = written((h) => {
      const item = getSlashItems(h.view.state).find((i) => i.title === title);
      assert.ok(item, `no "/" entry ${title}`);
      item.run(h.view.state, h.view.dispatch, h.view);
    });
    assert.equal(slash, attrs, `"/" menu, ${name}`);
  }
});

test('a document that declares no language still offers the vernacular and analysis sections', () => {
  const h = open('para\n');
  const titles = buildMenuActions({ state: h.view.state, dispatch: () => {}, toggleMetaDrawer: () => {} }).map((a) => a.title);
  assert.ok(titles.includes('Language section: Vernacular'));
  assert.ok(titles.includes('Language section: Analysis'));
  h.destroy();
});

test('an interlinear example and Edit Markdown have one name in every menu', () => {
  const h = open(DOC, { controls: 'more', onRequestNativeSource() {} });
  const titles = buildMenuActions({ state: h.view.state, dispatch: () => {}, toggleMetaDrawer: () => {} }).map((a) => a.title);
  assert.ok(titles.includes('Insert interlinear example'));
  assert.ok(titles.includes('Edit Markdown'));
  assert.ok(getSlashItems(h.view.state).some((i) => i.title === 'Interlinear example'));
  const button = h.findToolbarButton('Insert interlinear example');
  assert.equal(button?.textContent, 'Interlinear example');
  const all = [
    ...titles,
    ...getSlashItems(h.view.state).flatMap((i) => [i.title, i.description]),
    ...[...document.querySelectorAll('button, [aria-label]')].flatMap((e) => [e.title, e.getAttribute('aria-label')]),
  ];
  assert.deepEqual(all.filter((t) => /interlinear gloss|insert gloss|open source|plain text/i.test(t ?? '')), []);
  h.destroy();
});

const GLOSS_CELL = 'para one\n\n```{.gloss}\n\\tx ab\n\\mb ab\n\\ge alone\n```\n\nlast para\n';

/** Opens the editor with the keyboard in the gloss cell that reads `alone`, after selecting `select` if given. */
function inCell({ select } = {}) {
  const h = open(GLOSS_CELL, { controls: 'more' });
  if (select) h.selectText(select);
  const cell = [...h.container.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone');
  cell.tabIndex = 0; // jsdom gives no focus to contenteditable
  cell.focus();
  assert.equal(document.activeElement.className, 'fwmd-flex-cell-input');
  return { h, input: document.activeElement };
}

const searchRows = () => [...document.querySelectorAll('.fwmd-menu-search-item')];
const selectedRows = () => searchRows().filter((r) => r.getAttribute('aria-selected') === 'true');

for (const query of ['', 'insert']) {
  test(`the arrows in Alt+/ reach every row that can be used from a cell, with query "${query}"`, () => {
    const { h, input } = inCell();
    h.pressKey(input, '/', { altKey: true });
    const box = document.querySelector('.fwmd-menu-search-input');
    if (query) h.typeIn(box, query);
    const usable = searchRows().flatMap((r, i) => (r.getAttribute('aria-disabled') === 'true' ? [] : [i]));
    assert.ok(usable.length > 1 && usable.length < searchRows().length, `${usable.length}`);
    const selected = () => {
      assert.equal(selectedRows().length, 1);
      return searchRows().indexOf(selectedRows()[0]);
    };
    for (const [key, order] of [['ArrowDown', [...usable.slice(1), usable[0]]], ['ArrowUp', [...usable].reverse()]]) {
      assert.equal(selected(), usable[0]);
      assert.deepEqual(order.map(() => (h.pressKey(box, key), selected())), order, key);
    }
    h.destroy();
  });
}

test('Alt+/ with no row that can be used selects none, and Enter writes nothing', () => {
  const { h, input } = inCell();
  h.pressKey(input, '/', { altKey: true });
  const box = document.querySelector('.fwmd-menu-search-input');
  h.typeIn(box, 'heading');
  assert.ok(searchRows().length > 0);
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) h.pressKey(box, key);
  assert.deepEqual(selectedRows(), []);
  assert.equal(h.text(), GLOSS_CELL);
  assert.deepEqual(h.uncaughtErrors, []);
  h.destroy();
});

test('from the front matter box of a document without front matter, a new block goes at the start', () => {
  for (const [title, start] of [
    ['Insert interlinear example', /^```[^\n]*\n\\tx/],
    ['Insert 3×3 table', /^\| +\|/],
    ['Divider', /^(---|\*\*\*|___)\n/],
    ['Code block', /^```\n```/],
    ['Example group (:::)', /^::+ \{\.example\}\n/],
    ['Language section: Analysis', /^::+ \{\.a\}\n/],
  ]) {
    const h = open('first para\n\nlast para\n', { controls: 'more' });
    h.setCursorAt('last', 2);
    h.clickToolbar('Document settings');
    const box = h.container.querySelector('.fwmd-meta-textarea');
    box.focus();
    h.pressKey(box, '/', { altKey: true });
    h.typeIn(document.querySelector('.fwmd-menu-search-input'), title);
    const row = searchRows().find((r) => r.querySelector('.fwmd-menu-search-title').textContent === title);
    assert.ok(row, `no row ${title}`);
    h.clickButton(row);
    assert.match(h.text(), start, title);
    assert.ok(h.text().endsWith('first para\n\nlast para\n'), `${title}: ${h.text()}`);
    h.destroy();
  }
});

// #263: the four host/palette commands go through the same field check as the menus.
const FIELD_CASES = [
  {
    name: 'example cell',
    doc: '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n[first]{.v} para\n\n```{.gloss}\n\\tx ab\n\\mb ab\n\\ge alone\n```\n\nlast para\n',
    focusField(h) {
      const cell = [...h.container.querySelectorAll('[data-fwmd-cell="ge"]')].find((e) => e.textContent === 'alone');
      cell.tabIndex = 0;
      cell.focus();
      return cell;
    },
    glossAfter: '\\ge alone\n```\n\n```{.gloss}',
  },
  {
    name: 'picture caption',
    doc: '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n[first]{.v} para\n\n![A hut](hut.png)\n\nlast para\n',
    focusField(h) {
      const cap = h.container.querySelector('.fwmd-caption');
      cap.focus();
      return cap;
    },
    glossAfter: '![A hut](hut.png)\n\n```{.gloss}',
  },
  {
    name: 'front matter card box',
    doc: '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n[first]{.v} para\n\nlast para\n',
    focusField(h) {
      h.container.querySelector('.fwmd-fm-strip').click();
      const box = h.container.querySelector('.fwmd-fm-textarea');
      box.focus();
      return box;
    },
    glossAfter: '---\n\n```{.gloss}',
  },
  {
    name: 'front matter drawer without front matter',
    doc: '[first]{.v} para\n\nlast para\n',
    focusField(h) {
      h.clickToolbar('Document settings');
      const box = h.container.querySelector('.fwmd-meta-textarea');
      box.focus();
      return box;
    },
    glossStarts: /^```\{\.gloss\}\n\\tx/,
  },
];

for (const fieldCase of FIELD_CASES) {
  for (const [cmdName, call] of [
    ['toggleVernacular', (e) => e.toggleWritingSystem({ via: 'v' })],
    ['toggleAnalysis', (e) => e.toggleWritingSystem({ via: 'a' })],
    ['exitSpan', (e) => e.exitWritingSystem()],
  ]) {
    test(`${cmdName} from ${fieldCase.name} does nothing and says why (#263)`, () => {
      const notices = [];
      const h = open(fieldCase.doc, {
        controls: 'more',
        onCommandNotApplied: (msg) => notices.push(msg),
      });
      // Place the old text caret inside a vernacular span on "first".
      h.setCursorAt('first', 2);
      const box = fieldCase.focusField(h);
      assert.equal(document.activeElement, box);
      assert.equal(call(h.editor), false);
      assert.equal(h.text(), fieldCase.doc);
      assert.equal(notices.length, 1);
      assert.ok(notices[0].length > 0);
      assert.equal(document.activeElement, box);
      h.destroy();
    });
  }

  test(`insertGloss from ${fieldCase.name} inserts after that block, not at the old caret (#263)`, () => {
    const notices = [];
    const h = open(fieldCase.doc, {
      controls: 'more',
      onCommandNotApplied: (msg) => notices.push(msg),
    });
    h.setCursorAt('last', 2);
    fieldCase.focusField(h);
    assert.equal(h.editor.insertGlossExample(), true);
    assert.deepEqual(notices, []);
    if (fieldCase.glossStarts) {
      assert.match(h.text(), fieldCase.glossStarts);
      assert.ok(h.text().endsWith(fieldCase.doc));
    } else {
      assert.ok(h.text().includes(fieldCase.glossAfter), h.text());
      assert.ok(h.text().endsWith('last para\n'), h.text());
    }
    h.destroy();
  });
}
