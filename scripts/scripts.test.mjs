// scripts/build.mjs rebuilds whenever an answer could differ and does nothing otherwise; scripts/test.mjs fails whenever
// a test does and leaves out only what passed unchanged. A small copy of the workspace (its own sources, this
// repository's compilers) keeps each build cheap. Run after changing either script: npm run test:scripts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync,
  utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import './check-marketplace.test.mjs'; // the publish checks
import './node-modules.test.mjs'; // .stile/'s worktree install

const repo = resolve(import.meta.dirname, '..');
const root = mkdtempSync(join(tmpdir(), 'fwmd-build-'));
after(() => rmSync(root, { recursive: true, force: true }));

const at = (path) => join(root, path);
const read = (path) => readFileSync(at(path), 'utf8');
const write = (path, text) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), typeof text === 'string' ? text : JSON.stringify(text));
};
const LIB = 'packages/markdown-it-fwmd';
const tsconfig = (o) => ({ compilerOptions: { target: 'ES2022', lib: ['ES5'], types: [], rootDir: 'src', strict: true, ...o }, include: ['src'] });
const WORKSPACE = {
  'package.json': { private: true },
  'package-lock.json': '{}',
  [`${LIB}/package.json`]: {
    name: 'markdown-it-fwmd',
    exports: { '.': { types: './dist/esm/index.d.ts', import: './dist/esm/index.js', require: './dist/cjs/index.js' } },
  },
  [`${LIB}/tsconfig.esm.json`]: tsconfig({ module: 'ES2022', moduleResolution: 'node10', declaration: true, outDir: 'dist/esm' }),
  [`${LIB}/tsconfig.cjs.json`]: tsconfig({ module: 'commonjs', moduleResolution: 'node10', declaration: true, outDir: 'dist/cjs' }),
  [`${LIB}/src/index.ts`]: "export { greet } from './greet.js';\nexport type { Name } from './greet.js';\n",
  [`${LIB}/src/greet.ts`]: "export type Name = string;\nexport const greet = (name: Name): string => 'hello ' + name;\n",
  'packages/editor/package.json': { name: '@fwmd/editor', type: 'module', exports: { '.': './dist/index.js' } },
  'packages/editor/tsconfig.json': tsconfig({ module: 'NodeNext', moduleResolution: 'NodeNext', declaration: true, outDir: 'dist' }),
  'packages/editor/src/index.ts': "import { greet, type Name } from 'markdown-it-fwmd';\nexport const both = (a: Name, b: Name): string => greet(a) + greet(b);\n",
  'packages/vscode/package.json': { name: 'fwmd' },
  'packages/vscode/tsconfig.json': tsconfig({ module: 'NodeNext', moduleResolution: 'NodeNext', noEmit: true }),
  'packages/vscode/tsconfig.webview.json': tsconfig({ module: 'ESNext', moduleResolution: 'Bundler', noEmit: true }),
  'packages/vscode/src/extension.ts': "import { greet } from 'markdown-it-fwmd';\nexport const hi: string = greet('vs code');\n",
  'packages/vscode/src/check-worker.ts': "import { small } from 'small';\nexport const n: number = small;\n",
  'packages/vscode/src/webview/main.ts': "import { both } from '@fwmd/editor';\nimport './main.css';\nconst text: string = both('a', 'b');\nexport { text };\n",
  'packages/vscode/src/webview/main.css': 'p { color: red }\n',
  'packages/vscode/src/webview/css.d.ts': "declare module '*.css';\n",
  'packages/vscode/src/webview/preview.ts': 'export const shown = 1;\n',
  'node_modules/small/package.json': { name: 'small', main: 'index.js', types: 'index.d.ts' },
  'node_modules/small/index.js': 'exports.small = 1;\n',
  'node_modules/small/index.d.ts': 'export declare const small: number;\n',
  'node_modules/.package-lock.json': '{}',
};

