import assert from 'node:assert/strict';
import test from 'node:test';
import { createFwmdEditorState, parseFwmd } from '../dist/index.js';
import { getActiveWsDisplay } from '../dist/plugins/ws-picker.js';
import { displayNameForTag } from '../dist/ws-label.js';
import { mountTestEditor } from './_dom-harness.mjs';

function isHidden(el) {
  if (!el) return true;
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.hidden) return true;
    cur = cur.parentElement;
  }
  return false;
}

test('displayNameForTag: returns friendly names for known BCP 47 tags and undefined for private-use, special, or invalid tags', () => {
  assert.equal(displayNameForTag('ta'), 'Tamil');
  assert.equal(displayNameForTag('en'), 'English');
  assert.equal(displayNameForTag('ar'), 'Arabic');
  assert.equal(displayNameForTag('seh'), 'Sena');
  assert.equal(displayNameForTag('ceb'), 'Cebuano');
  assert.equal(displayNameForTag('zh-Hans'), 'Simplified Chinese');
  assert.equal(displayNameForTag('es-419'), 'Latin American Spanish');
  assert.equal(displayNameForTag('ta-fonipa'), 'Tamil (IPA Phonetics)');

  for (const tag of [
    '',
    '   ',
    'qaa',
    'qtz',
    'qaa-x-kal',
    'QAA-x-kal',
    'x',
    'x-custom',
    'und',
    'mul',
    'mis',
    'zxx',
    'bad_tag',
    'zzz',
  ]) {
    assert.equal(displayNameForTag(tag), undefined, `expected undefined for "${tag}"`);
  }
});

