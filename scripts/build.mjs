// Builds the packages, and does nothing for a package whose inputs and outputs are as its last build left them.
//   node scripts/build.mjs [target ...]     default: markdown-it-fwmd editor, in dependency order
// Targets: markdown-it-fwmd, editor (both are type checked by their build). A target brings the targets it depends on
// up to date first.
//
// .build/<target>.json records what the last build read (sources, configs, dependencies, compiler, Node version) and
// wrote, by content hash, so switching branches and touching files is safe. A source edit reruns tsc incrementally from
// .build/*.tsbuildinfo. Any other difference, or an output that is missing, extra or altered, builds from nothing.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cache = join(root, '.build');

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

async function bringUpToDate(name) {
  const target = TARGETS[name];
  const dir = join(root, target.dir);
  const out = join(dir, 'dist');
  /** The files in this target's own output folder; one that the build did not write is a stale one. */
  const inOut = () => filesIn(out);
  const config = configOf(target);
  const sources = hashes(filesIn(join(dir, 'src')));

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
  const record = recordIn(recordFile);
  if (upToDate(record)) return true;

  const started = performance.now();
  // An interrupted build leaves no record, so the next one starts from nothing.
  rmSync(recordFile, { force: true });
  mkdirSync(cache, { recursive: true });
  const incremental = Boolean(record);
  if (!incremental) {
    for (const f of readdirSync(cache)) if (f.startsWith(`${name}.`)) rmSync(join(cache, f));
    rmSync(out, { recursive: true, force: true });
  }
  const { ok, read, written } = await runTsc(target, dir, name);
  for (const [file, text] of Object.entries(target.files ?? {})) {
    writeFileSync(join(dir, file), text);
    written[rel(join(dir, file))] = sha(text);
  }
  // tsc writes only what changed.
  const outputs = { ...(incremental ? record.outputs : {}), ...written };
  for (const f of inOut()) if (!(rel(f) in outputs)) rmSync(f);
  const others = [...read].filter((f) => !(rel(f) in sources)).sort();
  writeFileSync(`${recordFile}.tmp`, JSON.stringify({ ok, config, manifests: hashes(manifestsOf(others)), sources, read: hashes(others), outputs }));
  renameSync(`${recordFile}.tmp`, recordFile);
  const how = incremental ? 'incremental' : 'full';
  console.log(`${name}: ${ok ? how : 'failed'}, ${Math.round(performance.now() - started)} ms`);
  return ok;
}

const wanted = process.argv.slice(2);
const queue = [];
const add = (name) => {
  if (!TARGETS[name]) throw new Error(`unknown target ${name}; one of ${Object.keys(TARGETS).join(', ')}`);
  for (const dep of TARGETS[name].deps ?? []) add(dep);
  if (!queue.includes(name)) queue.push(name);
};
for (const name of wanted.length ? wanted : Object.keys(TARGETS)) add(name);
for (const name of queue) {
  if (!(await bringUpToDate(name))) process.exit(1);
}
