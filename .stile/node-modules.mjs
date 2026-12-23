// Gives a new worktree its node_modules as a reflink copy (the data is shared, the files are its own) of one install kept
// in <main clone>/.git/fwmd-modules, keyed by the lockfile, the manifests and Node. Where there is no such copy, or it
// cannot be used, `npm ci`, whose result becomes the copy. .stile/on-worktree-new runs this; deleting the folder is safe.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';

const KEEP = 2;
const STALE_TMP_MS = 60 * 60 * 1000;

/** The workspaces npm links, from the lockfile: `[link in node_modules, folder it points to]`. */
function workspaceLinks(root) {
  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  return Object.entries(packages ?? {}).filter(([, p]) => p.link).map(([link, p]) => [link, p.resolved]);
}
const moduleDirs = (root) => ['node_modules', ...workspaceLinks(root).map(([, dir]) => join(dir, 'node_modules'))];

/** Names what an install depends on. */
export function moduleKey(root, runtime = `${process.version} ${process.platform} ${process.arch}`) {
  const manifests = workspaceLinks(root).map(([, dir]) => `${dir}/package.json`);
  const files = ['package-lock.json', 'package.json', ...manifests].map((f) => [f, readFileSync(join(root, f), 'utf8')]);
  return createHash('sha256').update(JSON.stringify([runtime, files])).digest('hex');
}

/** In the main clone's .git, which all its worktrees share. */
export function storeFor(root) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git does not say where the main clone is');
  return join(r.stdout.trim(), 'fwmd-modules');
}

// -a keeps the file times, by which npm knows that its node_modules/.package-lock.json is still true.
function reflink(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  const r = spawnSync('cp', ['-a', '--reflink=always', from, to], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`reflink copy failed: ${(r.stderr || String(r.error)).split('\n')[0]}`);
}

/** Saves what `npm ci` just installed in `root`, unless there is a copy for its key already. */
export function save(root, store = storeFor(root), copy = reflink) {
  const key = moduleKey(root);
  if (existsSync(join(store, key))) return;
  const tmp = join(store, `.tmp-${process.pid}`);
  try {
    mkdirSync(tmp, { recursive: true });
    for (const dir of moduleDirs(root)) if (existsSync(join(root, dir))) copy(join(root, dir), join(tmp, dir));
    renameSync(tmp, join(store, key)); // whole or not there at all
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  prune(store, key);
}

/** Gives `root` its node_modules from the saved copy, or throws saying why not, leaving none behind. */
export function use(root, store = storeFor(root), copy = reflink) {
  const key = moduleKey(root);
  const saved = join(store, key);
  if (!existsSync(saved)) throw new Error(`no saved copy ${key.slice(0, 12)}`);
  const dirs = moduleDirs(root).filter((dir) => existsSync(join(saved, dir)));
  try {
    for (const dir of dirs) {
      rmSync(join(root, dir), { recursive: true, force: true });
      copy(join(saved, dir), join(root, dir));
    }
    // npm's links are relative, so they lead into the worktree they are copied to. Make sure.
    for (const [link, dir] of workspaceLinks(root)) {
      if (realpathSync(join(root, link)) !== realpathSync(join(root, dir))) throw new Error(`${link} leads out of this worktree`);
    }
  } catch (e) {
    for (const dir of dirs) rmSync(join(root, dir), { recursive: true, force: true });
    throw e;
  }
  utimesSync(saved, new Date(), new Date()); // used last, so pruned last
}

/** Keeps `current` and the other copy used last. Renamed before removal, so half a copy is never taken for a whole one. */
function prune(store, current) {
  const age = (name) => Date.now() - statSync(join(store, name)).mtimeMs;
  try {
    const names = readdirSync(store);
    const old = names.filter((n) => /^[0-9a-f]{64}$/.test(n) && n !== current).sort((a, b) => age(a) - age(b));
    for (const name of old.slice(KEEP - 1)) {
      const doomed = `.tmp-old-${name}`;
      renameSync(join(store, name), join(store, doomed));
      rmSync(join(store, doomed), { recursive: true, force: true });
    }
    // What a killed run left.
    for (const name of names) {
      if (name.startsWith('.tmp-') && age(name) > STALE_TMP_MS) rmSync(join(store, name), { recursive: true, force: true });
    }
  } catch (e) {
    console.log(`old copies not removed: ${e.message}`); // never a reason to fail an install
  }
}

/** Exit status; the last line printed says what happened, which is what stile shows. */
function install(root) {
  let why;
  try {
    use(root);
    console.log('node_modules: reflink copy of the saved install');
    return 0;
  } catch (e) {
    why = e.message;
  }
  // Everything, whatever NODE_ENV or npm's `omit` say: this install is saved for every other worktree.
  const args = ['ci', '--include=dev', '--include=optional', '--prefer-offline', '--no-audit', '--no-fund'];
  const r = spawnSync('npm', args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.log(`npm ci FAILED (${why}); fix it and run 'npm ci' here`);
    return 1;
  }
  let saved = 'saved';
  try {
    save(root);
  } catch (e) {
    saved = `not saved: ${e.message}`;
  }
  console.log(`node_modules: npm ci (${why}); ${saved}`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  process.exitCode = install(process.cwd());
}
