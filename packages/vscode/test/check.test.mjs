import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';
import { loadTs, pkgDir } from './_load.mjs';

const { FwmdCheckClient } = loadTs('src/check-client.ts');
const { toDiagnosticRange, toSeverityCode } = loadTs('src/diagnostics-map.ts');
const { stripBom } = loadTs('src/marker.ts');

test('toDiagnosticRange maps 1-based token and line spans to 0-based ranges', () => {
  const lines = ['first line', 'second [x]{lang="bad!tag"}', 'third', 'fourth'];
  const getLen = (i) => lines[i]?.length ?? 0;

  assert.deepEqual(
    toDiagnosticRange(
      { code: 'fwmd.lang.invalid-tag', severity: 'error', message: 'bad', line: 2, column: 18, endColumn: 25 },
      getLen,
      lines.length,
    ),
    { startLine: 1, startChar: 17, endLine: 1, endChar: 24 },
  );

  assert.deepEqual(
    toDiagnosticRange(
      { code: 'fwmd.example.empty', severity: 'error', message: 'empty', line: 2, endLine: 4 },
      getLen,
      lines.length,
    ),
    { startLine: 1, startChar: 0, endLine: 3, endChar: 6 },
  );

  assert.deepEqual(
    toDiagnosticRange(
      { code: 'fwmd.version.unsupported', severity: 'error', message: 'ver', line: 99 },
      getLen,
      lines.length,
    ),
    { startLine: 3, startChar: 0, endLine: 3, endChar: 6 },
  );
});

test('toSeverityCode maps error/warning/info to VS Code numeric severities', () => {
  assert.equal(toSeverityCode('error'), 0);
  assert.equal(toSeverityCode('warning'), 1);
  assert.equal(toSeverityCode('info'), 2);
});

test('FwmdCheckClient drops stale replies when superseded by a newer check', async () => {
  const created = [];
  class FakeWorker extends EventEmitter {
    terminated = false;
    posted = [];
    postMessage(m) {
      this.posted.push(m);
    }
    terminate() {
      this.terminated = true;
    }
  }

  const client = new FwmdCheckClient(() => {
    const w = new FakeWorker();
    created.push(w);
    return w;
  });

  const p1 = client.check('old', undefined, 'doc1');
  const w1 = created[0];
  assert.equal(w1.posted.length, 1);

  const p2 = client.check('new', undefined, 'doc1');
  assert.equal(w1.terminated, true);
  assert.equal(await p1, undefined);

  const w2 = created[1];
  const req2 = w2.posted[0];
  // Stale id ignored
  w2.emit('message', { id: req2.id - 1, ok: true, diagnostics: [{ code: 'stale', severity: 'error', message: 'x', line: 1 }] });
  // Current id delivered
  w2.emit('message', { id: req2.id, ok: true, diagnostics: [{ code: 'fwmd.lang.no-vernacular', severity: 'error', message: 'ok', line: 1 }] });

  const res = await p2;
  assert.equal(res.length, 1);
  assert.equal(res[0].code, 'fwmd.lang.no-vernacular');

  client.release('doc1');
  assert.equal(w2.terminated, true);
  client.dispose();
});

test('dist/check-worker.cjs emits all fwmd.* diagnostics off-thread', async () => {
  const workerPath = resolve(pkgDir, 'dist', 'check-worker.cjs');
  const client = new FwmdCheckClient(() => new Worker(workerPath));

  const src = [
    '---',
    'fwmd: 1',
    'writing-systems:',
    '  seh:',
    '    keyboard: bad_kb',
    '---',
    '',
    'Text [word]{.v} and [link](/objects/not-a-guid).',
    '',
  ].join('\n');

  const diagnostics = await client.check(src, undefined, 'file:///test.fw.md');
  assert.ok(Array.isArray(diagnostics));
  const codes = new Set(diagnostics.map((d) => d.code));
  assert.ok(codes.has('fwmd.ws.bad-keyboard'));
  assert.ok(codes.has('fwmd.lang.no-vernacular'));
  assert.ok(codes.has('fwmd.link.bad-guid'));

  client.dispose();
});

