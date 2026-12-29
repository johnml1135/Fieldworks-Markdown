import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import * as fwmdEditor from '@fwmd/editor';
import { buildSync } from 'esbuild';
import { fakeVscode } from './_fake-vscode.mjs';
import { pkgDir } from './_load.mjs';

const absPath = resolve(pkgDir, 'src/live-editor.ts');
const bundle = buildSync({
  entryPoints: [absPath],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  packages: 'external',
  write: false,
}).outputFiles[0].text;

/** A provider over a fresh fake VS Code, plus a log of every LiveEditor event. */
function setup({ pickers, maxRichEditorFileSizeKB, onOpenAsText } = {}) {
  const fake = fakeVscode();
  const req = createRequire(absPath);
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', bundle)(
    mod.exports,
    (id) => (id === 'vscode' ? fake.vscode : id === '@fwmd/editor' ? fwmdEditor : req(id)),
    mod,
  );
  const provider = new mod.exports.FwmdCustomEditorProvider({
    extensionUri: fake.vscode.Uri.file('/ext'),
    getWritingSystems: () => ({}),
    ...(maxRichEditorFileSizeKB !== undefined ? { getMaxRichEditorFileSizeKB: () => maxRichEditorFileSizeKB } : {}),
    pickerRegistry: { kinds: () => [], onDidChange: () => ({ dispose() {} }), ...(pickers ?? { resolve: async () => null }) },
    statusBarItem: { show() {}, hide() {} },
    onOpenAsText: onOpenAsText ?? (() => {}),
  });
  const events = [];
  provider.onDidChangeActiveLiveEditor((e) => events.push(['active', e]));
  provider.onDidChangeVisibleLiveEditors((e) => events.push(['visibleEditors', e]));
  provider.onDidChangeLiveEditorSelection((e) => events.push(['selection', e]));
  provider.onDidChangeLiveEditorVisibleRanges((e) => events.push(['ranges', e]));
  const openPanel = (doc, options) => {
    const panel = fake.panel(options);
    provider.resolveCustomTextEditor(doc, panel);
    return panel;
  };
  const take = () => events.splice(0);
  return { ...fake, provider, openPanel, take };
}

const settle = () => sleep(10);
const report = (version, anchor, head = anchor, visible = [{ from: 0, to: 5 }]) => ({
  type: 'viewState',
  version,
  anchor,
  head,
  visible,
});
const pos = (p) => [p.line, p.character];

async function loaded(text = 'hello\nworld\n', options) {
  const h = setup();
  const doc = h.open('/a.fw.md', text);
  const panel = h.openPanel(doc, options);
  panel.send({ type: 'ready' });
  panel.send(report(0, 0));
  await settle();
  h.take();
  return { ...h, doc, panel };
}

test('a caret reported after typing is held until the document has that text', async () => {
  const { doc, panel, take, provider } = await loaded();
  doc.isDirty = true;
  panel.send({ type: 'change', text: 'hello there\nworld\n', changes: [{ from: 5, to: 5, insert: ' there' }], version: 1 });
  panel.send(report(1, 11));
  await settle();
  assert.deepEqual(take(), [], 'nothing is published while the text is still on its way');
  assert.deepEqual(pos(provider.getActiveLiveEditor().selection.active), [0, 0]);

  await sleep(300);
  const events = take();
  assert.deepEqual(events.map((e) => e[0]), ['selection']);
  const editor = events[0][1];
  assert.deepEqual(pos(editor.selection.active), [0, 11]);
  assert.equal(editor.documentVersion, doc.version);
  assert.equal(doc.getText(), 'hello there\nworld\n');
});

test('typing one word reaches the document as one minimal content change per batch', async () => {
  const { panel, log } = await loaded();
  const word = ' there';
  for (let i = 1; i <= word.length; i++) {
    const text = `hello${word.slice(0, i)}\nworld\n`;
    panel.send({ type: 'change', text, changes: [{ from: 4 + i, to: 4 + i, insert: word[i - 1] }], version: i });
  }
  await sleep(300);
  assert.deepEqual(log.contentChanges, [[{ rangeOffset: 5, rangeLength: 0, text: word }]]);
});

test('an outside edit in the middle drops the older report and keeps positions fitting', async () => {
  const { doc, panel, take, provider } = await loaded();
  panel.send(report(0, 7));
  await settle();
  take();
  panel.send({ type: 'change', text: 'hello!\nworld\n', changes: [{ from: 5, to: 5, insert: '!' }], version: 1 });
  panel.send(report(1, 6));
  doc.edit([{ from: 0, to: 0, insert: 'new\n' }]);
  assert.deepEqual(pos(provider.getActiveLiveEditor().selection.active), [2, 1], 'moved with the edit');
  assert.equal(provider.getActiveLiveEditor().documentVersion, doc.version);
  await sleep(300);
  assert.deepEqual(take(), [], 'the report measured on the replaced text is never published');

  panel.send({ type: 'versionSync', version: 2 });
  panel.send({ ...report(2, 4), rev: 1 });
  await settle();
  const selection = take().find((e) => e[0] === 'selection');
  assert.deepEqual(pos(selection[1].selection.active), [1, 0]);
});