function build(args = [], nodeArgs = []) {
  const r = spawnSync(process.execPath, [...nodeArgs, at('scripts/build.mjs'), ...args], { encoding: 'utf8' });
  const did = Object.fromEntries([...r.stdout.matchAll(/^([\w-]+): (\w+), \d+ ms$/gm)].map((m) => [m[1], m[2]]));
  return { status: r.status, did, text: r.stdout + r.stderr };
}
function built(did, args, nodeArgs) {
  const r = build(args, nodeArgs);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(r.did, did, r.text);
}
const outputs = () =>
  Object.fromEntries(
    ['markdown-it-fwmd', 'editor', 'vscode'].flatMap((p) => {
      const dist = `packages/${p}/dist`;
      const files = readdirSync(at(dist), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
      return files.map((e) => join(e.parentPath, e.name)).sort().map((f) => [f.slice(root.length + 1), readFileSync(f, 'utf8')]);
    }),
  );
/** What a build from nothing makes of the sources as they are; the incremental state is discarded. */
function fromNothing() {
  for (const p of ['markdown-it-fwmd', 'editor', 'vscode']) rmSync(at(`packages/${p}/dist`), { recursive: true, force: true });
  rmSync(at('.build'), { recursive: true, force: true });
  built(ALL);
  return outputs();
}
const ALL = { 'markdown-it-fwmd': 'full', editor: 'full', vscode: 'bundled' };

mkdirSync(at('scripts'), { recursive: true });
for (const f of ['build.mjs', 'test.mjs', 'test-files.mjs']) copyFileSync(join(repo, 'scripts', f), at(`scripts/${f}`));
mkdirSync(at('node_modules/@fwmd'), { recursive: true });
for (const [name, to] of [
  ['typescript', join(repo, 'node_modules/typescript')],
  ['esbuild', join(repo, 'node_modules/esbuild')],
  ['markdown-it-fwmd', at(LIB)],
  ['@fwmd/editor', at('packages/editor')],
]) symlinkSync(to, at(`node_modules/${name}`), 'junction');

beforeEach(() => {
  for (const [path, text] of Object.entries(WORKSPACE)) write(path, text);
  const r = build();
  assert.equal(r.status, 0, r.text);
});

test('nothing changed: nothing is written, whatever the file times say', () => {
  const now = new Date();
  assert.equal(build(['vscode-types']).status, 0);
  for (const path of Object.keys(WORKSPACE)) utimesSync(at(path), now, now);
  built({}, ['vscode', 'vscode-types']);
});

test('a source edit rebuilds what it reaches, as a build from nothing would', () => {
  write(`${LIB}/src/greet.ts`, WORKSPACE[`${LIB}/src/greet.ts`].replace('hello', 'goodbye'));
  built({ 'markdown-it-fwmd': 'incremental', vscode: 'bundled' }); // no type changed, so the editor's output stands
  const incremental = outputs();
  assert.match(incremental['packages/vscode/dist/webview.js'], /goodbye/);
  assert.deepEqual(incremental, fromNothing());
});

test('older content with an older file time, as after a branch switch, is built', () => {
  write(`${LIB}/src/greet.ts`, WORKSPACE[`${LIB}/src/greet.ts`].replace('hello', 'goodbye'));
  built({ 'markdown-it-fwmd': 'incremental', vscode: 'bundled' });
  write(`${LIB}/src/greet.ts`, WORKSPACE[`${LIB}/src/greet.ts`]);
  utimesSync(at(`${LIB}/src/greet.ts`), new Date(0), new Date(0));
  built({ 'markdown-it-fwmd': 'incremental', vscode: 'bundled' });
  assert.match(read('packages/vscode/dist/webview.js'), /hello/);
});

test('a type error in a dependent package fails every time until it is gone', () => {
  write(`${LIB}/src/greet.ts`, 'export type Name = number;\nexport const greet = (name: Name): string => String(name);\n');
  write('packages/vscode/src/extension.ts', "import { greet } from 'markdown-it-fwmd';\nexport const hi: number = greet(1);\n");
  for (let i = 0; i < 2; i++) {
    const r = build(['vscode-types']);
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, /extension\.ts.*TS2322/);
  }
  write('packages/editor/src/index.ts', "import { greet } from 'markdown-it-fwmd';\nexport const both = (a: string): string => greet(a);\n");
  for (let i = 0; i < 2; i++) {
    const r = build();
    assert.equal(r.status, 1, r.text);
    assert.match(r.text, /editor\/src\/index\.ts.*TS2345/);
    assert.equal(r.did.vscode, undefined);
  }
});

