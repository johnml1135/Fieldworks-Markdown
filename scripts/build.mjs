// Builds the packages, and does nothing for a package whose inputs and outputs are as its last build left them.
//   node scripts/build.mjs [target ...]     default: markdown-it-fwmd editor vscode, in dependency order
// Targets: markdown-it-fwmd, editor, vscode, vscode-tests (the Electron test bundle), vscode-types (type check only;
// the other two packages are type checked by their build). A target brings the targets it depends on up to date first.
// --no-check: only for a checkout that needs the extension and nothing else. The packages it bundles are transpiled
// without type checking or .d.ts files, to the same JavaScript, so the bundle is the one a full build makes.
//
// .build/<target>.json records what the last build read (sources, configs, dependencies, compiler, Node version) and
// wrote, by content hash, so switching branches and touching files is safe. A source edit reruns tsc incrementally from
// .build/*.tsbuildinfo. Any other difference, or an output that is missing, extra or altered, builds from nothing.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cache = join(root, '.build');

const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: true };
const TARGETS = {
  'markdown-it-fwmd': {
    dir: 'packages/markdown-it-fwmd',
    tsc: ['tsconfig.esm.json', 'tsconfig.cjs.json'],
    files: {
      'dist/esm/package.json': JSON.stringify({ type: 'module' }) + '\n',
      'dist/cjs/package.json': JSON.stringify({ type: 'commonjs' }) + '\n',
    },
  },
  editor: { dir: 'packages/editor', deps: ['markdown-it-fwmd'], tsc: ['tsconfig.json'] },
  vscode: {
    dir: 'packages/vscode',
    deps: ['markdown-it-fwmd', 'editor'],
    leaves: 'dist/test', // vscode-tests writes there
    esbuild: [
      { ...node, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.cjs', external: ['vscode'] },
      { ...node, entryPoints: ['src/check-worker.ts'], outfile: 'dist/check-worker.cjs' },
      {
        entryPoints: ['src/webview/main.ts'],
        outfile: 'dist/webview.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'es2022',
        sourcemap: true,
      },
      {
        entryPoints: ['src/webview/preview.ts'],
        outfile: 'dist/fwmd-preview.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'es2022',
        sourcemap: true,
      },
    ],
  },
  'vscode-tests': {
    dir: 'packages/vscode',
    deps: ['vscode'],
    out: 'dist/test',
    sources: ['src', 'test/electron'],
    esbuild: [
      {
        ...node,
        entryPoints: ['test/electron/smoke.test.ts'],
        outfile: 'dist/test/smoke.test.cjs',
        external: ['vscode', 'mocha'],
      },
    ],
  },
  'vscode-types': {
    dir: 'packages/vscode',
    deps: ['markdown-it-fwmd', 'editor'],
    tsc: ['tsconfig.json', 'tsconfig.webview.json'],
    noEmit: true,
  },
};

const sha = (data) => createHash('sha256').update(data).digest('hex');
/** The hash of a file's content, or null when there is no such file. */
const hashFile = (path) => (existsSync(path) ? sha(readFileSync(path)) : null);
const rel = (path) => relative(root, path).replaceAll('\\', '/');
const filesIn = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => !e.isDirectory())
        .map((e) => join(e.parentPath, e.name))
        .sort()
    : [];
const hashes = (paths) => Object.fromEntries(paths.map((p) => [rel(p), hashFile(p)]));
/** Every package.json that can have led to an installed file, there or not: what `exports` and `type` say. */
const manifestsOf = (paths) => {
  const found = new Set();
  for (const path of paths) {
    const pkg = /^.*[/\\]node_modules[/\\](@[^/\\]+[/\\])?[^/\\]+(?=[/\\])/.exec(path)?.[0];
    for (let d = dirname(path); pkg && d.startsWith(pkg); d = dirname(d)) found.add(join(d, 'package.json'));
  }
  return [...found].sort();
};
const unchanged = (recorded) => Object.entries(recorded).every(([p, h]) => hashFile(join(root, p)) === h);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Whatever changes the meaning of a build without being a source file. */
function configOf(target) {
  const dirs = [target.dir, ...(target.deps ?? []).map((d) => TARGETS[d].dir)];
  return {
    node: process.version,
    ...hashes([
      import.meta.filename,
      join(root, 'package.json'),
      join(root, 'package-lock.json'),
      join(root, 'node_modules/.package-lock.json'), // what npm installed last
      ...new Set(dirs.map((d) => join(root, d, 'package.json'))),
      ...readdirSync(join(root, target.dir))
        .filter((f) => /^tsconfig.*\.json$/.test(f))
        .map((f) => join(root, target.dir, f)),
    ]),
  };
}