test('offsets in a CRLF document become the right positions', async () => {
  const { panel, take } = await loaded('one\r\ntwo\r\nthree\r\n');
  panel.send(report(0, 5, 13, [{ from: 5, to: 8 }]));
  await settle();
  const events = take();
  const editor = events.find((e) => e[0] === 'selection')[1];
  assert.deepEqual(pos(editor.selection.anchor), [1, 0]);
  assert.deepEqual(pos(editor.selection.active), [2, 3]);
  assert.deepEqual([pos(editor.visibleRanges[0].start), pos(editor.visibleRanges[0].end)], [[1, 0], [1, 3]]);
});

test('an unchanged report fires nothing; a scroll fires only the ranges event', async () => {
  const { panel, take } = await loaded();
  panel.send(report(0, 0));
  await settle();
  assert.deepEqual(take(), []);
  panel.send(report(0, 0, 0, [{ from: 6, to: 11 }]));
  await settle();
  assert.deepEqual(take().map((e) => e[0]), ['ranges']);
});

test('two panels: two visible editors, the focused one is active, and both report', async () => {
  const h = setup();
  const doc = h.open('/a.fw.md', 'hello\nworld\n');
  const first = h.openPanel(doc, { column: 1 });
  first.send({ type: 'ready' });
  first.send(report(0, 1));
  await settle();
  assert.deepEqual(h.take().map((e) => e[0]), ['visibleEditors', 'active', 'selection', 'ranges']);

  first.setState({ active: false });
  const second = h.openPanel(doc, { column: 2 });
  second.send({ type: 'ready' });
  second.send(report(0, 2));
  await settle();
  assert.equal(h.provider.getVisibleLiveEditors().length, 2);
  assert.equal(h.provider.getActiveLiveEditor().viewColumn, 2);
  h.take();

  first.send(report(0, 3));
  await settle();
  const events = h.take();
  assert.deepEqual(events.map((e) => e[0]), ['selection'], 'an inactive visible editor reports too');
  assert.equal(events[0][1].viewColumn, 1);

  second.setState({ active: false, visible: false });
  assert.deepEqual(h.take().map((e) => e[0]), ['visibleEditors', 'active']);
  assert.equal(h.provider.getActiveLiveEditor(), undefined, 'another editor tab took over');
  assert.equal(h.provider.getVisibleLiveEditors().length, 1);

  first.close();
  assert.deepEqual(h.take().map((e) => [e[0], e[1].length]), [['visibleEditors', 0]]);
});

test('revealRange uses the active panel, else the most recently active one', async () => {
  const h = setup();
  const { Range, Position, Uri } = h.vscode;
  const doc = h.open('/a.fw.md', 'hello\nworld\n');
  const range = new Range(new Position(1, 0), new Position(1, 5));
  assert.equal(await h.provider.revealRange(doc.uri, range), false);
  const first = h.openPanel(doc, { column: 1 });
  first.send({ type: 'ready' });
  first.setState({ active: false });
  const second = h.openPanel(doc, { column: 2, active: false });
  second.send({ type: 'ready' });
  const reveals = (p) => p.posted.filter((m) => m.type === 'revealRange');

  assert.equal(await h.provider.revealRange(doc.uri, range), true);
  assert.deepEqual(reveals(first), [{ type: 'revealRange', from: 6, to: 11, focus: true, id: 1 }]);
  assert.equal(reveals(second).length, 0, 'never active, so not chosen');

  second.setState({ active: true });
  assert.equal(await h.provider.revealRange(doc.uri, range, { preserveFocus: true }), true);
  assert.deepEqual(reveals(second), [{ type: 'revealRange', from: 6, to: 11, focus: false, id: 1 }]);
  assert.equal(second.reveals.at(-1), true);
  assert.equal(await h.provider.revealRange(Uri.file('/other.fw.md'), range), false);
});

test('revealRange waits for a panel that is still loading', async () => {
  const h = setup();
  const { Range, Position } = h.vscode;
  const doc = h.open('/a.fw.md', 'hello\n');
  const panel = h.openPanel(doc);
  const done = h.provider.revealRange(doc.uri, new Range(new Position(0, 0), new Position(0, 5)));
  await settle();
  assert.equal(panel.posted.length, 0);
  panel.send({ type: 'ready' });
  assert.equal(await done, true);
  assert.deepEqual(panel.posted.map((m) => m.type), ['init', 'revealRange']);
});

async function quickFixes(build) {
  const h = await loaded('helo world\n');
  h.commands.set('vscode.executeCodeActionProvider', () => build(h));
  h.panel.send({ type: 'codeActionsRequest', id: 1, from: 0, to: 4 });
  await settle();
  const reply = h.panel.posted.find((m) => m.type === 'codeActionsReply');
  return { ...h, actions: reply.actions };
}

const textEdit = ({ vscode }, uri, from, to, newText, edit = new vscode.WorkspaceEdit()) => {
  const { Position, Range } = vscode;
  edit.replace(uri, new Range(new Position(0, from), new Position(0, to)), newText);
  return edit;
};

test('quick fixes: edit, command, both and plain Command are listed; disabled ones are not', async () => {
  const { actions } = await quickFixes((h) => [
    { title: 'Fix', edit: textEdit(h, h.vscode.Uri.file('/a.fw.md'), 0, 4, 'hello') },
    { title: 'Add word', command: { title: 'Add word', command: 'vern.add', arguments: ['helo'] } },
    { title: 'Ignore', command: 'vern.ignore' },
    { title: 'Off', command: 'vern.off', disabled: { reason: 'no' } },
    { title: 'Nothing' },
  ]);
  assert.deepEqual(actions.map((a) => [a.title, a.edits.length, a.id !== undefined]), [
    // What is left of its edit may still hold a file operation, which only applying it shows.
    ['Fix', 1, true],
    ['Add word', 0, true],
    ['Ignore', 0, true],
  ]);
});

