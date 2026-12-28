// The live editor's two sides joined by hand: the real host, webview client and editor over the fake VS Code. Messages
// wait in a queue in each direction and applyEdit waits to be released, so a test picks the order things happen in.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import * as fwmdEditor from '@fwmd/editor';
import { buildSync } from 'esbuild';
import { redo, undo } from 'prosemirror-history';
import { EditorView } from 'prosemirror-view';
import { createRealm, installGlobals, restoreGlobals } from '../../editor/test/_dom-harness.mjs';
import { fakeVscode } from './_fake-vscode.mjs';
import { pkgDir } from './_load.mjs';

const bundle = (rel) => {
  const path = resolve(pkgDir, rel);
  const code = buildSync({ entryPoints: [path], bundle: true, platform: 'node', format: 'cjs', target: 'node22',
    packages: 'external', write: false }).outputFiles[0].text;
  const fn = new Function('exports', 'require', 'module', 'setTimeout', 'clearTimeout', 'Date', code);
  const req = createRequire(path);
  return (modules, timers) => {
    const mod = { exports: {} };
    fn(mod.exports, (id) => modules[id] ?? req(id), mod, timers.set, timers.clear, timers.Date);
    return mod.exports;
  };
};
const loadHost = bundle('src/live-editor.ts');
const loadWeb = bundle('src/webview/client.ts');

const tick = () => new Promise((done) => setImmediate(done));
let realm;

