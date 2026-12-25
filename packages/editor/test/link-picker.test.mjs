import assert from 'node:assert/strict';
import test from 'node:test';
import { createFwmdEditor, createFwmdEditorState, getActiveLinkAttrs, parseFwmd, setLink } from '@fwmd/editor';
import { setLinkWithText } from '../dist/commands.js';
import { TextSelection } from 'prosemirror-state';
import { mountTestEditor } from './_dom-harness.mjs';

const GUID = '12345678-1234-1234-1234-123456789abc';
const OTHER_GUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const DOC = [
  '---',
  'fwmd: 1',
  'vernacular: seh',
  'analysis: en',
  '---',
  '',
  `See plain and [palit](/lexicon/palit){guid=${GUID}} and [ndapa]{.v} and [word]{lang=pt}.`,
  '',
].join('\n');

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function createTrackedHost(extra = {}) {
  const requests = [];
  const rewritten = [];
  let resolvePending = null;
  let rejectPending = null;
  const host = {
    openPicker: (req) => {
      requests.push(req);
      return new Promise((resolve, reject) => {
        resolvePending = resolve;
        rejectPending = reject;
      });
    },
    onRewrite: (block) => rewritten.push(block),
    ...extra,
  };
  return {
    host,
    requests,
    rewritten,
    resolve: async (result) => {
      const r = resolvePending;
      resolvePending = null;
      rejectPending = null;
      r?.(result);
      await flush();
    },
    reject: async (err) => {
      const r = rejectPending;
      resolvePending = null;
      rejectPending = null;
      r?.(err);
      await flush();
    },
  };
}

test('link picker button: hidden without openPicker or without link kind, live toggles via setPickerKinds', () => {
  // Without openPicker: no Pick button rendered
  const hNoPicker = mountTestEditor(DOC);
  try {
    hNoPicker.setCursorAt('plain', 2);
    hNoPicker.pressKey(hNoPicker.pmEl(), 'k', { ctrlKey: true });
    const pop = hNoPicker.document.querySelector('.fwmd-link-popover');
    assert.ok(pop);
    assert.equal(pop.querySelector('.fwmd-link-pick'), null);
  } finally {
    hNoPicker.destroy();
  }

  // With openPicker and pickerKinds omitting 'link': hidden, then toggles live
  const t = createTrackedHost({ pickerKinds: ['gloss', 'morpheme'] });
  const h = mountTestEditor(DOC, t.host);
  try {
    h.setCursorAt('plain', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pickBtn = h.document.querySelector('.fwmd-link-pick');
    assert.ok(pickBtn);
    assert.equal(pickBtn.textContent, 'Pick…');
    assert.equal(pickBtn.getAttribute('aria-label'), 'Pick link target');
    assert.equal(pickBtn.title, 'Pick link target');
    assert.equal(pickBtn.hidden, true);

    h.editor.setPickerKinds(['link']);
    assert.equal(pickBtn.hidden, false);

    h.editor.setPickerKinds([]);
    assert.equal(pickBtn.hidden, true);

    h.editor.setPickerKinds(['gloss', 'link']);
    assert.equal(pickBtn.hidden, false);
  } finally {
    h.destroy();
  }

  // With openPicker and pickerKinds omitted: shown by default
  const tDefault = createTrackedHost();
  const hDefault = mountTestEditor(DOC, tDefault.host);
  try {
    hDefault.setCursorAt('plain', 2);
    hDefault.pressKey(hDefault.pmEl(), 'k', { ctrlKey: true });
    assert.equal(hDefault.document.querySelector('.fwmd-link-pick').hidden, false);
  } finally {
    hDefault.destroy();
  }
});

test('link picker button: available from link preview Edit and toolbar Link button', () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor(DOC, t.host);
  try {
    // From link preview Edit
    h.setCursorAt('palit', 2);
    const previewEdit = h.document.querySelector('.fwmd-link-preview-edit');
    assert.ok(previewEdit);
    h.clickButton(previewEdit);
    assert.equal(h.document.querySelector('.fwmd-link-pick').hidden, false);
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Escape');

    // From toolbar Link button (in more mode)
    h.clickToolbar('Aa');
    h.selectText('plain');
    h.clickToolbar('Link');
    assert.equal(h.document.querySelector('.fwmd-link-pick').hidden, false);
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Escape');
  } finally {
    h.destroy();
  }
});