test('a command quick fix runs with its arguments; an unknown id runs nothing', async () => {
  const seen = [];
  const h = await quickFixes(() => [{ title: 'Add', command: { title: 'Add', command: 'vern.add', arguments: ['helo', 2] } }]);
  h.commands.set('vern.add', (...args) => seen.push(args));
  h.panel.send({ type: 'runCodeAction', id: 'nope' });
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await settle();
  assert.deepEqual(seen, [['helo', 2]]);
});

test('an edit-plus-command fix reaches the document and other files before the command runs', async () => {
  let other;
  const h = await quickFixes((h) => {
    other = h.open('/words.txt', 'a\n');
    const edit = textEdit(h, h.vscode.Uri.file('/a.fw.md'), 0, 4, 'hello');
    textEdit(h, other.uri, 0, 1, 'b', edit);
    return [{ title: 'Both', edit, command: { title: 'Both', command: 'vern.after' } }];
  });
  const seen = [];
  h.commands.set('vern.after', () => seen.push([h.doc.getText(), other.getText()]));
  const [action] = h.actions;
  assert.equal(action.edits.length, 1);
  h.panel.send({ type: 'change', text: 'hello world\n', changes: action.edits, version: 1 });
  h.panel.send({ type: 'runCodeAction', id: action.id });
  await settle();
  assert.deepEqual(seen, [['hello world\n', 'b\n']]);
  assert.deepEqual(h.log.applied.map((a) => a.path), ['/a.fw.md', '/words.txt']);
});

test('a failing command shows its error', async () => {
  const h = await quickFixes(() => [{ title: 'Show details', command: 'vern.details' }]);
  h.commands.set('vern.details', () => {
    throw new Error('no analysis');
  });
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await settle();
  assert.deepEqual(h.log.errors, ['Show details: no analysis']);
});

test("a picker provider's error is shown and the picker is answered", async () => {
  const h = setup({
    pickers: {
      resolve: async () => {
        throw new Error('lexicon is closed');
      },
    },
  });
  const panel = h.openPanel(h.open('/a.fw.md', 'x\n'));
  panel.send({ type: 'ready' });
  panel.send({ type: 'pickerRequest', id: 7, request: { kind: 'gloss' } });
  await settle();
  assert.deepEqual(h.log.errors, ['lexicon is closed']);
  assert.deepEqual(panel.posted.at(-1), { type: 'pickerReply', id: 7, result: null });
});

test('a right click publishes the caret without waiting for the typing debounce', async () => {
  const { doc, panel, take } = await loaded();
  doc.isDirty = true;
  panel.send({ type: 'change', text: 'hello!\nworld\n', changes: [{ from: 5, to: 5, insert: '!' }], version: 1 });
  panel.send({ ...report(1, 6), flush: true });
  await settle();
  assert.equal(doc.getText(), 'hello!\nworld\n');
  assert.deepEqual(pos(take().find((e) => e[0] === 'selection')[1].selection.active), [0, 6]);
});

test('a failed applyEdit runs nothing and publishes no caret from the rejected text', async () => {
  const h = await quickFixes(() => [{ title: 'Add', command: { title: 'Add', command: 'vern.add' } }]);
  const ran = [];
  h.commands.set('vern.add', () => ran.push(1));
  h.take();
  h.faults.rejectApply = true;
  const text = 'helo and much more\nworld\n';
  h.panel.send({ type: 'change', text, changes: [{ from: 4, to: 4, insert: ' and much more' }], version: 1 });
  h.panel.send(report(1, 18));
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await sleep(300);
  assert.deepEqual(ran, []);
  assert.deepEqual(h.log.errors, ['Add: the edit did not reach the document.']);
  assert.deepEqual(h.take(), []);
  assert.deepEqual(pos(h.provider.getActiveLiveEditor().selection.active), [0, 0]);
});

test('a multi-line quick fix on a CRLF file reaches the document and runs its command', async () => {
  const h = await loaded('helo\r\n');
  h.commands.set('vscode.executeCodeActionProvider', () => [
    { title: 'Both', edit: textEdit(h, h.doc.uri, 0, 4, 'hello\n\nmore'), command: { title: 'Both', command: 'vern.after' } },
  ]);
  const ran = [];
  h.commands.set('vern.after', () => ran.push(1));
  h.panel.send({ type: 'codeActionsRequest', id: 1, from: 0, to: 4 });
  await settle();
  const action = h.panel.posted.find((m) => m.type === 'codeActionsReply').actions[0];
  // The webview splices the edit's text as it is.
  const [{ from, to, insert }] = action.edits;
  const text = h.doc.getText().slice(0, from) + insert + h.doc.getText().slice(to);
  h.panel.send({ type: 'change', text, changes: action.edits, version: 1 });
  h.panel.send({ type: 'runCodeAction', id: action.id });
  await settle();
  assert.equal(h.doc.getText(), 'hello\r\n\r\nmore\r\n');
  assert.deepEqual(h.log.errors, []);
  assert.deepEqual(ran, [1]);
});

