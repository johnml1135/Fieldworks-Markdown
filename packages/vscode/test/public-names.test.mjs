// The names other extensions rely on. vern (johnml1135/vern, a spell checker) builds on a pinned commit of our main
// and uses them; Motif may follow. A failure here would break them although our own tests pass. If a change is
// meant, update this file, add a CHANGELOG entry and tell vern: see "What other extensions may rely on" in
// packages/vscode/README.md.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { fakeVscode } from './_fake-vscode.mjs';
import { pkgDir } from './_load.mjs';

const readJson = (path) => JSON.parse(readFileSync(resolve(pkgDir, path), 'utf8'));
const manifest = readJson('package.json');

/** Every member of every type in `@fwmd/editor/vscode-api`. */
const API_TYPES = {
  ActiveSpanInfo: ['lang', 'via', 'dir', 'name', 'font', 'keyboard'],
  CustomBlockRenderRequest: ['language', 'info', 'body', 'editable', 'documentUri'],
  CustomBlockRenderResult: ['text', 'html'],
  CustomBlockRenderer: 'type',
  ExternalDecoration: ['start', 'end', 'style', 'color', 'hoverMessage'],
  ExternalDecorationStyle: ["'underline'", "'box'"],
  FwmdApi: [
    'apiVersion',
    'extendMarkdownIt',
    'registerWritingSystems',
    'onDidChangeWritingSystems',
    'hasFwmdMarker',
    'registerPicker',
    'registerCustomBlockRenderer',
    'getActiveWritingSystem',
    'onDidChangeActiveWritingSystem',
    'getVisibleLiveDocuments',
    'onDidChangeVisibleLiveDocuments',
    'visibleLiveEditors',
    'onDidChangeVisibleLiveEditors',
    'getActiveLiveEditor',
    'onDidChangeActiveLiveEditor',
    'onDidChangeLiveEditorSelection',
    'onDidChangeLiveEditorVisibleRanges',
    'revealRange',
    'setDecorations',
  ],
  LiveDecorationRange: ['range', 'style', 'color', 'hoverMessage'],
  LiveEditor: ['document', 'documentVersion', 'selection', 'visibleRanges', 'viewColumn'],
  PickerContext: ['documentUri'],
  PickerKind: ["'link'", "'morpheme'", "'gloss'", "'picture'"],
  PickerProvider: 'type',
  PickerRequest: ['kind', 'lang', 'exampleLang', 'word', 'morpheme', 'query', 'currentHref', 'currentGuid'],
  PickerResult: ['text', 'gloss', 'pos', 'href', 'guid', 'alt', 'title'],
  RevealRangeOptions: ['preserveFocus'],
  WritingSystemMap: 'type',
  WritingSystemOverride: ['name', 'font', 'direction', 'fontSizeScale', 'keyboard'],
  WritingSystemProvider: ['getWritingSystems', 'onDidChange'],
};

/** The exports of markdown-it-fwmd's entries that are promised; `types` exist only for the compiler. */
const LIBRARY = {
  '.': {
    entry: 'index',
    values: ['default', 'fwmdSyntax', 'readMeta', 'check', 'resolveWritingSystem', 'parseFrontMatter'],
    types: ['Ctx', 'Diagnostic', 'CheckOptions', 'ResolvedWs', 'KeyboardRef', 'Meta'],
  },
  './ws': {
    entry: 'ws',
    values: ['parseKeyboard', 'resolveWs', 'wsEntries', 'resolveWritingSystem', 'parseFrontMatter', 'scanKeyboards'],
    types: ['WsProps', 'KeyboardRef', 'ResolvedWs', 'Meta'],
  },
  './runs': {
    entry: 'runs',
    values: [
      'readContext',
      'normalizeLabel',
      'isGlossFenceLine',
      'readDefinitions',
      'advanceDivs',
      'readBlockSteps',
      'readBlock',
      'canCutBefore',
    ],
    types: [
      'CutAnswer',
      'LineAt',
      'Diagnostic',
      'RunKind',
      'Run',
      'DocContext',
      'OpenDiv',
      'DivStack',
      'FenceState',
      'BlockAt',
      'PieceStart',
      'ReadResult',
    ],
  },
};