test('an output that is missing, altered or left over is put right', () => {
  const good = outputs();
  for (const spoil of [
    () => rmSync(at(`${LIB}/dist/cjs/greet.js`)),
    () => appendFileSync(at(`${LIB}/dist/esm/index.d.ts`), 'export {};\n'),
    () => write(`${LIB}/dist/esm/gone.js`, ''),
    () => rmSync(at('.build/markdown-it-fwmd.esm.tsbuildinfo')),
  ]) {
    spoil();
    built({ 'markdown-it-fwmd': 'full' });
    assert.deepEqual(outputs(), good);
  }
  rmSync(at('packages/vscode/dist/webview.css'));
  built({ vscode: 'bundled' });
  assert.deepEqual(outputs(), good);
});

test('a source file that comes or goes takes its output with it', () => {
  write('packages/editor/src/more.ts', 'export const more = 1;\n');
  built({ editor: 'full' }); // nothing imports it, so the bundle stands
  assert.ok(existsSync(at('packages/editor/dist/more.js')));
  rmSync(at('packages/editor/src/more.ts'));
  built({ editor: 'full' });
  assert.ok(!existsSync(at('packages/editor/dist/more.js')));
});

test('a config, a manifest, the lockfile, an install and the Node version each rebuild', () => {
  write('packages/editor/tsconfig.json', { ...WORKSPACE['packages/editor/tsconfig.json'], exclude: [] });
  built({ editor: 'full' });
  write(`${LIB}/package.json`, { ...WORKSPACE[`${LIB}/package.json`], version: '2.0.0' });
  built(ALL);
  for (const file of ['package.json', 'package-lock.json', 'node_modules/.package-lock.json', 'scripts/build.mjs']) {
    appendFileSync(at(file), '\n');
    built({ 'markdown-it-fwmd': 'full' }, ['markdown-it-fwmd']); // the other targets ask the same question
  }
  const otherNode = ['--import', "data:text/javascript,Object.defineProperty(process,'version',{value:'v0.0.0'})"];
  built({ 'markdown-it-fwmd': 'full' }, ['markdown-it-fwmd'], otherNode);
  built({}, ['markdown-it-fwmd'], otherNode);
});

test('a dependency edited in place rebuilds what reads it', () => {
  assert.equal(build(['vscode-types']).status, 0);
  write('node_modules/small/index.js', 'exports.small = 2;\n');
  built({ vscode: 'bundled' }, ['vscode', 'vscode-types']);
  assert.match(read('packages/vscode/dist/check-worker.cjs'), /small = 2/);
  write('node_modules/small/index.d.ts', 'export declare const small: string;\n');
  assert.equal(build(['vscode-types']).status, 1);
  write('node_modules/small/package.json', { ...WORKSPACE['node_modules/small/package.json'], exports: './gone.js' });
  assert.equal(build(['vscode']).status, 1);
});

test('an output the bundle no longer has is removed, and the Electron test bundle beside it stays', () => {
  write('packages/vscode/dist/test/smoke.test.cjs', '');
  const main = 'packages/vscode/src/webview/main.ts';
  write(main, WORKSPACE[main].replace("import './main.css';\n", ''));
  built({ vscode: 'bundled' });
  assert.ok(!existsSync(at('packages/vscode/dist/webview.css')));
  assert.ok(existsSync(at('packages/vscode/dist/test/smoke.test.cjs')));
  rmSync(at('packages/vscode/dist/test'), { recursive: true });
});