test('typing while a quick fix applies neither fails it nor skips its command', async () => {
  const h = await quickFixes(() => [{ title: 'Ignore', command: 'vern.ignore' }]);
  const ran = [];
  h.commands.set('vern.ignore', () => ran.push(1));
  const apply = h.vscode.workspace.applyEdit;
  h.vscode.workspace.applyEdit = (edit) => {
    h.vscode.workspace.applyEdit = apply;
    h.panel.send({ type: 'change', text: 'hello x world\n', changes: [{ from: 5, to: 5, insert: ' x' }], version: 2 });
    return apply(edit);
  };
  h.panel.send({ type: 'change', text: 'hello world\n', changes: [{ from: 3, to: 3, insert: 'l' }], version: 1 });
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await settle();
  assert.deepEqual(h.log.errors, []);
  assert.deepEqual(ran, [1]);
});

test('a slow earlier code action reply does not take over the newer menu', async () => {
  const h = await loaded('helo world\n');
  let release;
  let calls = 0;
  h.commands.set('vscode.executeCodeActionProvider', () => {
    const n = ++calls;
    const list = [{ title: `c${n}`, command: `vern.c${n}` }];
    return n === 1 ? new Promise((resolve) => (release = () => resolve(list))) : list;
  });
  const ran = [];
  h.commands.set('vern.c2', () => ran.push(2));
  h.panel.send({ type: 'codeActionsRequest', id: 1, menu: 1, from: 0, to: 4 });
  await settle();
  h.panel.send({ type: 'codeActionsRequest', id: 2, menu: 2, from: 0, to: 4 });
  await settle();
  release();
  await settle();
  const second = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 2);
  h.panel.send({ type: 'runCodeAction', id: second.actions[0].id });
  await settle();
  assert.deepEqual(ran, [2]);
});

/** A host asked for the fixes of two findings of one menu; `answer` lets a provider reply. */
async function twoRequests(list) {
  const h = await loaded('helo wrld\n');
  const waiting = [];
  const ran = [];
  h.commands.set('vscode.executeCodeActionProvider', () => new Promise((resolve) => waiting.push(resolve)));
  h.commands.set('vern.fix', (word) => ran.push(word));
  const ask = async (id, menu) => {
    h.panel.send({ type: 'codeActionsRequest', id, menu, from: 0, to: 4 });
    await settle();
  };
  await ask(1, 1);
  await ask(2, 1);
  const fix = (word) => ({ title: `fix ${word}`, command: { title: 'fix', command: 'vern.fix', arguments: [word] } });
  const answer = async (i) => {
    waiting[i](list(i).map(fix));
    await settle();
  };
  const actions = (id) => h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === id).actions;
  const run = async (action) => {
    h.panel.send({ type: 'runCodeAction', id: action.id });
    await settle();
  };
  return { ...h, ask, answer, actions, run, ran, waiting };
}

for (const order of [[0, 1], [1, 0]]) {
  test(`both findings' command fixes run, when reply ${order[0] + 1} comes first`, async () => {
    const h = await twoRequests((i) => [['helo', 'wrld'][i]]);
    for (const i of order) await h.answer(i);
    await h.run(h.actions(1)[0]);
    await h.run(h.actions(2)[0]);
    assert.deepEqual(h.ran, ['helo', 'wrld']);
  });
}

test('a fix both findings return has one id; a fix of another command has its own', async () => {
  const h = await twoRequests((i) => ['add', ['helo', 'wrld'][i]]);
  await h.answer(0);
  await h.answer(1);
  assert.deepEqual(h.actions(2)[0], h.actions(1)[0]);
  assert.notEqual(h.actions(2)[1].id, h.actions(1)[1].id);
});

test('a fix of an earlier menu, or of a text since changed, says so instead of doing nothing', async () => {
  const h = await twoRequests(() => ['helo']);
  await h.answer(0);
  await h.ask(3, 2);
  await h.answer(1);
  await h.answer(2);
  const gone = 'FWMD: That quick fix is no longer available. Open the list again.';
  await h.run(h.actions(1)[0]);
  assert.deepEqual([h.ran, h.log.warnings], [[], [gone]]);
  await h.run(h.actions(3)[0]);
  assert.deepEqual(h.ran, ['helo']);
  const edit = new h.vscode.WorkspaceEdit();
  textEdit(h, h.doc.uri, 0, 4, 'hello', edit);
  await h.vscode.workspace.applyEdit(edit);
  await h.run(h.actions(3)[0]);
  assert.deepEqual([h.ran, h.log.warnings], [['helo'], [gone, gone]]);
});

test('a quick fix whose edit only creates a file is listed and applied before its command', async () => {
  const h = await quickFixes((h) => {
    const edit = new h.vscode.WorkspaceEdit();
    edit.createFile(h.vscode.Uri.file('/words.txt'));
    return [{ title: 'Create', edit, command: { title: 'Create', command: 'vern.after' } }];
  });
  const seen = [];
  h.commands.set('vern.after', () => seen.push(h.log.fileOperations.length));
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await settle();
  assert.deepEqual(seen, [1]);
  assert.deepEqual(h.log.errors, []);
});

test('an edit left empty by the webview is not reported as failed', async () => {
  const h = await quickFixes((h) => [
    { title: 'Fix', edit: textEdit(h, h.vscode.Uri.file('/a.fw.md'), 0, 4, 'hello'), command: { title: 'F', command: 'vern.f' } },
  ]);
  const ran = [];
  h.commands.set('vern.f', () => ran.push(1));
  h.panel.send({ type: 'change', text: 'hello world\n', changes: h.actions[0].edits, version: 1 });
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await settle();
  assert.deepEqual(h.log.errors, []);
  assert.deepEqual(ran, [1]);
});