test('FwmdCheckClient records synchronous throws and non-zero exits as failures', async () => {
  const throwingClient = new FwmdCheckClient(() => {
    throw new Error('worker spawn failed');
  });
  assert.equal(await throwingClient.check('---\nfwmd: 1\n---\n', undefined, 'd1'), undefined);
  assert.deepEqual(throwingClient.failures, ['worker spawn failed']);

  class CrashWorker extends EventEmitter {
    postMessage() {
      queueMicrotask(() => this.emit('exit', 2));
    }
    terminate() {}
  }
  const crashClient = new FwmdCheckClient(() => new CrashWorker());
  assert.equal(await crashClient.check('---\nfwmd: 1\n---\n', undefined, 'd2'), undefined);
  assert.deepEqual(crashClient.failures, ['checker worker exited with code 2']);
});

test('FwmdCheckClient handles pre-aborted and mid-flight AbortSignal and restarts after error/exit', async () => {
  const created = [];
  class MockWorker extends EventEmitter {
    posted = [];
    terminated = false;
    postMessage(msg) {
      this.posted.push(msg);
    }
    terminate() {
      this.terminated = true;
    }
  }

  const client = new FwmdCheckClient(() => {
    const w = new MockWorker();
    created.push(w);
    return w;
  });

  // 1. Pre-aborted signal never spawns a worker
  const preAborted = new AbortController();
  preAborted.abort();
  assert.equal(await client.check('---\nfwmd: 1\n---\n', preAborted.signal, 'docA'), undefined);
  assert.equal(created.length, 0);

  // 2. Mid-flight abort terminates worker, resolves undefined, and next check spawns fresh worker
  const midFlight = new AbortController();
  const pMid = client.check('---\nfwmd: 1\n---\n', midFlight.signal, 'docA');
  assert.equal(created.length, 1);
  const w1 = created[0];
  midFlight.abort();
  assert.equal(w1.terminated, true);
  assert.equal(await pMid, undefined);

  // 3. Worker error event records failure, clears slot worker, and next check restarts
  const pErr = client.check('---\nfwmd: 1\n---\n', undefined, 'docA');
  assert.equal(created.length, 2);
  const w2 = created[1];
  w2.emit('error', new Error('worker crashed'));
  assert.equal(await pErr, undefined);
  assert.deepEqual(client.failures, ['worker crashed']);

  // 4. Worker non-zero exit restarts cleanly on next check; ok:false reply records failure
  const pExit = client.check('---\nfwmd: 1\n---\n', undefined, 'docA');
  assert.equal(created.length, 3);
  const w3 = created[2];
  w3.emit('exit', 137);
  assert.equal(await pExit, undefined);
  assert.deepEqual(client.failures, ['worker crashed', 'checker worker exited with code 137']);

  // 5. Fresh worker after exit/error handles ok:false and subsequent ok:true
  const pFailReply = client.check('---\nfwmd: 1\n---\n', undefined, 'docA');
  assert.equal(created.length, 4);
  const w4 = created[3];
  w4.emit('message', { id: w4.posted[0].id, ok: false, error: 'parse boom' });
  assert.equal(await pFailReply, undefined);
  assert.deepEqual(client.failures, [
    'worker crashed',
    'checker worker exited with code 137',
    'parse boom',
  ]);

  // 6. Clean exit (code 0) does not add failure and allows restart
  const pCleanExit = client.check('---\nfwmd: 1\n---\n', undefined, 'docA');
  assert.equal(created.length, 4); // reuses w4
  w4.emit('exit', 0);
  assert.equal(await pCleanExit, undefined);
  assert.equal(client.failures.length, 3);

  const pSuccess = client.check('---\nfwmd: 1\n---\n', undefined, 'docA');
  assert.equal(created.length, 5);
  const w5 = created[4];
  w5.emit('message', { id: w5.posted[0].id, ok: true, diagnostics: [] });
  assert.deepEqual(await pSuccess, []);

  client.release('nonexistent');
  client.dispose();
  assert.equal(w5.terminated, true);
});