const installed = new Map(); // parsed .d.ts files of installed packages, shared by the programs of one run

async function runTsc(target, dir, name) {
  const { default: ts } = await import('typescript');
  const read = new Set();
  const written = {};
  let ok = true;
  for (const config of target.tsc) {
    const tsBuildInfoFile = join(cache, `${name}.${config.replace(/^tsconfig\.|json$/g, '')}tsbuildinfo`);
    const parsed = ts.getParsedCommandLineOfConfigFile(
      join(dir, config),
      { incremental: true, tsBuildInfoFile },
      { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); } },
    );
    const host = ts.createIncrementalCompilerHost(parsed.options);
    const getSourceFile = host.getSourceFile;
    host.getSourceFile = (file, options, ...rest) => {
      if (!/\/node_modules\/.*\.d\.[cm]?ts$/.test(file)) return getSourceFile(file, options, ...rest);
      const key = `${file} ${options.languageVersion} ${options.impliedNodeFormat}`; // what parsing depends on
      if (!installed.has(key)) installed.set(key, getSourceFile(file, options, ...rest));
      return installed.get(key);
    };
    const writeFile = host.writeFile;
    host.writeFile = (file, text, ...args) => {
      written[rel(resolve(file))] = sha(text);
      writeFile(file, text, ...args);
    };
    const program = ts.createIncrementalProgram({
      rootNames: parsed.fileNames,
      options: parsed.options,
      configFileParsingDiagnostics: ts.getConfigFileParsingDiagnostics(parsed),
      host,
    });
    const diagnostics = [
      ...program.getConfigFileParsingDiagnostics(),
      ...program.getOptionsDiagnostics(),
      ...program.getSyntacticDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...program.getSemanticDiagnostics(),
      ...program.emit().diagnostics,
    ];
    if (diagnostics.length) {
      const format = process.stdout.isTTY ? ts.formatDiagnosticsWithColorAndContext : ts.formatDiagnostics;
      process.stdout.write(format(ts.sortAndDeduplicateDiagnostics(diagnostics), host));
      if (diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error)) ok = false;
    }
    for (const f of program.getSourceFiles()) read.add(resolve(f.fileName));
  }
  return { ok, read, written };
}

/** Writes a package's ES modules and nothing else. */
async function transpile(target, dir) {
  const { default: ts } = await import('typescript');
  const { options } = ts.getParsedCommandLineOfConfigFile(join(dir, target.tsc[0]), {}, { ...ts.sys });
  const src = join(dir, 'src');
  const written = {};
  for (const file of filesIn(src)) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: { ...options, module: ts.ModuleKind.ES2022, declaration: false },
    });
    const out = join(options.outDir, relative(src, file)).replace(/\.ts$/, '.js');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, outputText);
    written[rel(out)] = sha(outputText);
  }
  return { ok: true, read: new Set(), written };
}

async function runEsbuild(target, dir) {
  const { build } = await import('esbuild');
  const read = new Set();
  const written = {};
  const results = await Promise.all(
    target.esbuild.map((o) => build({ ...o, absWorkingDir: dir, metafile: true, write: false })),
  );
  for (const { metafile, outputFiles } of results) {
    for (const input of Object.keys(metafile.inputs)) read.add(resolve(dir, input));
    for (const { path, contents } of outputFiles) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
      written[rel(path)] = sha(contents);
    }
  }
  return { ok: true, read, written };
}