test('extension id, editor ids and a loadable extension folder', () => {
  assert.equal(`${manifest.publisher}.${manifest.name}`, 'johnml1135.fwmd');
  // VS Code gives an editor's id to `webview/context` menus as the context key `webviewId`.
  assert.deepEqual(
    manifest.contributes.customEditors.map((e) => e.viewType),
    ['fwmd.liveEditor', 'fwmd.liveEditorMarkdown'],
  );
  // vern loads this folder as an extension after `npm run build`.
  const named = [
    manifest.main,
    manifest.icon,
    ...manifest.contributes.grammars.map((g) => g.path),
    ...manifest.contributes['markdown.previewStyles'],
    './dist/webview.js',
    './dist/webview.css',
    './dist/check-worker.cjs',
  ];
  for (const file of named) assert.ok(existsSync(resolve(pkgDir, file)), `${file} is missing`);
});

test("the Rich Text Editor's context menu section is fwmdEditor", () => {
  const { window } = new JSDOM('<div></div>');
  const root = window.document.querySelector('div');
  // Bundled with the editor, which is an ES module only.
  const code = buildSync({
    entryPoints: [resolve(pkgDir, 'src/webview/client.ts')],
    bundle: true,
    format: 'cjs',
    target: 'node22',
    write: false,
  }).outputFiles[0].text;
  const mod = { exports: {} };
  new Function('exports', 'module', code)(mod.exports, mod);
  const { mountWebviewClient } = mod.exports;
  const client = mountWebviewClient(root, { postMessage() {}, onMessage: () => () => {} });
  const context = root.querySelector('[data-vscode-context]').getAttribute('data-vscode-context');
  assert.equal(JSON.parse(context).webviewSection, 'fwmdEditor');
  client.dispose();
  window.close();
});

/** Activates the extension over a fake VS Code, keeping the editor provider it registers. */
function activate() {
  const fake = fakeVscode();
  const nothing = () => ({ dispose() {} });
  const providers = {};
  const options = {};
  Object.assign(fake.vscode, {
    Disposable: class {
      constructor(dispose) {
        this.dispose = dispose;
      }
    },
    StatusBarAlignment: { Right: 2 },
    ExtensionMode: { Production: 1, Test: 3 },
  });
  Object.assign(fake.vscode.window, {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerCustomEditorProvider(viewType, provider, given) {
      providers[viewType] = provider;
      options[viewType] = given;
      return nothing();
    },
  });
  Object.assign(fake.vscode.workspace, {
    textDocuments: [],
    getConfiguration: () => ({ get: () => undefined }),
    onDidChangeConfiguration: nothing,
    onDidOpenTextDocument: nothing,
    onDidCloseTextDocument: nothing,
  });
  fake.vscode.commands.registerCommand = nothing;
  fake.vscode.languages.createDiagnosticCollection = () => ({ set() {}, delete() {}, dispose() {} });

  const absPath = resolve(pkgDir, 'src/extension.ts');
  const code = buildSync({
    entryPoints: [absPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    packages: 'external',
    write: false,
  }).outputFiles[0].text;
  const req = createRequire(absPath);
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', code)(
    mod.exports,
    (id) => (id === 'vscode' ? fake.vscode : req(id)),
    mod,
  );
  const context = { subscriptions: [], extensionPath: pkgDir, extensionUri: fake.vscode.Uri.file('/ext') };
  return { ...fake, providers, options, context, api: mod.exports.activate(context) };
}

