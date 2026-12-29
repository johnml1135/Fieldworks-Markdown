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