test('a report from a webview that is still one outside edit behind is dropped', async () => {
  const h = await loaded('abc\ndef\n');
  h.doc.edit([{ from: 0, to: 0, insert: '1\n' }]);
  h.doc.edit([{ from: 0, to: 0, insert: '2\n2\n2\n' }]);
  h.take();
  h.panel.send({ type: 'versionSync', version: 1 });
  h.panel.send(report(1, 6));
  await settle();
  assert.deepEqual(h.take(), []);
  h.panel.send({ type: 'versionSync', version: 2 });
  h.panel.send({ ...report(2, 14), rev: 2 });
  await settle();
  const selection = h.take().find((e) => e[0] === 'selection');
  assert.deepEqual(pos(selection[1].selection.active), [5, 2]);
});

test('revealRange resolves once the new selection has been published', async () => {
  const { doc, panel, provider, vscode } = await loaded();
  const { Range, Position } = vscode;
  let done = false;
  const revealed = provider
    .revealRange(doc.uri, new Range(new Position(1, 0), new Position(1, 5)))
    .then(() => (done = true));
  await settle();
  assert.equal(done, false);
  panel.send({ ...report(0, 6, 11), revealed: 1 });
  await revealed;
  assert.deepEqual(pos(provider.getActiveLiveEditor().selection.active), [1, 5]);
});

test('a reveal does not resolve on the report of the reveal before it', async () => {
  const { doc, panel, provider, vscode } = await loaded();
  const { Range, Position } = vscode;
  const to = (line) => new Range(new Position(line, 0), new Position(line, 5));
  let done = 0;
  const first = provider.revealRange(doc.uri, to(0)).then(() => done++);
  const second = provider.revealRange(doc.uri, to(1)).then(() => done++);
  await settle();
  panel.send({ ...report(0, 0, 5), revealed: 1 });
  await first;
  await settle();
  assert.equal(done, 1);
  panel.send({ ...report(0, 6, 11), revealed: 2 });
  await second;
  assert.deepEqual(pos(provider.getActiveLiveEditor().selection.active), [1, 5]);
});

test('provider error text cannot become a link in a notification', async () => {
  const h = await quickFixes(() => [{ title: '[t](command:a)', command: 'vern.details' }]);
  h.commands.set('vern.details', () => {
    throw new Error('see [here](command:workbench.action.reloadWindow)');
  });
  h.panel.send({ type: 'runCodeAction', id: h.actions[0].id });
  await settle();
  assert.equal(h.log.errors.length, 1);
  assert.doesNotMatch(h.log.errors[0], /\]\(/);
});

test('each different rewrite of a line warns, and typing on in a rewritten line does not', async () => {
  const { panel, log } = await loaded();
  const rewrite = (before, after) => panel.send({ type: 'rewritten', block: 'paragraph', line: 1, before, after, message: before });
  rewrite('_a_ <http://b>', '*a* [b](http://b)');
  rewrite('*a* [b](http://b)', '*a* [bc](http://b)');
  rewrite('*a* [bc](http://b)', '*a* [bcd](http://b)');
  rewrite('_c_ <http://d>', '*c* [d](http://d)');
  rewrite('_a_ <http://b>', '*a* [b](http://b)');
  // A rewrite of text that was not left by the one before.
  rewrite('*c* [d](http://d)', '*c* [de](http://d)');
  rewrite('*c* [d](http://d)', '*c* [de](http://d)');
  await settle();
  assert.deepEqual(log.warnings, ['FWMD: _a_ <http://b>', 'FWMD: _c_ <http://d>', 'FWMD: *c* [d]\u2060(http://d)']);
});

test('underlines move with an edit until their source publishes new ranges', async () => {
  const h = setup();
  const { Range, Position } = h.vscode;
  const doc = h.open('/a.fw.md', 'a helo wrd\n');
  const diag = (from, to) => ({ message: 'spelling', severity: 1, range: new Range(new Position(0, from), new Position(0, to)) });
  let published = [diag(2, 6), diag(7, 10)];
  h.vscode.languages.getDiagnostics = () => published;
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  const sent = () => {
    panel.send({ type: 'versionSync', version: 1 });
    return panel.posted.findLast((m) => m.type === 'setDiagnostics').diagnostics.map((d) => [d.from, d.to]);
  };
  assert.deepEqual(sent(), [[2, 6], [7, 10]]);
  // A quick fix that lengthens the first word, before the checker has looked again.
  doc.edit([{ from: 2, to: 6, insert: 'hello' }]);
  assert.deepEqual(sent(), [[2, 7], [8, 11]]);
  // Typing at the start of a marked word stays outside its underline.
  doc.edit([{ from: 8, to: 8, insert: 'x' }]);
  assert.deepEqual(sent(), [[2, 7], [9, 12]]);
  published = [diag(9, 12)];
  assert.deepEqual(sent(), [[9, 12]]);
});

/** A fake text editor over `doc`, showing lines `from` to `to`. */
function textEditor(h, doc, caret, [from, to] = [0, 1]) {
  const { Position, Range, Selection } = h.vscode;
  const at = new Position(...caret);
  const editor = { document: doc, viewColumn: 1, selection: new Selection(at, at), revealed: [] };
  editor.visibleRanges = [new Range(new Position(from, 0), new Position(to, 0))];
  editor.revealRange = (range, how) => editor.revealed.push([pos(range.start), how]);
  return editor;
}