test('stripBom removes leading UTF-8 BOM before checking front matter', async () => {
  const workerPath = resolve(pkgDir, 'dist', 'check-worker.cjs');
  const client = new FwmdCheckClient(() => new Worker(workerPath));

  const raw = '\uFEFF---\nfwmd: 2\n---\n\n[word]{.v}\n';
  const diagnostics = await client.check(stripBom(raw), undefined, 'file:///bom.fw.md');
  assert.ok(Array.isArray(diagnostics));
  const codes = new Set(diagnostics.map((d) => d.code));
  assert.ok(codes.has('fwmd.version.unsupported'));
  assert.ok(codes.has('fwmd.lang.no-vernacular'));

  client.dispose();
});

function loadDiagnosticsWithMocks(vscodeMock, WorkerCtor) {
  const absPath = resolve(pkgDir, 'src/diagnostics.ts');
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
    if (specifier === 'vscode') return vscodeMock;
    if (specifier === 'node:worker_threads') return { Worker: WorkerCtor };
    return baseReq(specifier);
  };
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', res.outputFiles[0].text);
  fn(mod.exports, customReq, mod, absPath, dirname(absPath));
  return mod.exports;
}

function createVscodeHarness(initialDocs = []) {
  const onOpen = [];
  const onChange = [];
  const onClose = [];
  const collections = [];
  const warnings = [];

  class Range {
    constructor(startLine, startChar, endLine, endChar) {
      this.start = { line: startLine, character: startChar };
      this.end = { line: endLine, character: endChar };
    }
  }

  class Diagnostic {
    constructor(range, message, severity) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  }

  const vscodeMock = {
    Range,
    Diagnostic,
    languages: {
      createDiagnosticCollection(name) {
        const entries = new Map();
        const deleted = [];
        const col = {
          name,
          entries,
          deleted,
          set(uri, diags) {
            entries.set(uri.toString(), diags);
          },
          delete(uri) {
            entries.delete(uri.toString());
            deleted.push(uri.toString());
          },
          dispose() {
            entries.clear();
          },
        };
        collections.push(col);
        return col;
      },
    },
    workspace: {
      textDocuments: initialDocs,
      onDidOpenTextDocument(fn) {
        onOpen.push(fn);
        return { dispose() {} };
      },
      onDidChangeTextDocument(fn) {
        onChange.push(fn);
        return { dispose() {} };
      },
      onDidCloseTextDocument(fn) {
        onClose.push(fn);
        return { dispose() {} };
      },
    },
    window: {
      showWarningMessage(msg) {
        warnings.push(msg);
        return Promise.resolve(undefined);
      },
    },
  };

  return {
    vscodeMock,
    collections,
    warnings,
    emitOpen: (doc) => onOpen.forEach((fn) => fn(doc)),
    emitChange: (doc, contentChanges = [{ text: 'x' }]) =>
      onChange.forEach((fn) => fn({ document: doc, contentChanges })),
    emitClose: (doc) => onClose.forEach((fn) => fn(doc)),
  };
}

function makeFakeDoc({ uri, languageId = 'markdown', text, version = 1, lineCount }) {
  const lines = text.split('\n');
  return {
    uri: { toString: () => uri },
    languageId,
    version,
    get lineCount() {
      return lineCount ?? lines.length;
    },
    getText() {
      return text;
    },
    setText(next, nextVersion) {
      text = next;
      lines.splice(0, lines.length, ...next.split('\n'));
      if (nextVersion !== undefined) this.version = nextVersion;
    },
    lineAt(i) {
      return { text: lines[i] ?? '' };
    },
  };
}

