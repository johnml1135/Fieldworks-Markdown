import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import * as fwmdEditor from '@fwmd/editor';
import { computeMinimalChanges } from '@fwmd/editor/text-change';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { loadTs, pkgDir } from './_load.mjs';
import { sameNode } from '../../editor/test/_same-node.mjs';

const {
  PickerRegistry,
  CustomBlockRegistry,
  getCustomTabUri,
  isFwmdCustomViewType,
  pickLiveViewType,
  isDiagnosticRevealSelection,
} = loadTs('src/live-registries.ts');
const { LiveSessionSync } = loadTs('src/live-session-sync.ts');
const { hasMatchingCodeBlockFence } = loadTs('src/webview/custom-block-match.ts');

function loadWebviewClient() {
  const absPath = resolve(pkgDir, 'src/webview/client.ts');
  const res = buildSync({
    entryPoints: [absPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    packages: 'external',
    write: false,
  });
  const baseReq = createRequire(absPath);
  const customReq = (specifier) => {
    if (specifier === '@fwmd/editor') return fwmdEditor;
    return baseReq(specifier);
  };
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', res.outputFiles[0].text);
  fn(mod.exports, customReq, mod, absPath, dirname(absPath));
  return mod.exports;
}

const { mountWebviewClient } = loadWebviewClient();

test('PickerRegistry register, resolve, dispose, and a throwing provider', async () => {
  const reg = new PickerRegistry();
  assert.equal(reg.has('link'), false);
  assert.equal(await reg.resolve({ kind: 'link' }, { documentUri: 'file:///a.fw.md' }), null);

  const sub1 = reg.register('link', (req) => ({
    href: `entry:${req.query ?? ''}`,
    text: 'Entry',
  }));
  assert.equal(reg.has('link'), true);
  assert.deepEqual(
    await reg.resolve({ kind: 'link', query: 'house' }, { documentUri: 'file:///a.fw.md' }),
    { href: 'entry:house', text: 'Entry' },
  );

  // Later registration takes precedence and restores earlier on dispose
  const sub2 = reg.register('link', async () => {
    throw new Error('companion picker failed');
  });
  await assert.rejects(reg.resolve({ kind: 'link' }, { documentUri: 'file:///a.fw.md' }), /companion picker failed/);

  sub2.dispose();
  // Idempotent dispose
  sub2.dispose();
  assert.deepEqual(
    await reg.resolve({ kind: 'link', query: 'tree' }, { documentUri: 'file:///a.fw.md' }),
    { href: 'entry:tree', text: 'Entry' },
  );

  // A synchronous throw rejects too
  const sub3 = reg.register('morpheme', () => {
    throw new Error('sync boom');
  });
  await assert.rejects(
    reg.resolve({ kind: 'morpheme', word: 'abc' }, { documentUri: 'file:///a.fw.md' }),
    /sync boom/,
  );
  sub3.dispose();
  sub1.dispose();
  assert.equal(reg.has('link'), false);
  reg.dispose();
});

test('CustomBlockRegistry register, resolve, languages, and throwing renderer isolation', async () => {
  const reg = new CustomBlockRegistry();
  let changes = 0;
  reg.onDidChange(() => {
    changes++;
  });

  const sub1 = reg.register('Motif', (req) => ({
    text: `motif:${req.body.trim()}`,
  }));
  assert.equal(changes, 1);
  assert.deepEqual(reg.languages(), ['motif']);

  const sub2 = reg.register('motif', () => {
    throw new Error('renderer crashed');
  });
  assert.equal(changes, 2);

  // Throwing renderer is skipped and falls back to earlier renderer
  assert.deepEqual(
    await reg.resolve({
      language: 'MOTIF',
      info: 'motif',
      body: '  hello  ',
      editable: true,
      documentUri: 'file:///a.fw.md',
    }),
    { text: 'motif:hello' },
  );

  sub2.dispose();
  sub1.dispose();
  assert.deepEqual(reg.languages(), []);
  assert.equal(changes, 4);
  reg.dispose();
});

test('isDiagnosticRevealSelection checks exact non-empty range matches', () => {
  const diags = [
    { start: { line: 4, character: 2 }, end: { line: 4, character: 10 } },
    { range: { start: { line: 8, character: 0 }, end: { line: 8, character: 15 } } },
  ];

  assert.equal(
    isDiagnosticRevealSelection(
      { start: { line: 4, character: 2 }, end: { line: 4, character: 10 } },
      diags,
    ),
    true,
  );
  assert.equal(
    isDiagnosticRevealSelection(
      { start: { line: 8, character: 0 }, end: { line: 8, character: 15 } },
      diags,
    ),
    true,
  );
  assert.equal(
    isDiagnosticRevealSelection(
      { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } },
      diags,
    ),
    false,
  );
  assert.equal(
    isDiagnosticRevealSelection(
      { start: { line: 4, character: 2 }, end: { line: 4, character: 2 } },
      diags,
    ),
    false,
  );
  assert.equal(
    isDiagnosticRevealSelection(
      { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      [{ start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }],
    ),
    false,
  );
});

test('computeMinimalChanges handles identical strings, middle edits, and surrogate pairs', () => {
  assert.deepEqual(computeMinimalChanges('hello', 'hello'), []);

  const [edit] = computeMinimalChanges('abc def ghi', 'abc XYZ ghi');
  assert.deepEqual(edit, { from: 4, to: 7, insert: 'XYZ' });

  // Surrogate pair boundary: changing from 'a😀b' to 'a😁b' must replace whole surrogate pair
  const before = 'a😀b';
  const after = 'a😁b';
  const [emojiEdit] = computeMinimalChanges(before, after);
  assert.ok(emojiEdit);
  const reconstructed = before.slice(0, emojiEdit.from) + emojiEdit.insert + before.slice(emojiEdit.to);
  assert.equal(reconstructed, after);
});

test('LiveSessionSync fast-path single step vs multi-step coalescing', () => {
  const sync = new LiveSessionSync('hello world');
  sync.markReady('hello world');

  // Single step with multiple non-contiguous changes uses fast-path exact changes
  const fastChanges = [
    { from: 0, to: 1, insert: 'H' },
    { from: 6, to: 7, insert: 'W' },
  ];
  sync.onWebviewChange('Hello World', fastChanges, 1);
  const fastPlan = sync.beginApply('hello world');
  assert.equal(fastPlan.kind, 'apply');
  assert.deepEqual(fastPlan.changes, fastChanges);
  const fastSettlement = sync.finishApply(true, 'Hello World', true);
  assert.equal(fastSettlement.action, null);
  assert.equal(fastSettlement.continueLoop, true);
  assert.equal(sync.hasPendingChanges, false);

  // Multiple queued steps coalesce via computeMinimalChanges
  sync.onWebviewChange('Hello World!', [{ from: 11, to: 11, insert: '!' }], 2);
  sync.onWebviewChange('Hello World!!', [{ from: 12, to: 12, insert: '!' }], 3);
  const coalescedPlan = sync.beginApply('Hello World');
  assert.equal(coalescedPlan.kind, 'apply');
  assert.deepEqual(coalescedPlan.changes, [{ from: 11, to: 11, insert: '!!' }]);
  const coalescedSettlement = sync.finishApply(true, 'Hello World!!', true);
  assert.equal(coalescedSettlement.action, null);
  assert.equal(sync.hasPendingChanges, false);
});

test('LiveSessionSync suppresses own echo during and after applyEdit', () => {
  const sync = new LiveSessionSync('alpha');
  sync.markReady('alpha');

  sync.onWebviewChange('alpha beta', [{ from: 5, to: 5, insert: ' beta' }], 1);
  const plan = sync.beginApply('alpha');
  assert.equal(plan.kind, 'apply');

  // Host fires onDidChangeTextDocument for our own in-flight target
  const duringEcho = sync.onHostDocumentChanged('alpha beta', true);
  assert.deepEqual(duringEcho, { action: null, cancelDebounce: false });

  const settlement = sync.finishApply(true, 'alpha beta', true);
  assert.deepEqual(settlement, { action: null, continueLoop: true });

  // Late/duplicate host notification matching lastAppliedText is also suppressed
  const idleEcho = sync.onHostDocumentChanged('alpha beta', true);
  assert.deepEqual(idleEcho, { action: null, cancelDebounce: false });
});

test('LiveSessionSync reconciles external onHostDocumentChanged racing with in-flight applyEdit', () => {
  const sync = new LiveSessionSync('initial');
  sync.markReady('initial');

  // Webview queues an edit (version 1) and starts applying
  sync.onWebviewChange('webview-edit', [{ from: 0, to: 7, insert: 'webview-edit' }], 1);
  assert.equal(sync.beginApply('initial').kind, 'apply');
  assert.equal(sync.diagnosticsVersion, 0);

  // External host change arrives while applyEdit is still in flight
  const duringRace = sync.onHostDocumentChanged('external-edit', true);
  assert.deepEqual(duringRace, { action: null, cancelDebounce: true });
  // Version bumped for the external edit
  const externalVersion = sync.diagnosticsVersion;
  assert.equal(externalVersion, 2);

  // Even if applyEdit resolves with applied=true, finishApply must NOT clobber
  // external-edit or its version, and MUST emit setText to resync the webview
  const settlement = sync.finishApply(true, 'external-edit', true);
  assert.deepEqual(settlement, {
    action: { type: 'setText', text: 'external-edit', editable: true, rev: 2 },
    continueLoop: false,
  });
  assert.equal(sync.diagnosticsVersion, externalVersion);
  assert.equal(sync.hasPendingChanges, false);

  // External change back to pre-apply text during in-flight apply must not be swallowed
  sync.onWebviewChange('webview-edit-2', [{ from: 0, to: 13, insert: 'webview-edit-2' }], 3);
  assert.equal(sync.beginApply('external-edit').kind, 'apply');
  const revertedBack = sync.onHostDocumentChanged('external-edit', true);
  assert.equal(revertedBack.cancelDebounce, true);
  const revertSettlement = sync.finishApply(false, 'external-edit', true);
  assert.deepEqual(revertSettlement, {
    action: { type: 'setText', text: 'external-edit', editable: true, rev: 4 },
    continueLoop: false,
  });
});

test('LiveSessionSync reverts webview and clears queue when applyEdit is rejected', () => {
  const sync = new LiveSessionSync('read-only');
  sync.markReady('read-only');

  sync.onWebviewChange('attempted-edit', [{ from: 0, to: 9, insert: 'attempted-edit' }], 1);
  const plan = sync.beginApply('read-only');
  assert.equal(plan.kind, 'apply');

  // Webview queued another step while apply was in flight
  sync.onWebviewChange('attempted-edit-2', [{ from: 14, to: 14, insert: '-2' }], 2);

  const settlement = sync.finishApply(false, 'read-only', false);
  assert.deepEqual(settlement, {
    action: { type: 'setText', text: 'read-only', editable: false, rev: 1 },
    continueLoop: false,
  });
  assert.equal(sync.hasPendingChanges, false);
});

test('LiveSessionSync flush-epoch coordination drops stale flushDone and accepts current epoch', async () => {
  const sync = new LiveSessionSync('doc');
  assert.equal(sync.shouldRequestFlush(true, true), false); // not ready yet

  sync.markReady('doc');
  assert.equal(sync.shouldRequestFlush(true, false), false);
  assert.equal(sync.shouldRequestFlush(true, true), true);
  assert.equal(sync.shouldRequestFlush(false, true), false);

  sync.onWebviewChange('doc2', [{ from: 3, to: 3, insert: '2' }], 1);
  assert.equal(sync.shouldRequestFlush(true, false), true); // hasPendingChanges

  let settled1;
  const p1 = new Promise((resolve) => {
    settled1 = resolve;
  });
  const req1 = sync.beginFlushRequest(settled1);

  // Host change bumps epoch and resolves in-flight waiter with undefined
  const hostResult = sync.onHostDocumentChanged('external', true);
  assert.equal(hostResult.action?.type, 'setText');
  assert.equal(await p1, undefined);
  assert.equal(sync.completeFlushRequest(req1.id, 'stale text'), false);

  // Fresh request in new epoch succeeds and updates pending text
  let settled2;
  const p2 = new Promise((resolve) => {
    settled2 = resolve;
  });
  const req2 = sync.beginFlushRequest(settled2);
  assert.equal(sync.completeFlushRequest(req2.id, 'flushed text'), true);
  assert.equal(await p2, 'flushed text');
  assert.equal(sync.hasPendingChanges, true);

  // Cancel prevents late completion
  const req3 = sync.beginFlushRequest(() => {});
  sync.cancelFlushRequest(req3.id);
  assert.equal(sync.completeFlushRequest(req3.id, 'too late'), false);
});

test('LiveSessionSync pins diagnosticsVersion while local edits are pending', () => {
  const sync = new LiveSessionSync('v0');
  sync.markReady('v0');
  assert.equal(sync.diagnosticsVersion, 0);

  // Local edit bumps latestWebviewVersion to 1 while appliedWebviewVersion remains 0
  sync.onWebviewChange('v1', [{ from: 1, to: 2, insert: '1' }], 1);
  assert.equal(sync.diagnosticsVersion, 0);

  // versionSync during pending local edits must not prematurely advance applied version
  assert.equal(sync.syncWebviewVersion(1), 0);

  // Applying and finishing unpins diagnosticsVersion to 1
  assert.equal(sync.beginApply('v0').kind, 'apply');
  sync.finishApply(true, 'v1', true);
  assert.equal(sync.diagnosticsVersion, 1);

  // Idle versionSync advances diagnosticsVersion
  assert.equal(sync.syncWebviewVersion(5), 5);
});

test('LiveSessionSync hover command allowlist and pure JSON argument decoding', () => {
  const sync = new LiveSessionSync('doc');
  const arrayUri = 'command:vern.showAnalysis?%5B%22word%22%2C2%5D';
  const objUri = 'command:vern.inspect?%7B%22id%22%3A7%7D';
  const noArgsUri = 'command:vern.ping';
  const badJsonUri = 'command:vern.broken?%7Bbad';
  const emptyCmdUri = 'command:?%5B%5D';
  const disallowedUri = 'command:evil.run?%5B%5D';

  sync.setAllowedHoverCommands([arrayUri, objUri, noArgsUri, badJsonUri, emptyCmdUri]);

  assert.deepEqual(sync.resolveHoverCommand(arrayUri), {
    commandId: 'vern.showAnalysis',
    args: ['word', 2],
  });
  assert.deepEqual(sync.resolveHoverCommand(objUri), {
    commandId: 'vern.inspect',
    args: [{ id: 7 }],
  });
  assert.deepEqual(sync.resolveHoverCommand(noArgsUri), {
    commandId: 'vern.ping',
    args: [],
  });
  assert.equal(sync.resolveHoverCommand(badJsonUri), null);
  assert.equal(sync.resolveHoverCommand(emptyCmdUri), null);
  assert.equal(sync.resolveHoverCommand(disallowedUri), null);

  sync.clearAllowedHoverCommands();
  assert.equal(sync.resolveHoverCommand(arrayUri), null);
});

test('getCustomTabUri, isFwmdCustomViewType, and pickLiveViewType support fw.md and plain .md', () => {
  assert.equal(
    getCustomTabUri(
      { viewType: 'fwmd.liveEditor', uri: { toString: () => 'file:///a.fw.md' } },
      'fwmd.liveEditor',
    ),
    'file:///a.fw.md',
  );
  assert.equal(
    getCustomTabUri(
      { viewType: 'fwmd.liveEditorMarkdown', uri: { toString: () => 'file:///b.md' } },
      ['fwmd.liveEditor', 'fwmd.liveEditorMarkdown'],
    ),
    'file:///b.md',
  );
  assert.equal(isFwmdCustomViewType('fwmd.liveEditor'), true);
  assert.equal(isFwmdCustomViewType('fwmd.liveEditorMarkdown'), true);
  assert.equal(isFwmdCustomViewType('default'), false);
  assert.equal(pickLiveViewType({ path: '/notes/sample.fw.md' }), 'fwmd.liveEditor');
  assert.equal(pickLiveViewType({ path: '/notes/README.md' }), 'fwmd.liveEditorMarkdown');
  assert.equal(
    getCustomTabUri({ uri: { toString: () => 'file:///a.fw.md' } }, 'fwmd.liveEditor'),
    undefined,
  );
  assert.equal(
    getCustomTabUri(
      { viewType: 'other.editor', uri: { toString: () => 'file:///a.fw.md' } },
      'fwmd.liveEditor',
    ),
    undefined,
  );
});

test('hasMatchingCodeBlockFence detects fenced blocks matching newly registered languages', () => {
  const langs = new Set(['motif', 'chart']);
  assert.equal(hasMatchingCodeBlockFence('# Title\n\n```Motif\nbody\n```', langs), true);
  assert.equal(hasMatchingCodeBlockFence('~~~{.chart #c1}\ndata\n~~~', langs), true);
  assert.equal(hasMatchingCodeBlockFence('```javascript\nconsole.log(1)\n```', langs), false);
  assert.equal(hasMatchingCodeBlockFence('Inline `motif` code only', langs), false);
});

test('hasMatchingCodeBlockFence uses markdown-it-fwmd rules rather than line/attribute regexes', () => {
  const langs = new Set(['motif', 'chart']);
  // Fence syntax nested inside a longer outer code fence is content, not a fence.
  assert.equal(hasMatchingCodeBlockFence('````markdown\n```motif\nbody\n```\n````', langs), false);
  // Quoted attribute value containing `.motif` is not a class.
  assert.equal(hasMatchingCodeBlockFence('```{data=".motif"}\nbody\n```', langs), false);
  // First class wins over a quoted `.motif` value.
  assert.equal(hasMatchingCodeBlockFence('~~~{#c1 .chart data=".motif"}\ndata\n~~~', new Set(['motif'])), false);
  assert.equal(hasMatchingCodeBlockFence('~~~{#c1 .chart data=".motif"}\ndata\n~~~', new Set(['chart'])), true);
  // Explicit info word wins over trailing class attribute (matches CustomBlockNodeView).
  assert.equal(hasMatchingCodeBlockFence('~~~python {.chart}\npass\n~~~', new Set(['chart'])), false);
  assert.equal(hasMatchingCodeBlockFence('~~~python {.chart}\npass\n~~~', new Set(['python'])), true);
  // Fences inside fenced divs and blockquotes still match.
  assert.equal(hasMatchingCodeBlockFence('::: {.note}\n```motif\nbody\n```\n:::', langs), true);
  assert.equal(hasMatchingCodeBlockFence('> ```chart\n> data\n> ```', langs), true);
});

test('LiveSessionSync dispose(), beginApply/finishApply edge branches, and parseCommandUri edge cases', async () => {
  const sync = new LiveSessionSync('base');

  // Pre-ready host change suppresses setText action
  assert.deepEqual(sync.onHostDocumentChanged('pre-ready', true), {
    action: null,
    cancelDebounce: true,
  });
  assert.equal(sync.beginApply('pre-ready').kind, 'noop');

  sync.markReady('base');
  assert.equal(sync.completeFlushRequest(999, 'missing'), false);

  // beginApply / finishApply in-flight guards
  assert.throws(() => sync.finishApply(true, 'base', true), /no apply is in flight/);
  sync.onWebviewChange('next', [{ from: 0, to: 4, insert: 'next' }], 1);
  assert.equal(sync.beginApply('base').kind, 'apply');
  assert.throws(() => sync.beginApply('base'), /already in flight/);

  // finishApply(true) with unexpected settledDocText reconciles to host
  assert.deepEqual(sync.finishApply(true, 'host-changed', true), {
    action: { type: 'setText', text: 'host-changed', editable: true, rev: 1 },
    continueLoop: false,
  });
  assert.equal(sync.isApplying, false);

  // Unchanged host change returns null action and cancelDebounce: false
  assert.deepEqual(sync.onHostDocumentChanged('host-changed', true), {
    action: null,
    cancelDebounce: false,
  });

  // Single step with empty changes and mismatched prevText falls back to computeMinimalChanges
  sync.onWebviewChange('host-changed!', [], 2);
  const diffPlan = sync.beginApply('host-changed');
  assert.equal(diffPlan.kind, 'apply');
  assert.deepEqual(diffPlan.changes, [{ from: 12, to: 12, insert: '!' }]);
  assert.deepEqual(sync.finishApply(true, 'host-changed!', true), {
    action: null,
    continueLoop: true,
  });

  // parseCommandUri edge cases
  const uris = [
    'https://example.com',
    'command://authority/vern.fromHost?%5B1%5D',
    'command:/vern.slash#section',
    'command:%E0%A4%A?42',
    'command:vern.badPercentQuery?%E0%A4%A',
  ];
  sync.setAllowedHoverCommands(uris);
  assert.equal(sync.resolveHoverCommand('https://example.com'), null);
  assert.deepEqual(sync.resolveHoverCommand('command://authority/vern.fromHost?%5B1%5D'), {
    commandId: 'vern.fromHost',
    args: [1],
  });
  assert.deepEqual(sync.resolveHoverCommand('command:/vern.slash#section'), {
    commandId: 'vern.slash',
    args: [],
  });
  assert.deepEqual(sync.resolveHoverCommand('command:%E0%A4%A?42'), {
    commandId: '%E0%A4%A',
    args: [42],
  });
  assert.equal(sync.resolveHoverCommand('command:vern.badPercentQuery?%E0%A4%A'), null);

  // dispose() with pending changes resolves flush waiters and returns true once
  let waiterResult = 'unset';
  sync.onWebviewChange('dirty', [{ from: 0, to: 13, insert: 'dirty' }], 3);
  sync.beginFlushRequest((val) => {
    waiterResult = val;
  });
  assert.equal(sync.dispose(), true);
  assert.equal(sync.disposed, true);
  assert.equal(waiterResult, undefined);
  assert.equal(sync.dispose(), false);
  assert.equal(sync.shouldRequestFlush(true, true), false);
  assert.deepEqual(sync.onHostDocumentChanged('after-dispose', true), {
    action: null,
    cancelDebounce: true,
  });
  assert.equal(sync.resolveHoverCommand('command:/vern.slash#section'), null);

  const cleanSync = new LiveSessionSync('clean');
  cleanSync.markReady('clean');
  assert.equal(cleanSync.dispose(), false);
});

function createWebviewHarness(opts = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>');
  const root = dom.window.document.getElementById('app');
  const posted = [];
  const listeners = new Set();
  const mountCalls = [];
  const htmlRenderCalls = [];

  const createEditor = (container, initialText, editorOpts) => {
    let text = initialText;
    let editable = editorOpts.editable;
    let writingSystems = editorOpts.writingSystems;
    let controls = editorOpts.controls;
    let activeWs = { tag: 'en', kind: 'analysis', effective: { tag: 'en', dir: 'ltr' } };
    const diagnostics = [];
    const revealed = [];
    const commands = [];
    const ignoredSources = [...(editorOpts.ignoreDiagnosticSourcesInVernacular ?? [])];

    const instance = {
      container,
      opts: editorOpts,
      diagnostics,
      revealed,
      commands,
      ignoredSources,
      destroyed: false,
      getText: () => text,
      setText: (next) => {
        text = next;
      },
      setEditable: (next) => {
        editable = next;
      },
      isEditable: () => editable,
      setControls: (next) => {
        controls = next;
      },
      getControls: () => controls,
      setWritingSystems: (next) => {
        writingSystems = next;
      },
      getWritingSystems: () => writingSystems,
      setIgnoreDiagnosticSourcesInVernacular: (sources) => {
        ignoredSources.splice(0, ignoredSources.length, ...sources);
      },
      setDiagnostics: (diags, version) => {
        diagnostics.push({ diags, version });
      },
      revealRange: (from, to) => {
        revealed.push({ from, to });
      },
      focus: () => {},
      toggleWritingSystem: (arg) => {
        commands.push(['toggleWritingSystem', arg]);
      },
      exitWritingSystem: () => {
        commands.push(['exitWritingSystem']);
      },
      insertGlossExample: () => {
        commands.push(['insertGlossExample']);
      },
      getActiveWritingSystem: () => activeWs,
      setActiveWritingSystem: (next) => {
        activeWs = next;
      },
      destroy: () => {
        instance.destroyed = true;
      },
    };
    mountCalls.push(instance);
    return instance;
  };

  const handle = mountWebviewClient(root, {
    postMessage: (msg) => posted.push(msg),
    onMessage: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    createEditor,
    renderSanitizedHtml: (target, html, policy) => {
      htmlRenderCalls.push({ target, html, policy });
      target.innerHTML = html;
    },
    requestTimeoutMs: opts.requestTimeoutMs,
    pickerTimeoutMs: opts.pickerTimeoutMs,
  });

  return {
    dom,
    root,
    posted,
    mountCalls,
    htmlRenderCalls,
    handle,
    send: (msg) => {
      for (const fn of [...listeners]) fn(msg);
    },
    latestEditor: () => mountCalls.at(-1),
  };
}

const INIT = { type: 'init', text: '---\nfwmd: 1\n---\nHello', editable: true, writingSystems: {}, diagnostics: [] };
const later = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page whose editor is one editable box, with the frame's focus set by hand. */
function focusHarness(focused) {
  const h = createWebviewHarness();
  const doc = h.dom.window.document;
  const frame = { focused };
  doc.hasFocus = () => frame.focused;
  const box = doc.createElement('textarea');
  doc.body.appendChild(box);
  h.send(INIT);
  const editor = h.latestEditor();
  editor.focus = () => box.focus();
  return { ...h, doc, box, frame, editor, focusFrame: () => h.dom.window.dispatchEvent(new h.dom.window.Event('focus')) };
}

test('the text gets the keyboard when the frame does, and not from another field', async () => {
  const h = focusHarness(false);
  h.focusFrame();
  await later();
  sameNode(h.doc.activeElement, h.doc.body, 'a frame without the focus takes none');
  h.frame.focused = true;
  h.focusFrame();
  await later();
  sameNode(h.doc.activeElement, h.box);
  const other = h.doc.createElement('input');
  h.doc.body.appendChild(other);
  other.focus();
  h.focusFrame();
  await later();
  sameNode(h.doc.activeElement, other);
  h.handle.dispose();
});

test('a reveal that wants the keyboard is reported once the frame has it', async () => {
  const h = focusHarness(false);
  h.editor.getViewState = () => ({ anchor: 3, head: 9, visible: [] });
  const reports = () => h.posted.filter((m) => m.revealed);
  h.send({ type: 'revealRange', from: 3, to: 9, focus: true, id: 7 });
  assert.equal(reports().length, 0);
  h.frame.focused = true;
  h.focusFrame();
  await later();
  assert.deepEqual(reports().map((m) => m.revealed), [7]);
  assert.equal(h.editor.revealed.length, 2, 'the reveal is done again, now that it can keep the focus');
  h.send({ type: 'revealRange', from: 3, to: 9, focus: false, id: 8 });
  assert.deepEqual(reports().map((m) => m.revealed), [7, 8]);
  h.handle.dispose();
});

test('mountWebviewClient handles init, commands, diagnostics, writing systems, flushRequest, openAsText, and hoverCommand', () => {
  const h = createWebviewHarness();

  assert.deepEqual(h.posted, [{ type: 'ready' }]);
  h.send({ type: 'flushRequest', id: 1 });
  assert.deepEqual(h.posted.at(-1), { type: 'flushDone', id: 1, text: '', rev: 0 });

  h.send({
    type: 'init',
    text: '---\nfwmd: 1\n---\nHello',
    editable: true,
    writingSystems: { seh: { font: 'Andika' } },
    diagnostics: [{ from: 0, to: 1, severity: 'error', message: 'bad', source: 'fwmd' }],
    diagnosticsVersion: 1,
    ignoreDiagnosticSourcesInVernacular: ['cSpell'],
  });

  const ed = h.latestEditor();
  assert.ok(ed);
  assert.equal(ed.diagnostics.length, 1);
  assert.equal(h.posted.at(-1)?.type, 'activeWs');

  ed.opts.onRequestNativeSource?.();
  assert.deepEqual(h.posted.at(-1), { type: 'openAsText' });

  ed.opts.onOpenLink?.('https://example.org/docs');
  assert.deepEqual(h.posted.at(-1), { type: 'openLink', href: 'https://example.org/docs' });

  ed.opts.onHoverCommand('command:vern.inspect?%5B1%5D');
  assert.deepEqual(h.posted.at(-1), {
    type: 'hoverCommand',
    uri: 'command:vern.inspect?%5B1%5D',
  });

  h.send({ type: 'setWritingSystems', writingSystems: { ar: { direction: 'rtl' } } });
  assert.deepEqual(ed.getWritingSystems(), { ar: { direction: 'rtl' } });
  assert.equal(h.posted.at(-1)?.type, 'activeWs');

  h.send({ type: 'setIgnoreDiagnosticSources', sources: ['cSpell', 'ltex'] });
  assert.deepEqual(ed.ignoredSources, ['cSpell', 'ltex']);

  assert.equal(ed.getControls(), 'fewer');
  h.send({ type: 'setControls', controls: 'more' });
  assert.equal(ed.getControls(), 'more');
  h.send({ type: 'setControls', controls: 'fewer' });
  assert.equal(ed.getControls(), 'fewer');

  h.send({
    type: 'setDiagnostics',
    diagnostics: [{ from: 1, to: 2, severity: 'warning', message: 'w', source: 'fwmd' }],
    version: 2,
  });
  assert.equal(ed.diagnostics.length, 2);

  h.send({ type: 'revealRange', from: 3, to: 9 });
  assert.deepEqual(ed.revealed, [{ from: 3, to: 9 }]);

  h.send({ type: 'command', command: 'toggleVernacular' });
  h.send({ type: 'command', command: 'toggleAnalysis' });
  h.send({ type: 'command', command: 'exitSpan' });
  h.send({ type: 'command', command: 'insertGloss' });
  assert.deepEqual(ed.commands, [
    ['toggleWritingSystem', { via: 'v' }],
    ['toggleWritingSystem', { via: 'a' }],
    ['exitWritingSystem'],
    ['insertGlossExample'],
  ]);

  h.send({ type: 'flushRequest', id: 42 });
  assert.deepEqual(h.posted.at(-1), {
    type: 'flushDone',
    id: 42,
    text: '---\nfwmd: 1\n---\nHello',
    rev: 0,
  });

  h.handle.dispose();
});

test('mountWebviewClient forwards init.controls and preserves controls across custom-block remount', () => {
  const h = createWebviewHarness();
  h.send({
    type: 'init',
    text: '---\nfwmd: 1\n---\n\n```motif-query\nSELECT *\n```\n',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
    customBlockLanguages: [],
    controls: 'more',
  });
  const first = h.latestEditor();
  assert.equal(first.getControls(), 'more');

  h.send({ type: 'setCustomBlockLanguages', languages: ['motif-query'] });
  const second = h.latestEditor();
  assert.notEqual(second, first);
  assert.equal(second.getControls(), 'more');

  h.send({ type: 'setControls', controls: 'fewer' });
  assert.equal(second.getControls(), 'fewer');

  h.handle.dispose();
});

test('mountWebviewClient renders accessible tooLarge prompt without mounting editor and handles actions', () => {
  const h = createWebviewHarness();

  h.send({
    type: 'tooLarge',
    byteLength: Math.round(4.8 * 1024 * 1024),
    limitBytes: 2 * 1024 * 1024,
    fileName: 'grammar.fw.md',
  });

  // ProseMirror / editor must NOT be mounted while gated
  assert.equal(h.mountCalls.length, 0);
  const card = h.root.querySelector('.fwmd-too-large');
  assert.ok(card);
  assert.equal(card.getAttribute('role'), 'region');
  assert.match(card.textContent, /grammar\.fw\.md/);
  assert.match(card.textContent, /4\.8 MB/);
  assert.match(card.textContent, /2 MB/);

  const buttons = [...card.querySelectorAll('button')];
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].textContent, 'Open as Plain Text');
  assert.equal(buttons[1].textContent, 'Open in Rich Text Editor Anyway');

  // Primary button requests plain text editor
  buttons[0].click();
  assert.deepEqual(h.posted.at(-1), { type: 'openAsText' });

  // Secondary button requests openAnyway and disables itself against double clicks
  buttons[1].click();
  assert.equal(buttons[1].disabled, true);
  assert.deepEqual(h.posted.at(-1), { type: 'openAnyway' });

  // Just-over-limit message avoids claiming "2 MB is above the 2 MB limit"
  h.send({
    type: 'tooLarge',
    byteLength: 2 * 1024 * 1024 + 1,
    limitBytes: 2 * 1024 * 1024,
    fileName: 'borderline.fw.md',
  });
  assert.match(h.root.querySelector('.fwmd-too-large')?.textContent ?? '', /just over 2 MB/);

  // init clears prompt card and mounts editor
  h.send({
    type: 'init',
    text: '---\nfwmd: 1\n---\nHello',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
  });
  sameNode(h.root.querySelector('.fwmd-too-large'), null);
  assert.ok(h.latestEditor());

  h.handle.dispose();
});

