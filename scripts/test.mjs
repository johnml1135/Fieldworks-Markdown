// Builds what the tests need, then runs them with node --test.
//   node scripts/test.mjs [--changed] [package | test file ...]     default: every package
// When a test file is named, only named files run: npm test -- packages/editor/test/commands.test.mjs
// Packages: markdown-it-fwmd, editor, vscode. The Chromium and Electron tests run only when named (npm run test:smoke).
// --changed leaves out a test file that passed before with the same content, the same package and the same dependencies.
// Each package's files share one process, which loads jsdom and the editor once instead of once per file: a third of the
// CPU. In CI (CI is set) every file has its own process, so a test that only passes beside another one is found there.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const root = resolve(import.meta.dirname, '..');
const PACKAGES = { 'markdown-it-fwmd': [], editor: ['markdown-it-fwmd'], vscode: ['editor', 'markdown-it-fwmd'] };
const isTest = (file) => /\.test\.m?js$/.test(file);
const packageOf = (file) => /^packages[/\\]([^/\\]+)[/\\]test[/\\][^/\\]+$/.exec(relative(root, file))?.[1];
const onlyWhenNamed = ['geometry.test.mjs'];

const args = process.argv.slice(2);
const worker = args[0] === '--worker'; // this process runs one package's files; the parent has built
if (worker) args.shift();
const changed = args.includes('--changed');
const names = args.filter((a) => a !== '--changed');
const packages = new Set();
const files = [];
const named = names.filter((n) => !(n in PACKAGES));
for (const name of named) {
  const file = [resolve(name), resolve(process.env.INIT_CWD ?? '.', name)].find((f) => existsSync(f));
  const pkg = file && packageOf(file);
  if (!(pkg in PACKAGES && isTest(file))) throw new Error(`not a package or a test file: ${name}`);
  files.push(file);
  packages.add(pkg);
}
for (const name of named.length ? [] : names.length ? names : Object.keys(PACKAGES)) {
  const dir = join(root, 'packages', name, 'test');
  const found = readdirSync(dir).filter((f) => isTest(f) && !onlyWhenNamed.includes(f));
  if (found.length === 0) throw new Error(`no test files in ${dir}`);
  files.push(...found.map((f) => join(dir, f)));
  packages.add(name);
}

if (!worker) {
  const node = (script, ...rest) =>
    spawnSync(process.execPath, [join(root, 'scripts', script), ...rest], { stdio: 'inherit' }).status ?? 1;
  const built = node('build.mjs', ...packages);
  if (built !== 0) process.exit(built);
  process.env.FWMD_INSTALLED = installed();
  let status = 0;
  for (const name of packages) {
    const what = named.length ? files.filter((f) => packageOf(f) === name) : [name];
    status ||= node('test.mjs', '--worker', ...(changed ? ['--changed'] : []), ...what);
  }
  process.exit(status);
}

/** What npm installed and any edit to it since: size and times of 12,000 files, whose content would cost far more. */
function installed() {
  const hash = createHash('sha256');
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) {
        const { size, mtimeMs, ctimeMs } = statSync(path);
        hash.update(`${path} ${size} ${mtimeMs} ${ctimeMs}\n`);
      }
    }
  };
  walk(join(root, 'node_modules'));
  return hash.digest('hex');
}

/** Everything a package's tests can read apart from the test file itself, as one hash. */
function inputsOf(name) {
  const hash = createHash('sha256').update(process.version);
  for (const [key, value] of Object.entries(process.env).sort()) if (/^(FWMD_|CI$)/.test(key)) hash.update(`${key}=${value}\n`);
  const add = (path) => {
    if (!existsSync(path)) return;
    hash.update(relative(root, path) + '\n').update(createHash('sha256').update(readFileSync(path)).digest());
  };
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (!['node_modules', '.vscode-test'].includes(e.name)) walk(path);
      } else if (!(isTest(path) && basename(dir) === 'test') && !/^(CHANGELOG|README)\.md$/.test(e.name)) add(path);
    }
  };
  for (const pkg of [name, ...PACKAGES[name]]) walk(join(root, 'packages', pkg));
  for (const id of readdirSync(join(root, 'fixtures'), { recursive: true }).sort()) {
    const path = join(root, 'fixtures', id);
    if (/\.\w+$/.test(id)) add(path);
  }
  if (existsSync(join(root, 'writers'))) {
    for (const id of readdirSync(join(root, 'writers'), { recursive: true }).sort()) {
      const path = join(root, 'writers', id);
      if (/\.\w+$/.test(id) && statSync(path).isFile()) add(path);
    }
  }
  for (const f of ['package.json', 'package-lock.json', 'scripts/test.mjs', 'scripts/test-files.mjs', 'scripts/build-conformance-bundle.mjs', 'conformance/bundle.json', 'spec/fwmd.md']) add(join(root, f));
  return hash.digest('hex');
}

const passedFile = join(root, '.build/tests.json');
let passed = {};
try {
  passed = JSON.parse(readFileSync(passedFile, 'utf8'));
} catch {
  // nothing has passed yet
}
const [name] = packages;
const inputs = inputsOf(name);
const keyOf = (file) => createHash('sha256').update(inputs).update(readFileSync(file)).digest('hex');
const keys = new Map(files.map((f) => [f, keyOf(f)]));
const todo = changed ? files.filter((f) => passed[relative(root, f)] !== keys.get(f)) : files;
if (changed) console.log(`${name}: ${files.length - todo.length} of ${files.length} test files unchanged since they passed`);
if (todo.length === 0) process.exit(0);

const failed = new Set();
let failures = 0;
let finished = false; // false if a test ended the process: then nothing says which files ran
let success = false;
// An error that belongs to no test, such as a rejected promise nobody awaits: Node 24.24 passes a shared run that has one.
let strays = 0;
if (!process.env.CI) {
  for (const event of ['unhandledRejection', 'uncaughtException']) {
    process.on(event, (error) => {
      strays++;
      console.error(`${name}: ${event} during the tests\n`, error);
    });
  }
}
process.on('exit', () => {
  if (failures > 0 || strays > 0 || !success) process.exitCode = 1;
  // A failure that names no known file could be in any of them, so then nothing is recorded as passed.
  const known = finished && strays === 0 && (failures === 0 ? success : [...failed].every((f) => keys.has(f)));
  for (const f of todo) {
    if (known && !failed.has(f)) passed[relative(root, f)] = keys.get(f);
    else delete passed[relative(root, f)];
  }
  writeFileSync(passedFile, JSON.stringify(passed));
});
globalThis.fwmdTestFiles = todo;
run(process.env.CI ? { files: todo, concurrency: true } : { files: [join(root, 'scripts/test-files.mjs')], isolation: 'none' })
  .on('test:fail', (e) => {
    if (e.todo) return;
    failures++;
    failed.add(e.file);
  })
  .on('test:summary', (e) => {
    if (e.file) return;
    finished = true;
    success = e.success;
  })
  .compose(new spec())
  .pipe(process.stdout);