test('activate() hands out every member of FwmdApi and of a live editor', async () => {
  const { api, providers, context, open, panel } = activate();
  assert.equal(api.apiVersion, 1);
  assert.deepEqual(Object.keys(api).sort(), [...API_TYPES.FwmdApi].sort());
  assert.equal(api.hasFwmdMarker('---\nfwmd: 1\n---\n'), true, 'the marker is `fwmd: 1`');
  assert.equal(api.hasFwmdMarker('---\nfwmd: 2\n---\n'), false);

  for (const registration of [
    api.registerWritingSystems({ getWritingSystems: () => ({}) }),
    api.registerPicker('gloss', () => null),
    api.registerCustomBlockRenderer('mermaid', () => null),
  ]) {
    assert.equal(typeof registration.dispose, 'function');
    registration.dispose();
  }

  const view = panel();
  providers['fwmd.liveEditor'].resolveCustomTextEditor(open('/a.fw.md', 'hello\n'), view);
  view.send({ type: 'ready' });
  view.send({ type: 'viewState', version: 0, anchor: 0, head: 0, visible: [{ from: 0, to: 5 }] });
  await new Promise((done) => setImmediate(done));
  const editor = api.getActiveLiveEditor();
  assert.deepEqual(Object.keys(editor).sort(), [...API_TYPES.LiveEditor].sort());
  assert.deepEqual(api.visibleLiveEditors, [editor]);

  view.close();
  for (const subscription of context.subscriptions) subscription.dispose();
});

test('Ctrl+F finds text in the Rich Text Editor', () => {
  const { options } = activate();
  for (const viewType of ['fwmd.liveEditor', 'fwmd.liveEditorMarkdown']) {
    assert.equal(options[viewType].webviewOptions.enableFindWidget, true, viewType);
  }
});

test('@fwmd/editor/vscode-api has every type and member', () => {
  const entry = readJson('../editor/package.json').exports['./vscode-api'];
  const dist = resolve(pkgDir, '../editor/dist');
  assert.equal(resolve(pkgDir, '../editor', entry.types), resolve(dist, 'vscode-api.d.cts'));
  const found = {};
  // The second file holds what the entry shares with the editor, and re-exports.
  for (const file of ['vscode-api.d.cts', 'shared-types.d.cts']) {
    const path = resolve(dist, file);
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const node of source.statements) {
      if (ts.isInterfaceDeclaration(node)) {
        found[node.name.text] = node.members.map((m) => m.name.getText());
      } else if (ts.isTypeAliasDeclaration(node)) {
        found[node.name.text] =
          ts.isUnionTypeNode(node.type) && node.type.types.every(ts.isLiteralTypeNode)
            ? node.type.types.map((t) => t.getText().replaceAll('"', "'"))
            : 'type';
      }
    }
  }
  const program = ts.createProgram([resolve(dist, 'vscode-api.d.cts')], { module: ts.ModuleKind.NodeNext, types: [] });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(resolve(dist, 'vscode-api.d.cts'));
  assert.deepEqual(
    checker.getExportsOfModule(checker.getSymbolAtLocation(source)).map((s) => s.name).sort(),
    Object.keys(API_TYPES).sort(),
    'what the entry exports',
  );
  assert.deepEqual(found, API_TYPES);
});

test('markdown-it-fwmd, /ws and /runs export what they did', async () => {
  const libDir = resolve(pkgDir, '../markdown-it-fwmd');
  const { exports } = readJson('../markdown-it-fwmd/package.json');
  const require = createRequire(resolve(pkgDir, 'package.json'));
  for (const [subpath, { entry, values, types }] of Object.entries(LIBRARY)) {
    assert.ok(exports[subpath], `package.json no longer exports ${subpath}`);
    const id = `markdown-it-fwmd${subpath.slice(1)}`;
    for (const [how, module] of [['require', require(id)], ['import', await import(id)]]) {
      assert.deepEqual(values.filter((name) => module[name] === undefined), [], `${how} ${id}`);
    }
    const path = resolve(libDir, `dist/esm/${entry}.d.ts`);
    const program = ts.createProgram([path], { module: ts.ModuleKind.NodeNext, types: [] });
    const checker = program.getTypeChecker();
    const declared = checker
      .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(path)))
      .map((symbol) => symbol.name);
    assert.deepEqual([...values, ...types].filter((name) => !declared.includes(name)), [], `${id} types`);
  }
});