test('mountWebviewClient disposes cleanly while showing tooLarge prompt', () => {
  const h = createWebviewHarness();
  h.send({
    type: 'tooLarge',
    byteLength: 3 * 1024 * 1024,
    limitBytes: 2 * 1024 * 1024,
    fileName: 'big.fw.md',
  });
  assert.ok(h.root.querySelector('.fwmd-too-large'));
  h.handle.dispose();
  sameNode(h.root.querySelector('.fwmd-too-large'), null);
  assert.equal(h.mountCalls.length, 0);
});

test('mountWebviewClient manages non-fwmd banner show/dismiss, error recovery via setText, and editable toggle', () => {
  const h = createWebviewHarness();

  // Plain non-empty markdown shows dismissible info banner
  h.send({
    type: 'init',
    text: '# Plain markdown',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
  });

  let banner = h.root.querySelector('.fwmd-host-banner.is-info');
  assert.ok(banner);
  assert.equal(banner.getAttribute('role'), 'status');

  // Clicking "Open as Plain Text" emits openAsText
  const buttons = [...banner.querySelectorAll('button')];
  buttons[0].click();
  assert.deepEqual(h.posted.at(-1), { type: 'openAsText' });

  // Clicking "Dismiss" hides banner and keeps it dismissed on local edits
  buttons[1].click();
  sameNode(h.root.querySelector('.fwmd-host-banner'), null);

  const ed = h.latestEditor();
  ed.opts.onChange({ text: '# Still plain', changes: [], version: 1 });
  sameNode(h.root.querySelector('.fwmd-host-banner'), null);
  assert.equal(h.posted.at(-1)?.type, 'change');

  // Error banner overrides info notice and is non-dismissible
  ed.opts.onError({ reason: 'parse', message: 'Broken gloss', line: 3 });
  const alertBanner = h.root.querySelector('.fwmd-host-banner');
  assert.ok(alertBanner);
  assert.equal(alertBanner.classList.contains('is-info'), false);
  assert.equal(alertBanner.getAttribute('role'), 'alert');
  assert.equal(alertBanner.querySelectorAll('button').length, 1);
  assert.deepEqual(h.posted.at(-1), {
    type: 'error',
    reason: 'parse',
    message: 'Broken gloss',
    line: 3,
  });

  // setText clears error, updates editable, switches to fwmd: 1 (resetting infoBannerDismissed), and emits versionSync
  h.send({
    type: 'setText',
    text: '---\nfwmd: 1\n---\nRecovered',
    editable: false,
  });
  assert.equal(ed.isEditable(), false);
  sameNode(h.root.querySelector('.fwmd-host-banner'), null);
  assert.deepEqual(h.posted.at(-1), { type: 'versionSync', version: 2 });

  // Removing fwmd: 1 shows info banner again because infoBannerDismissed was reset
  h.send({ type: 'setText', text: '# Plain again' });
  assert.ok(h.root.querySelector('.fwmd-host-banner.is-info'));

  // Empty text clears banner; setEditable toggles editable
  h.send({ type: 'setText', text: '   ' });
  sameNode(h.root.querySelector('.fwmd-host-banner'), null);
  h.send({ type: 'setEditable', editable: true });
  assert.equal(ed.isEditable(), true);

  h.handle.dispose();
});