async function bringUpToDate(name) {
  const target = TARGETS[name];
  const dir = join(root, target.dir);
  const emits = target.tsc && !target.noEmit;
  const out = join(dir, target.out ?? 'dist');
  const leaves = target.leaves && join(dir, target.leaves) + sep;
  /** The files in this target's own output folder; one that the build did not write is a stale one. */
  const inOut = () => (target.noEmit ? [] : filesIn(out).filter((f) => !leaves || !f.startsWith(leaves)));
  const config = configOf(target);
  const sources = hashes((target.sources ?? ['src']).flatMap((s) => filesIn(join(dir, s))));

  /** The record of the last build in a file, if it says the outputs as they stand can be kept or built upon. */
  const recordIn = (file) => {
    let record;
    try {
      record = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return undefined; // never built, or the build was interrupted
    }
    const usable =
      same(record.config, config) &&
      same(Object.keys(record.sources), Object.keys(sources)) &&
      unchanged(record.outputs) &&
      unchanged(record.manifests) &&
      inOut().every((f) => rel(f) in record.outputs);
    return usable ? record : undefined;
  };
  const upToDate = (record) => record?.ok && same(record.sources, sources) && unchanged(record.read);

  const recordFile = join(cache, `${name}.json`);
  const jsRecordFile = join(cache, `${name}.js.json`); // of a --no-check build, which a normal build never relies on
  const record = recordIn(recordFile);
  if (upToDate(record)) return true;
  const jsOnly = noCheck && emits;
  if (jsOnly && upToDate(recordIn(jsRecordFile))) return true;

  const started = performance.now();
  // An interrupted build leaves no record, so the next one starts from nothing.
  for (const f of [recordFile, jsRecordFile]) rmSync(f, { force: true });
  mkdirSync(cache, { recursive: true });
  const incremental = record && !jsOnly;
  if (!incremental && target.tsc) {
    for (const f of readdirSync(cache)) if (f.startsWith(`${name}.`)) rmSync(join(cache, f));
    if (emits) rmSync(out, { recursive: true, force: true });
  }
  const { ok, read, written } = await (jsOnly ? transpile : target.tsc ? runTsc : runEsbuild)(target, dir, name);
  for (const [file, text] of Object.entries(target.files ?? {})) {
    if (!existsSync(dirname(join(dir, file)))) continue; // --no-check makes no CommonJS build
    writeFileSync(join(dir, file), text);
    written[rel(join(dir, file))] = sha(text);
  }
  // tsc writes only what changed; esbuild writes everything.
  const outputs = { ...(incremental && target.tsc ? record.outputs : {}), ...written };
  for (const f of inOut()) if (!(rel(f) in outputs)) rmSync(f);
  const others = [...read].filter((f) => !(rel(f) in sources)).sort();
  const file = jsOnly ? jsRecordFile : recordFile;
  writeFileSync(`${file}.tmp`, JSON.stringify({ ok, config, manifests: hashes(manifestsOf(others)), sources, read: hashes(others), outputs }));
  renameSync(`${file}.tmp`, file);
  const how = jsOnly ? 'transpiled' : !target.tsc ? 'bundled' : incremental ? 'incremental' : 'full';
  console.log(`${name}: ${ok ? how : 'failed'}, ${Math.round(performance.now() - started)} ms`);
  return ok;
}

const noCheck = process.argv.includes('--no-check');
const wanted = process.argv.slice(2).filter((a) => a !== '--no-check');
const queue = [];
const add = (name) => {
  if (!TARGETS[name]) throw new Error(`unknown target ${name}; one of ${Object.keys(TARGETS).join(', ')}`);
  for (const dep of TARGETS[name].deps ?? []) add(dep);
  if (!queue.includes(name)) queue.push(name);
};
for (const name of wanted.length ? wanted : ['vscode']) add(name);
for (const name of queue) {
  if (!(await bringUpToDate(name))) process.exit(1);
}
