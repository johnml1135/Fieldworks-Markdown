import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import * as fwmdEditor from '@fwmd/editor';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { fakeVscode } from './_fake-vscode.mjs';
import { pkgDir } from './_load.mjs';

const liveEditorPath = resolve(pkgDir, 'src/live-editor.ts');
const liveEditorBundle = buildSync({
  entryPoints: [liveEditorPath],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  packages: 'external',
  write: false,
}).outputFiles[0].text;

const clientBundle = buildSync({
  entryPoints: [resolve(pkgDir, 'src/webview/client.ts')],
  bundle: true,
  format: 'cjs',
  target: 'node22',
  write: false,
}).outputFiles[0].text;

function setupHost() {
  const fake = fakeVscode();
  const req = createRequire(liveEditorPath);
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', liveEditorBundle)(
    mod.exports,
    (id) => (id === 'vscode' ? fake.vscode : id === '@fwmd/editor' ? fwmdEditor : req(id)),
    mod,
  );
  const provider = new mod.exports.FwmdCustomEditorProvider({
    extensionUri: fake.vscode.Uri.file('/ext'),
    getWritingSystems: () => ({}),
    pickerRegistry: { kinds: () => [], onDidChange: () => ({ dispose() {} }), resolve: async () => null },
    customBlockRegistry: { onDidChange: () => ({ dispose() {} }), languages: () => [] },
    statusBarItem: { show() {}, hide() {} },
    onOpenAsText: () => {},
  });
  const openPanel = (doc, options) => {
    const panel = fake.panel(options);
    provider.resolveCustomTextEditor(doc, panel);
    return panel;
  };
  return { ...fake, provider, openPanel };
}

test('live-editor setDecorations isolates owners, projects UTF-16 offsets, skips invalid ranges, and accepts string URIs', () => {
  const h = setupHost();
  const { Range, Position } = h.vscode;
  const doc = h.open('/a.fw.md', 'one\r\ntwo three\r\n');
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  panel.posted.length = 0;

  // Empty/non-string owner ignored
  h.provider.setDecorations(doc.uri, '', [{ range: new Range(new Position(0, 0), new Position(0, 3)), style: 'box' }]);
  assert.deepEqual(panel.posted, []);

  h.provider.setDecorations(doc.uri, 'vern.marks', [
    { range: new Range(new Position(1, 0), new Position(1, 3)), style: 'box', color: 'editorWarning.foreground', hoverMessage: 'Look-alike' },
    { range: new Range(new Position(0, 1), new Position(0, 1)), style: 'underline' }, // empty -> skip
    { range: new Range(new Position(1, 5), new Position(1, 2)), style: 'underline' }, // inverted -> skip
  ]);
  h.provider.setDecorations(doc.uri.toString(), 'vern.lens', [
    { range: new Range(new Position(1, 4), new Position(1, 9)), style: 'underline', color: 'charts.blue' },
  ]);

  assert.deepEqual(panel.posted, [
    {
      type: 'setDecorations',
      owner: 'vern.marks',
      decorations: [
        { start: 5, end: 8, style: 'box', color: 'editorWarning.foreground', hoverMessage: 'Look-alike' },
      ],
    },
    {
      type: 'setDecorations',
      owner: 'vern.lens',
      decorations: [{ start: 9, end: 14, style: 'underline', color: 'charts.blue' }],
    },
  ]);

  // Clear one owner only
  panel.posted.length = 0;
  h.provider.setDecorations(doc.uri, 'vern.marks', []);
  assert.deepEqual(panel.posted, [{ type: 'setDecorations', owner: 'vern.marks', decorations: [] }]);
  h.provider.dispose();
});