test('mountWebviewClient handles setCustomBlockLanguages remounts and custom block rendering lifecycle', async () => {
  const h = createWebviewHarness();

  h.send({
    type: 'init',
    text: '---\nfwmd: 1\n---\n\n```motif\nverb\n```\n',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
    customBlockLanguages: [],
  });
  assert.equal(h.mountCalls.length, 1);

  // Unmatched language does not trigger remount
  h.send({ type: 'setCustomBlockLanguages', languages: ['other'] });
  assert.equal(h.mountCalls.length, 1);

  // Matching language triggers remount and emits versionSync: 0
  h.send({ type: 'setCustomBlockLanguages', languages: ['Motif'] });
  assert.equal(h.mountCalls.length, 2);
  assert.equal(h.mountCalls[0].destroyed, true);
  assert.deepEqual(h.posted.at(-1), { type: 'versionSync', version: 0, remounted: true });

  const ed = h.latestEditor();
  assert.equal(
    ed.opts.renderCustomBlock({ language: 'unknown', info: 'unknown', body: 'x', editable: true }),
    null,
  );

  // Render custom block with text reply then update with html reply
  const block = ed.opts.renderCustomBlock({
    language: 'Motif',
    info: 'motif',
    body: 'verb',
    editable: true,
  });
  assert.ok(block);
  assert.equal(block.dom.textContent, 'verb');

  const req1 = h.posted.at(-1);
  assert.equal(req1.type, 'customBlockRequest');
  h.send({ type: 'customBlockReply', id: req1.id, rendered: { text: 'Rendered text' } });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(block.dom.textContent, 'Rendered text');

  block.update('verb2', false);
  const req2 = h.posted.at(-1);
  h.send({ type: 'customBlockReply', id: req2.id, rendered: { html: '<b>HTML</b>' } });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.htmlRenderCalls.length, 1);
  assert.equal(block.dom.innerHTML, '<b>HTML</b>');

  // Destroyed block ignores late replies
  block.update('verb3');
  const req3 = h.posted.at(-1);
  block.destroy();
  h.send({ type: 'customBlockReply', id: req3.id, rendered: { text: 'Should be ignored' } });
  await Promise.resolve();
  assert.equal(block.dom.innerHTML, '<b>HTML</b>');

  h.handle.dispose();
});