test('link picker request payload: query, currentHref, currentGuid, and active lang', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor(DOC, t.host);
  try {
    // 1. Inside existing guid= link
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    assert.deepEqual(t.requests[0], {
      kind: 'link',
      query: 'palit',
      currentHref: '/lexicon/palit',
      currentGuid: GUID,
      lang: undefined,
    });
    await t.resolve(null);
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Escape');

    // 2. Inside .v span -> resolves vernacular default ('seh')
    h.selectText('ndapa');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    assert.deepEqual(t.requests[1], {
      kind: 'link',
      query: 'ndapa',
      currentHref: undefined,
      currentGuid: undefined,
      lang: 'seh',
    });
    await t.resolve(null);
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Escape');

    // 3. Inside explicit lang=pt span -> 'pt'
    h.selectText('word');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    assert.deepEqual(t.requests[2], {
      kind: 'link',
      query: 'word',
      currentHref: undefined,
      currentGuid: undefined,
      lang: 'pt',
    });
    await t.resolve(null);
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Escape');

    // 4. Editing URL manually clears currentGuid sent to subsequent picker request
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.typeIn(h.document.querySelector('.fwmd-link-input'), 'https://example.org');
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    assert.deepEqual(t.requests[3], {
      kind: 'link',
      query: 'palit',
      currentHref: 'https://example.org',
      currentGuid: undefined,
      lang: undefined,
    });
    await t.resolve(null);
  } finally {
    h.destroy();
  }
});

test('link picker: collapsed caret applies href/text/guid/title and serializes with rewritten: []', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor('See  here.\n', t.host);
  try {
    h.setCursorAt('See ', 4);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pop = h.document.querySelector('.fwmd-link-popover');
    const pickBtn = pop.querySelector('.fwmd-link-pick');
    const linkInput = pop.querySelector('.fwmd-link-input');
    const textInput = pop.querySelector('.fwmd-link-text-input');
    const applyBtn = pop.querySelector('.is-primary');

    h.clickButton(pickBtn);
    assert.equal(pickBtn.disabled, true);
    // Double-click while pending does not fire a second request
    h.clickButton(pickBtn);
    assert.equal(t.requests.length, 1);

    // Window blur while picker is pending (e.g. VS Code QuickPick) keeps popover open
    h.window.dispatchEvent(new h.window.Event('blur'));
    assert.ok(h.document.querySelector('.fwmd-link-popover'), 'popover should stay open on blur while picker is pending');

    await t.resolve({
      href: '/lexicon/palit',
      text: 'palit',
      guid: GUID,
      title: 'to buy',
    });

    assert.equal(pickBtn.disabled, false);
    assert.equal(linkInput.value, '/lexicon/palit');
    assert.equal(textInput.value, 'palit');
    assert.equal(h.document.activeElement, applyBtn);

    h.pressKey(applyBtn, 'Enter');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    assert.equal(
      h.editor.getText(),
      `See [palit](/lexicon/palit "to buy"){guid=${GUID}} here.\n`,
    );
    assert.deepEqual(t.rewritten, []);
    h.assertValidMarkdown('collapsed caret picked link');
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('link picker: collapsed caret with no result.text inserts href as text with guid', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor('See  here.\n', t.host);
  try {
    h.setCursorAt('See ', 4);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/palit', guid: GUID });
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Enter');
    assert.equal(h.editor.getText(), `See [/lexicon/palit](/lexicon/palit){guid=${GUID}} here.\n`);
    assert.deepEqual(t.rewritten, []);
  } finally {
    h.destroy();
  }
});

test('link picker: preserves user selected or typed text when non-empty', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor('See palit here.\n', t.host);
  try {
    h.selectText('palit');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pop = h.document.querySelector('.fwmd-link-popover');
    const textInput = pop.querySelector('.fwmd-link-text-input');
    const linkInput = pop.querySelector('.fwmd-link-input');
    assert.equal(textInput.value, 'palit');

    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({
      href: '/lexicon/palit',
      text: 'dictionary-headword',
      guid: GUID,
    });
    assert.equal(textInput.value, 'palit', 'must not overwrite existing user text');
    assert.equal(linkInput.value, '/lexicon/palit');
    h.pressKey(linkInput, 'Enter');
    assert.equal(h.editor.getText(), `See [palit](/lexicon/palit){guid=${GUID}} here.\n`);
    assert.deepEqual(t.rewritten, []);
  } finally {
    h.destroy();
  }
});

