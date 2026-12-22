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
import { dirname, join, relative, resolve } from 'node:path';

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
    ],
  },
  'vscode-tests': {
    dir: 'packages/vscode',
    deps: ['vscode'],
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

const libFiles = new Map(); // parsed lib.*.d.ts, shared by the programs of one run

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
    host.getSourceFile = (file, ...args) => {
      if (!/\/typescript\/lib\/lib\.[^/]*d\.ts$/.test(file)) return getSourceFile(file, ...args);
      if (!libFiles.has(file)) libFiles.set(file, getSourceFile(file, ...args));
      return libFiles.get(file);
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

/** Writes a package's ES modules and nothing else; there is no stamp, so a normal build starts this package afresh. */
async function transpile(target, dir) {
  const { default: ts } = await import('typescript');
  const { options } = ts.getParsedCommandLineOfConfigFile(join(dir, target.tsc[0]), {}, { ...ts.sys });
  const src = join(dir, 'src');
  for (const file of filesIn(src)) {
    if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: { ...options, module: ts.ModuleKind.ES2022, declaration: false },
    });
    const out = join(options.outDir, relative(src, file)).replace(/\.ts$/, '.js');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, outputText);
  }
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
  const dist = join(dir, 'dist');
  const ownsDist = target.tsc && !target.noEmit; // nothing else writes there, so a stray file is a stale one
  const stampFile = join(cache, `${name}.json`);

  let stamp;
  try {
    stamp = JSON.parse(readFileSync(stampFile, 'utf8'));
  } catch {
    // never built, or the build was interrupted
  }
  const config = configOf(target);
  const sources = hashes((target.sources ?? ['src']).flatMap((s) => filesIn(join(dir, s))));
  const reusable =
    stamp &&
    same(stamp.config, config) &&
    same(Object.keys(stamp.sources), Object.keys(sources)) &&
    unchanged(stamp.outputs) &&
    (!ownsDist || filesIn(dist).every((f) => rel(f) in stamp.outputs));
  if (reusable && stamp.ok && same(stamp.sources, sources) && unchanged(stamp.read)) return true;

  const started = performance.now();
  rmSync(stampFile, { force: true }); // an interrupted build leaves no stamp, so the next one starts from nothing
  mkdirSync(cache, { recursive: true });
  if ((!reusable || noCheck) && target.tsc) {
    for (const f of readdirSync(cache)) if (f.startsWith(`${name}.`)) rmSync(join(cache, f));
    if (ownsDist) rmSync(dist, { recursive: true, force: true });
  }
  if (noCheck && ownsDist) {
    await transpile(target, dir);
    for (const [file, text] of Object.entries(target.files ?? {})) {
      if (existsSync(dirname(join(dir, file)))) writeFileSync(join(dir, file), text);
    }
    console.log(`${name}: transpiled, ${Math.round(performance.now() - started)} ms`);
    return true;
  }
  const { ok, read, written } = await (target.tsc ? runTsc(target, dir, name) : runEsbuild(target, dir));
  for (const [file, text] of Object.entries(target.files ?? {})) {
    writeFileSync(join(dir, file), text);
    written[rel(join(dir, file))] = sha(text);
  }
  const outputs = { ...(reusable ? stamp.outputs : {}), ...written };
  const others = [...read].filter((f) => !(rel(f) in sources)).sort();
  writeFileSync(`${stampFile}.tmp`, JSON.stringify({ ok, config, sources, read: hashes(others), outputs }));
  renameSync(`${stampFile}.tmp`, stampFile);
  const how = target.tsc ? (reusable ? 'incremental' : 'full') : 'bundled';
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