test('live-editor replays stored decorations before open and in split views, does not replay on versionSync, and clears on doc close', () => {
  const h = setupHost();
  const { Range, Position } = h.vscode;
  const doc = h.open('/b.fw.md', 'hello world\n');

  // Set BEFORE any panel opens
  h.provider.setDecorations(doc.uri, 'vern.marks', [
    { range: new Range(new Position(0, 0), new Position(0, 5)), style: 'box' },
  ]);
  h.provider.setDecorations(doc.uri, 'vern.lens', [
    { range: new Range(new Position(0, 6), new Position(0, 11)), style: 'underline', color: '#123456' },
  ]);

  const first = h.openPanel(doc, { column: 1 });
  first.send({ type: 'ready' });
  const decosOf = (p) => p.posted.filter((m) => m.type === 'setDecorations');
  assert.deepEqual(decosOf(first), [
    { type: 'setDecorations', owner: 'vern.marks', decorations: [{ start: 0, end: 5, style: 'box' }] },
    { type: 'setDecorations', owner: 'vern.lens', decorations: [{ start: 6, end: 11, style: 'underline', color: '#123456' }] },
  ]);

  // Open a second split view -> replays both owners
  const second = h.openPanel(doc, { column: 2, active: false });
  second.send({ type: 'ready' });
  assert.deepEqual(decosOf(second), decosOf(first));

  // Clear vern.marks -> both split views receive clear
  first.posted.length = 0;
  second.posted.length = 0;
  h.provider.setDecorations(doc.uri, 'vern.marks', []);
  assert.deepEqual(decosOf(first), [{ type: 'setDecorations', owner: 'vern.marks', decorations: [] }]);
  assert.deepEqual(decosOf(second), [{ type: 'setDecorations', owner: 'vern.marks', decorations: [] }]);

  // versionSync (with or without remounted) must NOT replay stale pre-edit ranges from host
  first.posted.length = 0;
  first.send({ type: 'versionSync', version: 0, remounted: true });
  assert.deepEqual(decosOf(first), []);
  first.send({ type: 'versionSync', version: 1 });
  assert.deepEqual(decosOf(first), []);

  // Close panels while doc stays open -> kept for reopen
  first.close();
  second.close();
  const reopened = h.openPanel(doc, { column: 1 });
  reopened.send({ type: 'ready' });
  assert.equal(decosOf(reopened).length, 1);
  assert.equal(decosOf(reopened)[0].owner, 'vern.lens');

  // Close document -> cleared
  reopened.close();
  h.close(doc);
  const afterClose = h.openPanel(doc, { column: 1 });
  afterClose.send({ type: 'ready' });
  assert.deepEqual(decosOf(afterClose), []);

  // Also cleared when last panel closes and doc is no longer open in workspace
  h.provider.setDecorations(doc.uri, 'vern.marks', [
    { range: new Range(new Position(0, 0), new Position(0, 5)), style: 'box' },
  ]);
  afterClose.close();
  const afterLastPanel = h.openPanel(doc, { column: 1 });
  afterLastPanel.send({ type: 'ready' });
  assert.deepEqual(decosOf(afterLastPanel), []);

  h.provider.dispose();
});

test('webview client buffers decorations before mount, forwards live updates, and replays across remount', async () => {
  const { window } = new JSDOM('<div></div>');
  const root = window.document.querySelector('div');
  const mod = { exports: {} };
  new Function('exports', 'module', clientBundle)(mod.exports, mod);
  const { mountWebviewClient } = mod.exports;

  let deliver;
  const calls = [];
  const client = mountWebviewClient(root, {
    postMessage() {},
    onMessage(handler) {
      deliver = handler;
      return () => {};
    },
    createEditor() {
      const mountCalls = [];
      calls.push(mountCalls);
      return {
        getText: () => '```mermaid\ngraph TD;\n```\n',
        setText() {},
        setEditable() {},
        setControls() {},
        openMenuSearch() {},
        setFormatRowOpen() {},
        setWritingSystems() {},
        setDiagnostics() {},
        setDecorations(owner, decorations) {
          mountCalls.push([owner, decorations]);
        },
        revealRange() {},
        getViewState: () => null,
        setCaretAtPoint() {},
        scrollToSource() {},
        applyEdits: () => true,
        getActiveWritingSystem: () => null,
        toggleWritingSystem: () => false,
        exitWritingSystem: () => false,
        insertGlossExample: () => false,
        focus() {},
        destroy() {},
      };
    },
  });

  // Arrives BEFORE init
  deliver({
    type: 'setDecorations',
    owner: 'vern.marks',
    decorations: [{ start: 0, end: 3, style: 'box' }],
  });
  deliver({
    type: 'setDecorations',
    owner: 'vern.lens',
    decorations: [{ start: 4, end: 7, style: 'underline', color: 'charts.blue' }],
  });

  // Mount editor -> replays both owners
  deliver({
    type: 'init',
    text: '```mermaid\ngraph TD;\n```\n',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    ['vern.marks', [{ start: 0, end: 3, style: 'box' }]],
    ['vern.lens', [{ start: 4, end: 7, style: 'underline', color: 'charts.blue' }]],
  ]);

  // Clear vern.marks live
  deliver({ type: 'setDecorations', owner: 'vern.marks', decorations: [] });
  assert.deepEqual(calls[0].at(-1), ['vern.marks', []]);

  // Trigger remount via setCustomBlockLanguages -> only vern.lens replays
  deliver({ type: 'setCustomBlockLanguages', languages: ['mermaid'] });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], [
    ['vern.lens', [{ start: 4, end: 7, style: 'underline', color: 'charts.blue' }]],
  ]);

  await sleep(1);
  client.dispose();
  window.close();
});