test('link picker: replacing an existing guid= link updates or clears guid and title', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor(`See [palit](/lexicon/palit "old"){guid=${GUID}} here.\n`, t.host);
  try {
    // Replace with new guid and clear title via empty string
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/other', guid: OTHER_GUID, title: '' });
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Enter');
    assert.equal(h.editor.getText(), `See [palit](/lexicon/other){guid=${OTHER_GUID}} here.\n`);

    // Pick a different href with no guid -> clears old guid
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: 'https://example.org/entry' });
    h.pressKey(h.document.querySelector('.fwmd-link-input'), 'Enter');
    assert.equal(h.editor.getText(), 'See [palit](https://example.org/entry) here.\n');
    assert.deepEqual(t.rewritten, []);
  } finally {
    h.destroy();
  }
});

test('link picker: stale guid safety clears picked guid when user manually edits URL afterwards', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor('See plain here.\n', t.host);
  try {
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pop = h.document.querySelector('.fwmd-link-popover');
    const linkInput = pop.querySelector('.fwmd-link-input');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/palit', guid: GUID });
    assert.equal(linkInput.value, '/lexicon/palit');

    // User edits URL manually away from picked href -> guid must not be written
    h.typeIn(linkInput, 'https://example.com');
    h.pressKey(linkInput, 'Enter');
    assert.equal(h.editor.getText(), 'See [plain](https://example.com) here.\n');
    assert.ok(!h.editor.getText().includes('guid='));
    assert.deepEqual(t.rewritten, []);
  } finally {
    h.destroy();
  }
});

test('link picker: cancel (null), rejection error, blur after finish, and close while pending', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor('See plain here.\n', t.host);
  try {
    // 1. Cancel (null) leaves fields unchanged, re-enables button, re-focuses URL input
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    let pop = h.document.querySelector('.fwmd-link-popover');
    let pickBtn = pop.querySelector('.fwmd-link-pick');
    let linkInput = pop.querySelector('.fwmd-link-input');
    h.typeIn(linkInput, 'https://kept.example');
    h.clickButton(pickBtn);
    await t.resolve(null);
    assert.equal(pickBtn.disabled, false);
    assert.equal(linkInput.value, 'https://kept.example');
    assert.equal(h.document.activeElement, linkInput);

    // 2. Rejected promise fails gracefully without leaving button stuck
    h.clickButton(pickBtn);
    assert.equal(pickBtn.disabled, true);
    await t.reject(new Error('picker failed'));
    assert.equal(pickBtn.disabled, false);
    assert.equal(linkInput.value, 'https://kept.example');
    assert.equal(h.document.activeElement, linkInput);
    assert.ok(h.document.querySelector('.fwmd-link-popover'));

    // 3. When no picker is pending, window blur dismisses the popover as before
    h.window.dispatchEvent(new h.window.Event('blur'));
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);

    // 4. Closing popover while picker promise is pending ignores the late result
    const beforeClose = h.editor.getText();
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Escape');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    await t.resolve({ href: '/lexicon/late', text: 'late', guid: GUID });
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    assert.equal(h.editor.getText(), beforeClose);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('setLink and setLinkWithText support string title (back-compat) and { guid, title } options', () => {
  const parsed = parseFwmd(`See [palit](/lexicon/palit "t"){guid=${GUID}} and plain.\n`);
  assert.ok(parsed.ok);
  let state = createFwmdEditorState(parsed.doc);

  // Move selection inside existing guid= link
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 7)));
  assert.deepEqual(getActiveLinkAttrs(state), {
    href: '/lexicon/palit',
    title: 't',
    guid: GUID,
  });

  // Back-compat string title replaces title and preserves guid
  setLink('/lexicon/palit', 'updated')(state, (tr) => {
    state = state.apply(tr);
  });
  assert.deepEqual(getActiveLinkAttrs(state), {
    href: '/lexicon/palit',
    title: 'updated',
    guid: GUID,
  });

  // Options object can clear both guid and title with null
  setLink('/lexicon/palit', { guid: null, title: null })(state, (tr) => {
    state = state.apply(tr);
  });
  assert.deepEqual(getActiveLinkAttrs(state), { href: '/lexicon/palit' });

  // setLinkWithText writes both guid and title onto a new link
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 15, 20)));
  setLinkWithText('word', '/lexicon/word', { guid: OTHER_GUID, title: 'gloss' })(state, (tr) => {
    state = state.apply(tr);
  });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 17)));
  assert.deepEqual(getActiveLinkAttrs(state), {
    href: '/lexicon/word',
    title: 'gloss',
    guid: OTHER_GUID,
  });
});