test('mountWebviewClient resolves request replies, times out cleanly, and cleans up timers on dispose', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = createWebviewHarness();

  h.send({
    type: 'init',
    text: '---\nfwmd: 1\n---\n',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
  });
  const ed = h.latestEditor();

  // Normal request/reply roundtrips
  const hoverP = ed.opts.getHover(5);
  const hoverReq = h.posted.at(-1);
  assert.equal(hoverReq.type, 'hoverRequest');
  h.send({ type: 'hoverReply', id: hoverReq.id, hover: { contents: 'Info' } });
  assert.deepEqual(await hoverP, { contents: 'Info' });

  const actionsP = ed.opts.getCodeActions(1, 4);
  const actionsReq = h.posted.at(-1);
  assert.equal(actionsReq.type, 'codeActionsRequest');
  h.send({ type: 'codeActionsReply', id: actionsReq.id, actions: [{ title: 'Fix', edit: [] }] });
  assert.deepEqual(await actionsP, [{ title: 'Fix', edit: [] }]);

  const pickerP = ed.opts.openPicker({ kind: 'link' });
  const pickerReq = h.posted.at(-1);
  assert.equal(pickerReq.type, 'pickerRequest');
  h.send({ type: 'pickerReply', id: pickerReq.id, result: { href: 'entry:1', text: 'One' } });
  assert.deepEqual(await pickerP, { href: 'entry:1', text: 'One' });

  // Timeout resolves with fallback
  const timedOutHover = ed.opts.getHover(10);
  // No answer, or an answer that they could not be loaded, is not "there are none".
  const timedOutActions = assert.rejects(ed.opts.getCodeActions(0, 2));
  t.mock.timers.tick(10_000);
  assert.equal(await timedOutHover, null);
  await timedOutActions;
  const failedActions = assert.rejects(ed.opts.getCodeActions(0, 2));
  h.send({ type: 'codeActionsReply', id: h.posted.at(-1).id, actions: null });
  await failedActions;

  // Dispose settles any still-pending picker request and ignores subsequent host messages
  const pendingPicker = ed.opts.openPicker({ kind: 'link' });
  h.handle.dispose();
  assert.equal(await pendingPicker, null);
  assert.equal(ed.destroyed, true);

  const countBefore = h.posted.length;
  h.send({ type: 'flushRequest', id: 999 });
  assert.equal(h.posted.length, countBefore);
  h.handle.dispose(); // idempotent
});