const CRLF = 'one\r\ntwo\r\nthree\r\nfour\r\n';

/** A live editor in front, and `vscode.openWith` answering with a text editor. */
async function switching() {
  const h = await loaded(CRLF);
  const opened = textEditor(h, h.doc, [0, 0]);
  h.vscode.window.showTextDocument = async () => opened;
  return { ...h, opened };
}

test('the text editor opens with the live editor\'s caret and selection, centred when it was in view', async () => {
  const { provider, panel, doc, opened, log } = await switching();
  panel.send(report(0, 10, 12, [{ from: 5, to: 15 }]));
  await provider.openTextEditor(doc.uri);
  assert.deepEqual(log.commands, ['vscode.openWith']);
  assert.deepEqual([pos(opened.selection.anchor), pos(opened.selection.active)], [[2, 0], [2, 2]]);
  assert.deepEqual(opened.revealed, [[[2, 0], 2]]);
});

test('a live editor scrolled away from its caret keeps what it showed at the top of the text editor', async () => {
  const { provider, panel, doc, opened } = await switching();
  panel.send(report(0, 1, 1, [{ from: 10, to: 17 }]));
  await provider.openTextEditor(doc.uri);
  assert.deepEqual(pos(opened.selection.active), [0, 1]);
  assert.deepEqual(opened.revealed, [[[2, 0], 3]]);
});

test('text typed just before the switch is in the document, and the caret fits it', async () => {
  const { provider, panel, doc, opened } = await switching();
  panel.send({ type: 'change', text: 'one!\r\ntwo\r\nthree\r\nfour\r\n', changes: [{ from: 3, to: 3, insert: '!' }], version: 1 });
  panel.send(report(1, 4));
  await provider.openTextEditor(doc.uri);
  assert.equal(doc.getText().startsWith('one!'), true);
  assert.deepEqual(pos(opened.selection.active), [0, 4]);
});

test('without a live editor the text editor just opens', async () => {
  const h = setup();
  const doc = h.open('/a.fw.md', CRLF);
  await h.provider.openTextEditor(doc.uri);
  assert.deepEqual(h.log.commands, ['vscode.openWith']);
});

/** The live editor opens in `vscode.openWith`, as it does in VS Code, from the text editor `from`. */
async function openLive(caret, shown, { from = true } = {}) {
  const h = setup();
  const doc = h.open('/a.fw.md', CRLF);
  let panel;
  h.commands.set('vscode.openWith', () => {
    panel = h.openPanel(doc);
    panel.send({ type: 'ready' });
  });
  if (from) h.vscode.window.activeTextEditor = textEditor(h, doc, caret, shown);
  const done = h.provider.openLiveEditor(doc.uri);
  await sleep(150);
  const reveals = panel.posted.filter((m) => m.type === 'revealRange');
  panel.send({ ...report(0, 0), revealed: 1 });
  await done;
  return reveals.map((m) => [m.from, m.to, m.top]);
}

test('the live editor opens with the text editor\'s caret, through revealRange', async () => {
  assert.deepEqual(await openLive([2, 2], [0, 3]), [[12, 12, undefined]]);
});

test('a text editor scrolled away from its caret gives the live editor the caret and its top line', async () => {
  assert.deepEqual(await openLive([0, 2], [2, 3]), [[2, 2, 10]]);
});

test('a caret nobody placed only carries how far the text was scrolled', async () => {
  assert.deepEqual(await openLive([0, 0], [0, 3]), []);
  assert.deepEqual(await openLive([0, 0], [2, 3]), [[10, 10, undefined]]);
  assert.deepEqual(await openLive([2, 2], [0, 3], { from: false }), []);
});

test('files at or below maxRichEditorFileSizeKB open normally', async () => {
  const h = setup({ maxRichEditorFileSizeKB: 1 });
  const exact = 'a'.repeat(1024);
  const doc = h.open('/dir/exact.fw.md', exact);
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();
  assert.deepEqual(panel.posted.map((m) => m.type), ['init']);
  assert.equal(panel.posted[0].text, exact);
});

test('files above maxRichEditorFileSizeKB send tooLarge without sending full text', async () => {
  const openedAsText = [];
  const h = setup({
    maxRichEditorFileSizeKB: 1,
    onOpenAsText: (uri) => openedAsText.push(uri.path),
  });
  // Multi-byte UTF-8: 400 Arabic letters = 800 bytes? Use 600 chars = 1200 bytes > 1024 byte limit.
  const largeText = 'م'.repeat(600);
  assert.ok(largeText.length < 1024);
  const doc = h.open('/dir/big-guide.fw.md', largeText);
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();

  assert.equal(panel.posted.length, 1);
  assert.deepEqual(panel.posted[0], {
    type: 'tooLarge',
    byteLength: Buffer.byteLength(largeText, 'utf8'),
    limitBytes: 1024,
    fileName: 'big-guide.fw.md',
  });
  assert.equal('text' in panel.posted[0], false);

  // Stale change/viewState/revealRange messages while gated do nothing
  panel.send({ type: 'change', text: 'stale', changes: [{ from: 0, to: 0, insert: 'x' }], version: 1 });
  panel.send(report(1, 0));
  await sleep(300);
  assert.equal(h.log.applied.length, 0);
  assert.equal(doc.getText(), largeText);
  assert.equal(
    await h.provider.revealRange(doc.uri, new h.vscode.Range(new h.vscode.Position(0, 0), new h.vscode.Position(0, 1))),
    false,
  );

  // openAsText routes to onOpenAsText / fwmd.openText
  panel.send({ type: 'openAsText' });
  await settle();
  assert.deepEqual(openedAsText, ['/dir/big-guide.fw.md']);
});