test('link picker: two editors in the same Document keep separate picker configs', async () => {
  const tA = createTrackedHost({ pickerKinds: ['link'] });
  const tB = createTrackedHost({ pickerKinds: ['link'] });
  const hA = mountTestEditor('See plain here.\n', tA.host);
  const containerB = hA.document.createElement('div');
  hA.document.body.appendChild(containerB);
  const editorB = createFwmdEditor(containerB, 'Other doc.\n', tB.host);
  try {
    // Destroying editor B must not wipe editor A's picker config or overwrite it
    hA.selectText('plain');
    hA.pressKey(hA.pmEl(), 'k', { ctrlKey: true });
    let pop = hA.document.querySelector('.fwmd-link-popover');
    assert.ok(pop);
    const pickBtn = pop.querySelector('.fwmd-link-pick');
    assert.ok(pickBtn);
    assert.equal(pickBtn.hidden, false);
    hA.clickButton(pickBtn);
    assert.equal(tA.requests.length, 1);
    assert.equal(tB.requests.length, 0);
    await tA.resolve({ href: '/lexicon/from-a', guid: GUID });
    hA.pressKey(pop.querySelector('.is-primary'), 'Enter');
    assert.equal(hA.editor.getText(), `See [plain](/lexicon/from-a){guid=${GUID}} here.\n`);

    editorB.destroy();
    containerB.remove();

    hA.setCursorAt('plain', 2);
    hA.pressKey(hA.pmEl(), 'k', { ctrlKey: true });
    pop = hA.document.querySelector('.fwmd-link-popover');
    const pickBtnAfter = pop.querySelector('.fwmd-link-pick');
    assert.ok(pickBtnAfter);
    assert.equal(pickBtnAfter.hidden, false);
    hA.clickButton(pickBtnAfter);
    assert.equal(tA.requests.length, 2);
    assert.equal(tB.requests.length, 0);
    await tA.resolve({ href: '/lexicon/after-b-destroyed', guid: OTHER_GUID });
    hA.pressKey(pop.querySelector('.is-primary'), 'Enter');
    assert.equal(
      hA.editor.getText(),
      `See [plain](/lexicon/after-b-destroyed){guid=${OTHER_GUID}} here.\n`,
    );
  } finally {
    editorB.destroy();
    containerB.remove();
    hA.destroy();
  }
});

test('link picker: malformed guid is ignored and never written', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor(`See plain and [palit](/lexicon/palit){guid=${GUID}}.\n`, t.host);
  try {
    // Braced .NET GUID on new link -> ignored
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    let pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/plain', guid: `{${GUID}}` });
    assert.equal(h.document.activeElement, pop.querySelector('.is-primary'));
    h.pressKey(pop.querySelector('.is-primary'), 'Enter');
    assert.ok(!h.editor.getText().includes(`{${GUID}}`));
    assert.equal(
      h.editor.getText(),
      `See [plain](/lexicon/plain) and [palit](/lexicon/palit){guid=${GUID}}.\n`,
    );

    // Replacing existing guid= link with malformed guid -> clears old guid without writing bad one
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/other', guid: 'not-a-guid' });
    h.pressKey(pop.querySelector('.is-primary'), 'Enter');
    assert.equal(h.editor.getText(), 'See [plain](/lexicon/plain) and [palit](/lexicon/other).\n');
    assert.deepEqual(t.rewritten, []);
  } finally {
    h.destroy();
  }
});