test('--no-check makes the same extension, and a normal build afterwards makes the rest', () => {
  const good = fromNothing();
  for (const p of ['markdown-it-fwmd', 'editor', 'vscode']) rmSync(at(`packages/${p}/dist`), { recursive: true });
  rmSync(at('.build'), { recursive: true });
  built({ 'markdown-it-fwmd': 'transpiled', editor: 'transpiled', vscode: 'bundled' }, ['--no-check']);
  for (const [path, text] of Object.entries(outputs())) assert.equal(text, good[path], path);
  built({}, ['--no-check']);
  write('packages/editor/src/index.ts', WORKSPACE['packages/editor/src/index.ts'].replace('+', "+ '-' +"));
  built({ editor: 'transpiled', vscode: 'bundled' }, ['--no-check']);
  write('packages/editor/src/index.ts', WORKSPACE['packages/editor/src/index.ts']);
  built({ editor: 'transpiled', vscode: 'bundled' }, ['--no-check']);
  built({ 'markdown-it-fwmd': 'full', editor: 'full' });
  assert.deepEqual(outputs(), good);
  built({}, ['--no-check']); // a normal build has everything it needs
});

const passing = "import { test } from 'node:test';\ntest('one', () => {});\n";
function runTests(...args) {
  const { CI, NODE_TEST_CONTEXT, ...env } = process.env;
  const r = spawnSync(process.execPath, [at('scripts/test.mjs'), ...args], { encoding: 'utf8', env });
  return { status: r.status, ran: Number(/^. tests (\d+)$/m.exec(r.stdout)?.[1] ?? 0) };
}

test('the test runner fails when a file fails, even while loading, and skips only what passed unchanged', () => {
  const run = (...args) => runTests(...args, 'markdown-it-fwmd');
  write('fixtures/a/input.md', 'a\n');
  write(`${LIB}/test/a.test.mjs`, passing);
  write(`${LIB}/test/b.test.mjs`, passing);
  assert.deepEqual(run('--changed'), { status: 0, ran: 2 });
  assert.deepEqual(run('--changed'), { status: 0, ran: 0 });
  assert.deepEqual(run(), { status: 0, ran: 2 });
  for (const [bad, ran] of [["test('two', () => { throw new Error('no'); });\n", 2], ["throw new Error('while loading');\n", 2], ["Promise.reject(new Error('stray'));\n", 1]]) {
    write(`${LIB}/test/b.test.mjs`, passing + bad);
    assert.deepEqual(run('--changed'), { status: 1, ran }, bad);
    assert.equal(run('--changed').status, 1, bad);
  }
  write(`${LIB}/test/b.test.mjs`, passing);
  assert.equal(run('--changed').status, 0);
  assert.deepEqual(run('--changed'), { status: 0, ran: 0 });
  write('fixtures/a/input.md', 'b\n');
  assert.deepEqual(run('--changed'), { status: 0, ran: 2 });
  write(`${LIB}/src/greet.ts`, WORKSPACE[`${LIB}/src/greet.ts`].replace('hello', 'goodbye'));
  assert.deepEqual(run('--changed'), { status: 0, ran: 2 });
});

test('--changed runs a file again when a run ended early or an installed package was edited', () => {
  const run = () => runTests('--changed', 'markdown-it-fwmd');
  write('fixtures/a/input.md', 'a\n');
  write(`${LIB}/test/a.test.mjs`, passing.replace('{}', "{ throw new Error('no'); }"));
  write(`${LIB}/test/b.test.mjs`, passing.replace('{}', 'process.exit(0)'));
  assert.equal(run().status, 1);
  write(`${LIB}/test/a.test.mjs`, passing);
  assert.equal(run().status, 1, 'b never finished, so it has not passed');
  write(`${LIB}/test/b.test.mjs`, passing);
  assert.deepEqual(run(), { status: 0, ran: 2 });
  assert.deepEqual(run(), { status: 0, ran: 0 });
  write('node_modules/small/index.js', 'exports.small = 2;\n');
  assert.deepEqual(run(), { status: 0, ran: 2 });
});

test('a package without test files, or a name that is not a test file, fails', () => {
  write('fixtures/a/input.md', 'a\n');
  mkdirSync(at('packages/editor/test'), { recursive: true });
  assert.equal(runTests('editor').status, 1);
  write('packages/editor/test/helper.mjs', '');
  assert.equal(runTests(at('packages/editor/test/helper.mjs')).status, 1);
});