test('ws-picker & getActiveWritingSystem: Intl.DisplayNames fallback for unnamed tags, raw tag in meta, explicit name wins, special tags stay raw', () => {
  const doc = [
    '---',
    'fwmd: 1',
    'vernacular: ta',
    'analysis: en',
    'writing-systems:',
    '  ta:',
    '    direction: ltr',
    '  en:',
    '    direction: ltr',
    '  ar:',
    '    direction: rtl',
    '  seh:',
    '    direction: ltr',
    '  ta-fonipa:',
    '    direction: ltr',
    '  ceb:',
    '    name: Custom Cebuano',
    '  fr:',
    '    direction: ltr',
    '  qaa:',
    '    direction: ltr',
    '  qaa-x-kal:',
    '    direction: ltr',
    '  x-custom:',
    '    direction: ltr',
    '  und:',
    '    direction: ltr',
    '  mul:',
    '    direction: ltr',
    '  mis:',
    '    direction: ltr',
    '  zxx:',
    '    direction: ltr',
    '  zzz:',
    '    direction: ltr',
    '---',
    '',
    'Plain [tamilword]{.v} [arabicword]{lang=ar} [senaword]{lang=seh} [phoneticword]{lang=ta-fonipa} [cebword]{lang=ceb} [frenchword]{lang=fr} [privword]{lang=qaa} [kalword]{lang=qaa-x-kal} [xcusword]{lang=x-custom} [unkword]{lang=und} [manyword]{lang=mul} [uncword]{lang=mis} [noneword]{lang=zxx} [badword]{lang=zzz}.',
    '',
    '::: {lang=ar dir=rtl}',
    'نص عربي',
    ':::',
    '',
  ].join('\n');

  const h = mountTestEditor(doc, {
    writingSystems: {
      fr: { name: 'Host French' },
    },
  });
  try {
    const wsBtn = h.findToolbarButton('Writing system');
    const nameEl = () => wsBtn.querySelector('.fwmd-ws-btn-name')?.textContent;

    // Default (untagged) analysis language `en` gets friendly name in button and tooltip
    h.setCursorAt('Plain ', 2);
    assert.equal(nameEl(), 'English');
    assert.ok(wsBtn.title.includes('English (en)'), `expected "English (en)" in "${wsBtn.title}"`);
    assert.equal(h.editor.getActiveWritingSystem(), null);

    // Unnamed spans get friendly names in button, tooltip, and getActiveWritingSystem()
    for (const [word, expectedName, expectedTag] of [
      ['tamilword', 'Tamil', 'ta'],
      ['arabicword', 'Arabic', 'ar'],
      ['senaword', 'Sena', 'seh'],
      ['phoneticword', 'Tamil (IPA Phonetics)', 'ta-fonipa'],
    ]) {
      h.setCursorAt(word, 1);
      assert.equal(nameEl(), expectedName, `button label for ${expectedTag}`);
      assert.ok(
        wsBtn.title.includes(`${expectedName} (${expectedTag})`),
        `tooltip for ${expectedTag}: "${wsBtn.title}"`,
      );
      assert.equal(h.editor.getActiveWritingSystem()?.lang, expectedTag);
      assert.equal(h.editor.getActiveWritingSystem()?.name, expectedName);
    }

    // Explicit name in front matter (`ceb`) and host override (`fr`) win over fallback
    h.setCursorAt('cebword', 1);
    assert.equal(nameEl(), 'Custom Cebuano');
    assert.equal(h.editor.getActiveWritingSystem()?.name, 'Custom Cebuano');

    h.setCursorAt('frenchword', 1);
    assert.equal(nameEl(), 'Host French');
    assert.equal(h.editor.getActiveWritingSystem()?.name, 'Host French');

    // Non-empty uniform selection and fenced div block language also get fallback name
    h.selectText('tamilword');
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'ta');
    assert.equal(h.editor.getActiveWritingSystem()?.name, 'Tamil');

    h.setCursorAt('نص عربي', 1);
    assert.equal(h.editor.getActiveWritingSystem()?.lang, 'ar');
    assert.equal(h.editor.getActiveWritingSystem()?.name, 'Arabic');
    assert.equal(nameEl(), 'Arabic');

    // Private-use, special non-language, and unknown tags stay raw and leave active.name undefined
    for (const [word, rawTag] of [
      ['privword', 'qaa'],
      ['kalword', 'qaa-x-kal'],
      ['xcusword', 'x-custom'],
      ['unkword', 'und'],
      ['manyword', 'mul'],
      ['uncword', 'mis'],
      ['noneword', 'zxx'],
      ['badword', 'zzz'],
    ]) {
      h.setCursorAt(word, 1);
      assert.equal(nameEl(), rawTag, `expected raw tag for ${rawTag}`);
      assert.equal(h.editor.getActiveWritingSystem()?.lang, rawTag);
      assert.equal(h.editor.getActiveWritingSystem()?.name, undefined, `expected undefined name for ${rawTag}`);
    }

    // Dropdown items show friendly names with raw tag in .fwmd-dropdown-meta; special tags stay raw with no meta tag duplication
    h.setCursorAt('Plain ', 2);
    h.clickButton(wsBtn);
    const items = [...h.document.querySelectorAll('.fwmd-dropdown-item')].filter((el) => !isHidden(el));
    const byName = new Map(
      items.map((el) => [
        el.querySelector('.fwmd-ws-item-name')?.textContent ?? '',
        el.querySelector('.fwmd-dropdown-meta')?.textContent ?? '',
      ]),
    );

    assert.ok(byName.get('Tamil')?.includes('ta'), `expected "ta" in meta for Tamil: "${byName.get('Tamil')}"`);
    assert.ok(byName.get('English')?.includes('en'), `expected "en" in meta for English: "${byName.get('English')}"`);
    assert.ok(byName.get('English')?.includes('Plain'), `expected "Plain" in meta for English: "${byName.get('English')}"`);
    assert.equal(byName.get('Arabic'), 'ar');
    assert.equal(byName.get('Sena'), 'seh');
    assert.equal(byName.get('Tamil (IPA Phonetics)'), 'ta-fonipa');
    assert.equal(byName.get('Custom Cebuano'), 'ceb');
    assert.equal(byName.get('Host French'), 'fr');

    for (const rawTag of ['qaa', 'qaa-x-kal', 'x-custom', 'und', 'mul', 'mis', 'zxx', 'zzz']) {
      assert.equal(byName.get(rawTag), '', `expected raw tag "${rawTag}" with empty meta, got "${byName.get(rawTag)}"`);
    }

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('getActiveWsDisplay: explicit hostWs name passed directly overrides fallback cached in active.name', () => {
  const parsed = parseFwmd('---\nfwmd: 1\nvernacular: ta\n---\n\n[vanakkam]{.v}\n');
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const base = createFwmdEditorState(parsed.doc);
  let insidePos = 0;
  base.doc.descendants((node, p) => {
    if (node.isText && node.text?.includes('vanakkam')) {
      insidePos = p + 2;
    }
  });
  assert.ok(insidePos > 0);
  const TextSelection = base.selection.constructor;
  const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, insidePos)));

  assert.equal(getActiveWsDisplay(state).label, 'Tamil');
  assert.equal(getActiveWsDisplay(state, { ta: { name: 'My Tamil' } }).label, 'My Tamil');
});