test('live-editor setText followed by versionSync does not replay stale ranges', () => {
  const h = setupHost();
  const { Range, Position } = h.vscode;
  const doc = h.open('/c.fw.md', 'alpha beta\n');
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  panel.posted.length = 0;

  h.provider.setDecorations(doc.uri, 'vern.marks', [
    { range: new Range(new Position(0, 6), new Position(0, 10)), style: 'box' },
  ]);
  panel.posted.length = 0;

  // External edit prepends two lines; host sends setText, webview acknowledges with versionSync.
  doc.edit([{ from: 0, to: 0, insert: 'first line\n\n' }]);
  assert.deepEqual(
    panel.posted.filter((m) => m.type === 'setText').length,
    1,
  );
  panel.posted.length = 0;
  panel.send({ type: 'versionSync', version: 1 });

  assert.deepEqual(
    panel.posted.filter((m) => m.type === 'setDecorations'),
    [],
  );
  h.provider.dispose();
});

test('live-editor canonicalizes string URIs via Uri.parse and ignores never-opened URIs', () => {
  const h = setupHost();
  const { Range, Position, Uri } = h.vscode;
  const canonical = 'file:///c%3A/dir/my%20file.fw.md';
  const origParse = Uri.parse;
  Uri.parse = (raw) => {
    if (raw === ':::invalid:::') throw new Error('invalid uri');
    const normalized = raw
      .replace('file:///C:/', 'file:///c%3A/')
      .replace(/ /g, '%20');
    return origParse(normalized);
  };

  try {
    const doc = h.open('/c%3A/dir/my%20file.fw.md', 'hello world\n');
    assert.equal(doc.uri.toString(), canonical);
    const panel = h.openPanel(doc);
    panel.send({ type: 'ready' });
    panel.posted.length = 0;

    // Non-canonical Windows/unencoded string URI matches the open session.
    h.provider.setDecorations('file:///C:/dir/my file.fw.md', 'vern.marks', [
      { range: new Range(new Position(0, 0), new Position(0, 5)), style: 'box' },
    ]);
    assert.deepEqual(panel.posted, [
      {
        type: 'setDecorations',
        owner: 'vern.marks',
        decorations: [{ start: 0, end: 5, style: 'box' }],
      },
    ]);

    // Invalid string URI does not throw or post.
    panel.posted.length = 0;
    assert.doesNotThrow(() => {
      h.provider.setDecorations(':::invalid:::', 'vern.marks', [
        { range: new Range(new Position(0, 0), new Position(0, 5)), style: 'box' },
      ]);
    });
    assert.deepEqual(panel.posted, []);

    // Never-opened URI is ignored and not retained for a later open.
    const ghostUri = Uri.file('/never-opened.fw.md');
    h.provider.setDecorations(ghostUri, 'vern.lens', [
      { range: new Range(new Position(0, 0), new Position(0, 5)), style: 'underline' },
    ]);
    const ghostDoc = h.open('/never-opened.fw.md', 'hello world\n');
    const ghostPanel = h.openPanel(ghostDoc);
    ghostPanel.send({ type: 'ready' });
    assert.deepEqual(
      ghostPanel.posted.filter((m) => m.type === 'setDecorations'),
      [],
    );
  } finally {
    Uri.parse = origParse;
    h.provider.dispose();
  }
});