test('link picker: unsafe javascript: href is rejected and leaves input unchanged', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor('See plain here.\n', t.host);
  try {
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pop = h.document.querySelector('.fwmd-link-popover');
    const linkInput = pop.querySelector('.fwmd-link-input');
    const textInput = pop.querySelector('.fwmd-link-text-input');
    h.typeIn(linkInput, 'https://safe.example');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: 'javascript:alert(1)', text: 'evil', guid: GUID });
    assert.equal(linkInput.value, 'https://safe.example');
    assert.equal(textInput.value, 'plain');
    assert.equal(h.document.activeElement, linkInput);
    h.pressKey(linkInput, 'Enter');
    assert.equal(h.editor.getText(), 'See [plain](https://safe.example) here.\n');
    assert.ok(!h.editor.getText().includes('javascript:'));
    assert.ok(!h.editor.getText().includes('guid='));
  } finally {
    h.destroy();
  }
});

test('link picker: replacing a titled link with an untitled pick clears stale title', async () => {
  const t = createTrackedHost({ pickerKinds: ['link'] });
  const h = mountTestEditor(`See [palit](/lexicon/palit "to buy"){guid=${GUID}} here.\n`, t.host);
  try {
    // Same href with title omitted keeps existing title
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    let pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/palit', guid: OTHER_GUID });
    h.pressKey(pop.querySelector('.is-primary'), 'Enter');
    assert.equal(
      h.editor.getText(),
      `See [palit](/lexicon/palit "to buy"){guid=${OTHER_GUID}} here.\n`,
    );

    // Different href with title omitted clears stale title
    h.setCursorAt('palit', 2);
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    await t.resolve({ href: '/lexicon/other', guid: GUID });
    h.pressKey(pop.querySelector('.is-primary'), 'Enter');
    assert.equal(h.editor.getText(), `See [palit](/lexicon/other){guid=${GUID}} here.\n`);
    assert.deepEqual(t.rewritten, []);
  } finally {
    h.destroy();
  }
});

test('link picker: doc reload or selection change mid-pick discards result and calls onPickNotApplied', async () => {
  const notices = [];
  const t = createTrackedHost({
    pickerKinds: ['link'],
    onPickNotApplied: (msg) => notices.push(msg),
  });
  const h = mountTestEditor('See plain and other here.\n', t.host);
  const expectedMsg =
    'The picked link was not applied: the document or selection changed while the list was open.';
  try {
    // 1. Document reload (loadedSince closes popover) while picker pending
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    h.editor.setText('Reloaded plain and other here.\n');
    h.flushRaf();
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    await t.resolve({ href: '/lexicon/stale', guid: GUID });
    assert.equal(h.editor.getText(), 'Reloaded plain and other here.\n');
    assert.deepEqual(notices, [expectedMsg]);

    // 2. Selection moved while popover stays open and picker pending
    notices.length = 0;
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    h.clickButton(h.document.querySelector('.fwmd-link-pick'));
    h.selectText('other');
    assert.ok(h.document.querySelector('.fwmd-link-popover'));
    await t.resolve({ href: '/lexicon/stale-sel', guid: GUID });
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    assert.equal(h.editor.getText(), 'Reloaded plain and other here.\n');
    assert.deepEqual(notices, [expectedMsg]);

    // 3. Normal Escape cancel with unchanged doc does NOT call onPickNotApplied
    notices.length = 0;
    h.selectText('plain');
    h.pressKey(h.pmEl(), 'k', { ctrlKey: true });
    const pop = h.document.querySelector('.fwmd-link-popover');
    h.clickButton(pop.querySelector('.fwmd-link-pick'));
    h.pressKey(pop.querySelector('.fwmd-link-input'), 'Escape');
    assert.equal(h.document.querySelector('.fwmd-link-popover'), null);
    await t.resolve({ href: '/lexicon/cancelled', guid: GUID });
    assert.equal(h.editor.getText(), 'Reloaded plain and other here.\n');
    assert.deepEqual(notices, []);
  } finally {
    h.destroy();
  }
});