test('openAnyway bypasses the size limit for the session and unlocks editing', async () => {
  const h = setup({ maxRichEditorFileSizeKB: 1 });
  const { Range, Position } = h.vscode;
  const largeText = 'x'.repeat(1200);
  const doc = h.open('/huge.fw.md', largeText);
  h.vscode.languages.getDiagnostics = () => [
    { message: 'warn', severity: 1, range: new Range(new Position(0, 0), new Position(0, 1)) },
  ];
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();
  assert.equal(panel.posted.at(-1).type, 'tooLarge');

  panel.send({ type: 'openAnyway' });
  await settle();
  const initMsg = panel.posted.at(-1);
  assert.equal(initMsg.type, 'init');
  assert.equal(initMsg.text, largeText);
  assert.equal(initMsg.diagnostics.length, 1);

  // Edits now reach the document normally and stay bypassed on later host edits
  const nextText = `${largeText}!`;
  panel.send({ type: 'change', text: nextText, changes: [{ from: 1200, to: 1200, insert: '!' }], version: 1 });
  await sleep(300);
  assert.equal(doc.getText(), nextText);
});

test('maxRichEditorFileSizeKB of 0 disables the size limit', async () => {
  const h = setup({ maxRichEditorFileSizeKB: 0 });
  const largeText = 'a'.repeat(5000);
  const doc = h.open('/unlimited.fw.md', largeText);
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();
  assert.deepEqual(panel.posted.map((m) => m.type), ['init']);
  assert.equal(panel.posted[0].text, largeText);
});

test('a gated file transitions to init when shrunk below limit, and updates size when still over', async () => {
  const h = setup({ maxRichEditorFileSizeKB: 1 });
  const doc = h.open('/shrink.fw.md', 'a'.repeat(1500));
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();
  assert.equal(panel.posted.at(-1).type, 'tooLarge');
  assert.equal(panel.posted.at(-1).byteLength, 1500);

  doc.edit([{ from: 0, to: 300, insert: '' }]);
  await settle();
  assert.equal(panel.posted.at(-1).type, 'tooLarge');
  assert.equal(panel.posted.at(-1).byteLength, 1200);

  doc.edit([{ from: 0, to: 500, insert: '' }]);
  await settle();
  assert.equal(panel.posted.at(-1).type, 'init');
  assert.equal(panel.posted.at(-1).text.length, 700);
});

test('disposing a gated session is clean and sends no further messages', async () => {
  const h = setup({ maxRichEditorFileSizeKB: 1 });
  const doc = h.open('/close.fw.md', 'a'.repeat(1500));
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();
  assert.equal(panel.posted.length, 1);

  panel.close();
  const countAfterClose = panel.posted.length;
  doc.edit([{ from: 0, to: 1000, insert: '' }]);
  panel.send({ type: 'openAnyway' });
  await settle();
  assert.equal(panel.posted.length, countAfterClose);
  assert.equal(h.log.applied.length, 0);
});

test('openLink opens safe external schemes (https, http, mailto, silfw) and rejects unsafe or relative URLs', async () => {
  const { panel, log } = await loaded();
  const allowed = [
    'https://example.org/docs',
    'http://example.org/page',
    'mailto:writer@example.org',
    'silfw://localhost/link?app=flex&guid=1234',
  ];
  const blocked = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'command:workbench.action.quit',
    'file:///etc/passwd',
    '/lexicon/relative',
    'silfw://bad\nnewline',
  ];
  for (const href of [...allowed, ...blocked]) {
    panel.send({ type: 'openLink', href });
  }
  await settle();
  assert.deepEqual(log.openedExternal, allowed);
});

test('init carries the document line ending even for a one-line CRLF file (#260)', async () => {
  const h = setup();
  const doc = h.open('/crlf.fw.md', 'hello');
  doc.ending = '\r\n';
  const panel = h.openPanel(doc);
  panel.send({ type: 'ready' });
  await settle();
  assert.equal(panel.posted[0].type, 'init');
  assert.equal(panel.posted[0].eol, '\r\n');
});

test('reloading the webview resets the host menu number and clears old fixes (#246)', async () => {
  const h = await loaded('helo world\n');
  let round = 1;
  const ran = [];
  h.commands.set('vscode.executeCodeActionProvider', () => [{ title: `fix ${round}`, command: { title: 'fix', command: 'vern.fix', arguments: [round] } }]);
  h.commands.set('vern.fix', (n) => ran.push(n));

  // Webview opens menu 1 before reload.
  h.panel.send({ type: 'codeActionsRequest', id: 1, menu: 1, from: 0, to: 4 });
  await settle();
  const firstId = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 1).actions[0].id;

  // Webview reloads; its menu counter starts back at 1.
  round = 2;
  h.panel.send({ type: 'ready' });
  await settle();

  // The old fix from before reload is gone.
  h.panel.send({ type: 'runCodeAction', id: firstId });
  await settle();
  assert.deepEqual(ran, []);
  assert.equal(h.log.warnings.length, 1);

  // Menu 1 after reload is treated as a fresh menu and runs.
  h.panel.send({ type: 'codeActionsRequest', id: 2, menu: 1, from: 0, to: 4 });
  await settle();
  const secondId = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 2).actions[0].id;
  assert.notEqual(secondId, firstId);
  h.panel.send({ type: 'runCodeAction', id: secondId });
  await settle();
  assert.deepEqual(ran, [2]);
});