test('mountWebviewClient reports the view state on its text version and marks the context menu', async () => {
  const h = createWebviewHarness();
  h.send({
    type: 'init',
    text: 'helo',
    editable: true,
    writingSystems: {},
    diagnostics: [],
    diagnosticsVersion: 0,
  });
  const ed = h.latestEditor();
  const view = { anchor: 1, head: 2, visible: [{ from: 0, to: 4 }] };
  ed.getViewState = () => view;
  assert.deepEqual(JSON.parse(h.root.querySelector('[data-vscode-context]').dataset.vscodeContext), {
    webviewSection: 'fwmdEditor',
    preventDefaultContextMenuItems: false,
  });

  ed.opts.onChange({ text: 'helos', changes: [{ from: 4, to: 4, insert: 's' }], version: 3 });
  ed.opts.onViewStateChange();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(h.posted.at(-1), { type: 'viewState', version: 3, rev: 0, ...view });

  h.root.querySelector('[data-vscode-context]').dispatchEvent(new h.dom.window.Event('contextmenu', { bubbles: true }));
  assert.deepEqual(h.posted.at(-1), { type: 'viewState', version: 3, rev: 0, ...view, flush: true });

  ed.opts.runCodeAction('4');
  assert.deepEqual(h.posted.at(-1), { type: 'runCodeAction', id: '4' });
  h.handle.dispose();
});