/** Runs `body` with a loaded live editor on `text`. */
export async function twoSides(text, body) {
  realm ??= createRealm();
  const globals = installGlobals(realm.window);
  realm.document.body.innerHTML = '<div id="root"></div>';

  // The editor keeps its view to itself; undo needs it.
  let view = null;
  const updateState = EditorView.prototype.updateState;
  EditorView.prototype.updateState = function (state) {
    if (this.dom.classList.contains('fwmd-pm')) view = this;
    return updateState.call(this, state);
  };

  const waiting = new Map();
  let timerId = 0;
  let now = 0; // moves only in `advance`
  const timers = {
    set: (fn, ms = 0) => (waiting.set(++timerId, { fn, due: now + ms }), timerId),
    clear: (id) => waiting.delete(id),
    Date: class extends Date {
      static now() {
        return now;
      }
    },
  };

  const fake = fakeVscode();
  const doc = fake.open('/a.fw.md', text);
  const applies = [];
  const applyNow = fake.vscode.workspace.applyEdit;
  fake.vscode.workspace.applyEdit = (edit) =>
    new Promise((done) => {
      const version = doc.version;
      // As VS Code does, refuse an edit made for an older version of the document.
      applies.push(async (refuse) => done(!refuse && doc.version === version && (await applyNow(edit))));
    });
  const saving = [];
  fake.vscode.workspace.onWillSaveTextDocument = (listener) => (saving.push(listener), { dispose() {} });

  const languages = [];
  const languageListeners = [];
  const host = loadHost({ vscode: fake.vscode, '@fwmd/editor': fwmdEditor }, timers);
  const provider = new host.FwmdCustomEditorProvider({
    extensionUri: fake.vscode.Uri.file('/ext'),
    getWritingSystems: () => ({}),
    pickerRegistry: { kinds: () => [], onDidChange: () => ({ dispose() {} }), resolve: async () => null },
    customBlockRegistry: {
      onDidChange: (listener) => (languageListeners.push(listener), { dispose() {} }),
      languages: () => [...languages],
      resolve: async () => null,
    },
    statusBarItem: { show() {}, hide() {} },
    onOpenAsText: () => {},
  });
  const carets = [];
  provider.onDidChangeLiveEditorSelection((e) => carets.push(e.selection));

  const toHost = [];
  const toWeb = [];
  let actionId;
  const panel = fake.panel();
  panel.webview.postMessage = (message) => {
    if (message.type === 'codeActionsReply') actionId = message.actions?.[0]?.id;
    toWeb.push(structuredClone(message));
  };
  provider.resolveCustomTextEditor(doc, panel);

  let receive;
  let editor = null;
  const client = loadWeb({ '@fwmd/editor': fwmdEditor }, timers).mountWebviewClient(
    realm.document.getElementById('root'),
    {
      postMessage: (message) => toHost.push(structuredClone(message)),
      onMessage: (handler) => ((receive = handler), () => {}),
      createEditor: (slot, initial, options) => {
        editor = fwmdEditor.createFwmdEditor(slot, initial, options);
        editor.setWritingSystems(options.writingSystems ?? {});
        return editor;
      },
    },
  );

  const sides = {
    doc, fake, panel, toHost, toWeb, applies, carets,
    /** The id of the first quick fix last listed. */
    actionId: () => actionId,
    get editor() {
      return editor;
    },
    /** The editor's ProseMirror view. */
    get view() {
      return view;
    },
    /** A keystroke: `insert` replaces the `remove` characters that follow the first `after`. */
    type(insert, after, remove = 0) {
      const at = editor.getText().indexOf(after);
      if (at < 0) return false;
      const from = at + after.length;
      return editor.applyEdits([{ from, to: from + remove, insert }]);
    },
    undo: (command = undo) => command(view.state, view.dispatch),
    redo: () => sides.undo(redo),
    /** Something else changes the file. */
    async outside(change) {
      const next = change(doc.text);
      let a = 0;
      while (a < doc.text.length && doc.text[a] === next[a]) a++;
      let b = 0;
      while (b < doc.text.length - a && b < next.length - a && doc.text.at(-1 - b) === next.at(-1 - b)) b++;
      doc.edit([{ from: a, to: doc.text.length - b, insert: next.slice(a, next.length - b) }]);
      await tick();
    },
    /** A companion registers or drops a renderer, which remounts an editor that has such a fence. */
    changeLanguages() {
      if (languages.length) languages.length = 0;
      else languages.push('mermaid');
      for (const listener of languageListeners) listener();
    },
    /** Saving asks the webview for its text. The promise ends once the messages have been delivered. */
    save() {
      const saved = [];
      for (const listener of saving) listener({ document: doc, waitUntil: (p) => saved.push(p) });
      return Promise.all(saved);
    },
    async host(count = 1) {
      for (let i = 0; i < count && toHost.length; i++) {
        panel.send(toHost.shift());
        await tick();
      }
    },
    async web(count = 1) {
      for (let i = 0; i < count && toWeb.length; i++) {
        receive(toWeb.shift());
        await tick();
      }
    },
    async settleApply({ refuse = false } = {}) {
      await applies.shift()?.(refuse);
      await tick();
    },
    /** Fires what is waiting now: the typing debounce, the webview's caret report. */
    async timers() {
      for (let i = waiting.size; i > 0; i--) await sides.timer();
    },
    async timer(id = waiting.keys().next().value) {
      if (id === undefined) return;
      const { fn } = waiting.get(id);
      waiting.delete(id);
      fn();
      await tick();
    },
    /** Lets `ms` pass, firing what falls due on the way. */
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const [id, next] = [...waiting].sort((a, b) => a[1].due - b[1].due)[0] ?? [];
        if (id === undefined || next.due > end) break;
        now = next.due;
        await sides.timer(id);
      }
      now = end;
    },
    /** Delivers everything, fires every timer and lets every apply through until nothing is left to do. */
    async drain() {
      for (let i = 0; i < 1000; i++) {
        await tick();
        if (toHost.length) await sides.host();
        else if (toWeb.length) await sides.web();
        else if (applies.length) await sides.settleApply();
        else if (waiting.size) await sides.timer();
        else return;
      }
      throw new Error('the two sides never came to rest');
    },
  };

  try {
    await sides.drain();
    return await body(sides);
  } finally {
    client.dispose();
    provider.dispose();
    EditorView.prototype.updateState = updateState;
    restoreGlobals(globals);
  }
}