test('toVsCodeDiagnostic maps Diagnostic fields to VS Code Diagnostic and fwmd source', () => {
  const harness = createVscodeHarness();
  const { toVsCodeDiagnostic } = loadDiagnosticsWithMocks(harness.vscodeMock, class {});
  const doc = makeFakeDoc({
    uri: 'file:///a.fw.md',
    text: '---\nfwmd: 1\n---\n\n[word]{lang="bad!"}',
  });

  const diag = toVsCodeDiagnostic(
    {
      code: 'fwmd.lang.invalid-tag',
      severity: 'warning',
      message: 'Bad language tag',
      line: 5,
      column: 14,
      endColumn: 18,
    },
    doc,
  );

  assert.equal(diag.code, 'fwmd.lang.invalid-tag');
  assert.equal(diag.source, 'fwmd');
  assert.equal(diag.severity, 1);
  assert.equal(diag.message, 'Bad language tag');
  assert.deepEqual(diag.range.start, { line: 4, character: 13 });
  assert.deepEqual(diag.range.end, { line: 4, character: 17 });
});

test('FwmdDiagnostics strips UTF-8 BOM on open, drops stale versions, and clears without marker', async () => {
  const workers = [];
  class FakeDiagWorker extends EventEmitter {
    posted = [];
    terminated = false;
    constructor() {
      super();
      workers.push(this);
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    terminate() {
      this.terminated = true;
    }
  }

  const doc = makeFakeDoc({
    uri: 'file:///bom.fw.md',
    text: '\uFEFF---\nfwmd: 1\n---\n\n[word]{.v}\n',
    version: 1,
  });
  const harness = createVscodeHarness([doc]);
  const { FwmdDiagnostics } = loadDiagnosticsWithMocks(harness.vscodeMock, FakeDiagWorker);
  const mgr = new FwmdDiagnostics('/ext');
  const col = harness.collections[0];

  // Open schedules a 0ms timer and sends BOM-stripped text to worker
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(workers.length, 1);
  const req1 = workers[0].posted[0];
  assert.equal(req1.text.startsWith('\uFEFF'), false);
  assert.equal(req1.text.startsWith('---'), true);

  // Stale response when doc.version changed before reply arrives is dropped
  doc.version = 2;
  workers[0].emit('message', {
    id: req1.id,
    ok: true,
    diagnostics: [{ code: 'fwmd.lang.no-vernacular', severity: 'error', message: 'err', line: 5 }],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(col.entries.has('file:///bom.fw.md'), false);

  // Removing fwmd: 1 clears diagnostics immediately
  col.set(doc.uri, [{ code: 'prev' }]);
  doc.setText('# plain markdown\n', 3);
  harness.emitChange(doc);
  assert.equal(col.entries.has('file:///bom.fw.md'), false);

  // Non-markdown document is ignored and cleared
  doc.languageId = 'plaintext';
  doc.setText('---\nfwmd: 1\n---\n', 4);
  harness.emitOpen(doc);
  assert.equal(workers.length, 1);

  mgr.dispose();
});

test('FwmdDiagnostics debounces 400ms for normal documents and 1500ms for >5000-line documents', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const workers = [];
  class FakeDiagWorker extends EventEmitter {
    posted = [];
    constructor() {
      super();
      workers.push(this);
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    terminate() {}
  }

  const harness = createVscodeHarness();
  const { FwmdDiagnostics } = loadDiagnosticsWithMocks(harness.vscodeMock, FakeDiagWorker);
  const mgr = new FwmdDiagnostics('/ext');

  const normalDoc = makeFakeDoc({
    uri: 'file:///normal.fw.md',
    text: '---\nfwmd: 1\n---\nhello',
    lineCount: 4,
  });
  harness.emitChange(normalDoc);
  t.mock.timers.tick(399);
  assert.equal(workers.length, 0);
  t.mock.timers.tick(1);
  assert.equal(workers.length, 1);

  const largeDoc = makeFakeDoc({
    uri: 'file:///large.fw.md',
    text: '---\nfwmd: 1\n---\nhello',
    lineCount: 5001,
  });
  harness.emitChange(largeDoc);
  t.mock.timers.tick(1499);
  assert.equal(workers.length, 1);
  t.mock.timers.tick(1);
  assert.equal(workers.length, 2);

  mgr.dispose();
});

function slowChecker(checkMs) {
  const state = { pending: 0, maxPending: 0, starts: 0 };
  class SlowWorker extends EventEmitter {
    terminated = false;
    postMessage(msg) {
      state.starts++;
      state.pending++;
      state.maxPending = Math.max(state.maxPending, state.pending);
      const version = msg.text.split('\n').at(-1);
      setTimeout(() => {
        state.pending--;
        if (this.terminated) return;
        this.emit('message', {
          id: msg.id,
          ok: true,
          diagnostics: [{ code: version, severity: 'error', message: version, line: 1 }],
        });
      }, checkMs);
    }
    terminate() {
      if (!this.terminated) {
        this.terminated = true;
        state.pending--;
      }
    }
  }
  return { state, SlowWorker };
}

const flush = () => new Promise((r) => setImmediate(r));

async function typeFor(t, doc, harness, ms, startVersion, onStep) {
  let v = startVersion;
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    v++;
    doc.setText(`---\nfwmd: 1\n---\nv${v}`, v);
    harness.emitChange(doc);
    t.mock.timers.tick(100);
    await flush();
    onStep?.(elapsed + 100, v);
  }
  return v;
}

test('FwmdDiagnostics publishes during continuous typing even when a check outlasts the keystroke gap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { state, SlowWorker } = slowChecker(600);
  const harness = createVscodeHarness();
  const { FwmdDiagnostics } = loadDiagnosticsWithMocks(harness.vscodeMock, SlowWorker);
  const mgr = new FwmdDiagnostics('/ext');
  const col = harness.collections[0];
  const doc = makeFakeDoc({ uri: 'file:///type.fw.md', text: '---\nfwmd: 1\n---\nv0', version: 0 });

  let firstPublishMs;
  let publishedAtFirst;
  let typedAtFirst;
  const last = await typeFor(t, doc, harness, 12_000, 0, (ms, v) => {
    const entry = col.entries.get('file:///type.fw.md');
    if (entry && firstPublishMs === undefined) {
      firstPublishMs = ms;
      publishedAtFirst = Number(entry[0].code.slice(1));
      typedAtFirst = v;
    }
  });
  assert.ok(firstPublishMs !== undefined && firstPublishMs <= 10_700, `first publish at ${firstPublishMs}`);
  assert.ok(publishedAtFirst < typedAtFirst, 'forced result is a few keystrokes behind the document');
  assert.equal(state.maxPending, 1, 'at most one check in flight');

  // Typing stops: the quiet-period run publishes the latest version.
  t.mock.timers.tick(400);
  await flush();
  t.mock.timers.tick(600);
  await flush();
  assert.equal(col.entries.get('file:///type.fw.md')[0].code, `v${last}`);

  // A newer published result is never replaced by an older one.
  const before = state.starts;
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(state.starts, before);
  assert.equal(col.entries.get('file:///type.fw.md')[0].code, `v${last}`);
  mgr.dispose();
});

test('FwmdDiagnostics lets a forced check finish, then checks the latest version once typing pauses', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { state, SlowWorker } = slowChecker(2_000);
  const harness = createVscodeHarness();
  const { FwmdDiagnostics } = loadDiagnosticsWithMocks(harness.vscodeMock, SlowWorker);
  const mgr = new FwmdDiagnostics('/ext');
  const col = harness.collections[0];
  const doc = makeFakeDoc({ uri: 'file:///slow.fw.md', text: '---\nfwmd: 1\n---\nv0', version: 0 });

  const last = await typeFor(t, doc, harness, 10_100, 0);
  // Forced check started at 10 s and is still running; typing pauses and the quiet period elapses.
  t.mock.timers.tick(500);
  await flush();
  assert.equal(state.maxPending, 1);
  t.mock.timers.tick(1_600); // forced check completes, deferred check starts
  await flush();
  const mid = Number(col.entries.get('file:///slow.fw.md')[0].code.slice(1));
  assert.ok(mid < last);
  t.mock.timers.tick(2_000);
  await flush();
  assert.equal(col.entries.get('file:///slow.fw.md')[0].code, `v${last}`);
  assert.equal(state.maxPending, 1);
  mgr.dispose();
});