test('PickerRegistry tells which kinds have a provider and when that changes', () => {
  const reg = new PickerRegistry();
  let changes = 0;
  reg.onDidChange(() => changes++);
  assert.deepEqual(reg.kinds(), []);
  const gloss = reg.register('gloss', () => null);
  reg.register('link', () => null);
  assert.deepEqual(reg.kinds(), ['gloss', 'link']);
  gloss.dispose();
  assert.deepEqual(reg.kinds(), ['link']);
  assert.equal(changes, 3);
});

test('a picker reply is taken however late it comes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = createWebviewHarness();
  h.send({ type: 'init', text: 'helo', editable: true, writingSystems: {}, diagnostics: [], diagnosticsVersion: 0 });
  const ed = h.latestEditor();
  const pick = ed.opts.openPicker({ kind: 'gloss' });
  const request = h.posted.at(-1);
  t.mock.timers.tick(60 * 60 * 1000);
  h.send({ type: 'pickerReply', id: request.id, result: { gloss: 'late' } });
  assert.deepEqual(await pick, { gloss: 'late' });
  ed.opts.onPickNotApplied('gone');
  assert.deepEqual(h.posted.at(-1), { type: 'pickNotApplied', message: 'gone' });
  h.handle.dispose();
});

test('a flush reports the caret before the text, and a reveal with a top line scrolls to it', () => {
  const h = createWebviewHarness();
  h.send({ type: 'init', text: 'hello', editable: true, writingSystems: {}, diagnostics: [], diagnosticsVersion: 0 });
  const scrolled = [];
  h.latestEditor().getViewState = () => ({ anchor: 2, head: 4, visible: [] });
  h.latestEditor().scrollToSource = (offset) => scrolled.push(offset);
  h.posted.length = 0;
  h.send({ type: 'flushRequest', id: 3 });
  assert.deepEqual(h.posted.map((m) => [m.type, m.head]), [['viewState', 4], ['flushDone', undefined]]);
  h.send({ type: 'revealRange', from: 2, to: 2, focus: false, id: 1, top: 0 });
  assert.deepEqual(scrolled, [0]);
  h.handle.dispose();
});