test('fixes with the same title whose command arguments only serialize alike keep distinct ids (#246)', async () => {
  const cases = [
    [[Number.NaN], [null]],
    [[undefined], [null]],
    [[{ a: 1 }], [{ a: 1, b: undefined }]],
    [[/a/], [/b/]],
    [[new Map([['a', 1]])], [new Map([['b', 2]])]],
  ];
  for (const [argsA, argsB] of cases) {
    const h = await loaded('helo wrld\n');
    let call = 0;
    h.commands.set('vscode.executeCodeActionProvider', () => [
      { title: 'Same', command: { title: 'Same', command: 'vern.same', arguments: call++ === 0 ? argsA : argsB } },
    ]);
    h.panel.send({ type: 'codeActionsRequest', id: 1, menu: 1, from: 0, to: 4 });
    h.panel.send({ type: 'codeActionsRequest', id: 2, menu: 1, from: 5, to: 9 });
    await settle();
    const id1 = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 1).actions[0].id;
    const id2 = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 2).actions[0].id;
    assert.notEqual(id1, id2, JSON.stringify([argsA, argsB]));
  }

  // Genuinely equal plain arguments still share one id.
  const h = await loaded('helo wrld\n');
  h.commands.set('vscode.executeCodeActionProvider', () => [
    { title: 'Same', command: { title: 'Same', command: 'vern.same', arguments: [1, 'x', { ok: true }] } },
  ]);
  h.panel.send({ type: 'codeActionsRequest', id: 1, menu: 1, from: 0, to: 4 });
  h.panel.send({ type: 'codeActionsRequest', id: 2, menu: 1, from: 5, to: 9 });
  await settle();
  const id1 = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 1).actions[0].id;
  const id2 = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 2).actions[0].id;
  assert.equal(id1, id2);
});

test('commandNotApplied warns the writer (#263)', async () => {
  const { panel, log } = await loaded();
  panel.send({ type: 'commandNotApplied', message: 'Move the cursor into the document text.' });
  await settle();
  assert.deepEqual(log.warnings, ['FWMD: Move the cursor into the document text.']);
});

test('a late codeActionsRequest reply cannot overwrite or pollute a new menu with the same number after reload or edit', async () => {
  // Reload case: request A (menu 1) hangs while webview reloads and request B (menu 1) resolves.
  {
    const h = await loaded('helo world\n');
    const ran = [];
    let releaseA;
    let call = 0;
    h.commands.set('vscode.executeCodeActionProvider', () => {
      call++;
      if (call === 1) {
        return new Promise((resolve) => {
          releaseA = () =>
            resolve([
              { title: 'Fix', command: { title: 'Fix', command: 'vern.old', arguments: [] } },
              { title: 'Stale only', command: { title: 'Stale only', command: 'vern.stale', arguments: [] } },
            ]);
        });
      }
      return [{ title: 'Fix', command: { title: 'Fix', command: 'vern.new', arguments: [] } }];
    });
    h.commands.set('vern.old', () => ran.push('old'));
    h.commands.set('vern.stale', () => ran.push('stale'));
    h.commands.set('vern.new', () => ran.push('new'));

    h.panel.send({ type: 'codeActionsRequest', id: 1, menu: 1, from: 0, to: 4 });
    await settle();

    h.panel.send({ type: 'ready' });
    await settle();

    h.panel.send({ type: 'codeActionsRequest', id: 2, menu: 1, from: 0, to: 4 });
    await settle();
    const newId = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 2).actions[0].id;

    releaseA();
    await settle();
    const oldReply = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 1);
    const staleOnlyId = oldReply.actions.find((a) => a.title === 'Stale only').id;

    h.panel.send({ type: 'runCodeAction', id: newId });
    await settle();
    assert.deepEqual(ran, ['new'], 'stale reply must not overwrite the new menu fix');

    h.panel.send({ type: 'runCodeAction', id: staleOnlyId });
    await settle();
    assert.deepEqual(ran, ['new'], 'stale reply must not add actions to the new menu');
  }

  // Edit case: request A (menu 1) hangs while document changes (clearing #codeActions).
  {
    const h = await loaded('helo world\n');
    const ran = [];
    let releaseA;
    h.commands.set('vscode.executeCodeActionProvider', () =>
      new Promise((resolve) => {
        releaseA = () => resolve([{ title: 'Old edit fix', command: { title: 'Old', command: 'vern.old', arguments: [] } }]);
      }),
    );
    h.commands.set('vern.old', () => ran.push('old'));

    h.panel.send({ type: 'codeActionsRequest', id: 1, menu: 1, from: 0, to: 4 });
    await settle();

    h.doc.edit([{ from: 0, to: 4, insert: 'hello' }]);
    await settle();

    releaseA();
    await settle();
    const oldId = h.panel.posted.find((m) => m.type === 'codeActionsReply' && m.id === 1).actions[0].id;

    h.panel.send({ type: 'runCodeAction', id: oldId });
    await settle();
    assert.deepEqual(ran, [], 'stale reply after edit must not repopulate #codeActions');
  }
});
