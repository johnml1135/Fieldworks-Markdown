// .stile/on-worktree-new gives a worktree its node_modules: a reflink copy where it can, `npm ci` where it cannot, and
// workspace links that lead into that worktree. Part of npm run test:scripts.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { moduleKey, save, use } from '../.stile/node-modules.mjs';

const repo = resolve(import.meta.dirname, '..');
const made = [];
const temp = (parent = tmpdir()) => {
  const dir = realpathSync(mkdtempSync(join(parent, 'fwmd-modules-')));
  made.push(dir);
  return dir;
};
const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
// Stands in for the reflink copy where the test is about something else, so it runs on any file system.
const plain = (from, to) => {
  mkdirSync(dirname(to), { recursive: true });
  execFileSync('cp', ['-a', from, to]);
};

/** A made-up checkout: one workspace and, once "installed", its link, a package and a nested node_modules. */
function checkout(root, lockExtra = '') {
  const lock = { packages: { 'node_modules/@f/a': { link: true, resolved: 'packages/a' } } };
  write(join(root, 'package.json'), '{}');
  write(join(root, 'package-lock.json'), JSON.stringify(lock) + lockExtra);
  write(join(root, 'packages/a/package.json'), '{"name":"@f/a"}');
  return root;
}
function installed(root, target = '../../packages/a') {
  write(join(root, 'node_modules/dep/index.js'), 'dep');
  write(join(root, 'packages/a/node_modules/own/index.js'), 'own');
  mkdirSync(join(root, 'node_modules/@f'), { recursive: true });
  symlinkSync(target, join(root, 'node_modules/@f/a'));
  return root;
}

// describe, so that `after` is not the whole run's.
describe('shared node_modules', { skip: process.platform === 'win32' }, () => {
  after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  test('the key follows the lockfile, the manifests and Node', () => {
    const root = checkout(temp());
    const key = moduleKey(root, 'v24.1.0');
    assert.equal(moduleKey(checkout(temp()), 'v24.1.0'), key);
    assert.notEqual(moduleKey(root, 'v24.1.1'), key);
    for (const file of ['package.json', 'packages/a/package.json', 'package-lock.json']) {
      const before = moduleKey(root, 'v24.1.0');
      writeFileSync(join(root, file), `${readFileSync(join(root, file), 'utf8')} `);
      assert.notEqual(moduleKey(root, 'v24.1.0'), before, file);
    }
  });

  test("a saved install is copied into another checkout, with that checkout's own workspace links", () => {
    const first = installed(checkout(temp()));
    const store = temp();
    const second = checkout(temp());
    assert.throws(() => use(second, store, plain), /no saved copy/);
    save(first, store, plain);
    use(second, store, plain);
    assert.equal(readFileSync(join(second, 'node_modules/dep/index.js'), 'utf8'), 'dep');
    assert.equal(readFileSync(join(second, 'packages/a/node_modules/own/index.js'), 'utf8'), 'own');
    assert.equal(realpathSync(join(second, 'node_modules/@f/a')), join(second, 'packages/a'));
  });

  test('a link that leads out of the worktree, or a failed copy, leaves no node_modules', () => {
    const first = checkout(temp());
    installed(first, join(first, 'packages/a'));
    const store = temp();
    save(first, store, plain);
    const second = checkout(temp());
    assert.throws(() => use(second, store, plain), /leads out of this worktree/);
    assert.equal(existsSync(join(second, 'node_modules')), false);
    const fails = (_from, to) => {
      mkdirSync(to, { recursive: true });
      throw new Error('reflink copy failed');
    };
    assert.throws(() => use(second, store, fails), /reflink copy failed/);
    assert.equal(existsSync(join(second, 'node_modules')), false);
  });

  test('keeps the two copies used last, and never offers an interrupted one', () => {
    const store = temp();
    const roots = ['', ' ', '  '].map((extra) => installed(checkout(temp(), extra)));
    const [a, b, c] = roots.map((root) => moduleKey(root));
    assert.throws(() => save(roots[0], store, () => { throw new Error('interrupted'); }), /interrupted/);
    assert.deepEqual(readdirSync(store), []);
    save(roots[0], store, plain);
    save(roots[1], store, plain);
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(store, a), old, old);
    save(roots[2], store, plain);
    assert.deepEqual(readdirSync(store).sort(), [b, c].sort());
  });

  // Reflinks need btrfs or XFS: the temporary folder, or else this checkout's, and CI has neither.
  const reflinks = (parent) => {
    const dir = temp(parent);
    writeFileSync(join(dir, 'a'), 'a');
    return spawnSync('cp', ['--reflink=always', join(dir, 'a'), join(dir, 'b')]).status === 0;
  };

  test('the hook installs once, then copies for the next worktree where it can', () => {
    const parent = [tmpdir(), join(repo, 'node_modules')].find((p) => existsSync(p) && reflinks(p));
    const home = temp(parent);
    const clone = checkout(join(home, 'clone'));
    for (const file of ['.stile/node-modules.mjs', '.stile/on-worktree-new']) {
      write(join(clone, file), readFileSync(join(repo, file), 'utf8'));
    }
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: clone });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'c');
    // An npm that installs the made-up tree, or fails.
    const npm = join(home, 'bin/npm');
    write(npm, `#!/bin/sh
[ -z "$BROKEN" ] || exit 1
mkdir -p node_modules/dep node_modules/@f && echo dep > node_modules/dep/index.js && ln -s ../../packages/a node_modules/@f/a
`);
    chmodSync(npm, 0o755);
    const hook = (name, env = {}) => {
      const worktree = join(home, name);
      git('worktree', 'add', '-q', '--detach', worktree);
      const r = spawnSync('sh', ['.stile/on-worktree-new'], {
        cwd: worktree, encoding: 'utf8', env: { ...process.env, PATH: `${dirname(npm)}:${process.env.PATH}`, ...env },
      });
      return { worktree, status: r.status, said: r.stdout.trim().split('\n').at(-1) };
    };

    const broken = hook('broken', { BROKEN: '1' });
    assert.equal(broken.status, 1);
    assert.match(broken.said, /npm ci FAILED/);
    assert.equal(existsSync(join(clone, '.git/fwmd-modules')), false);
    const one = hook('one');
    assert.equal(one.status, 0);
    assert.match(one.said, parent ? /npm ci \(no saved copy \w+\); saved$/ : /not saved: reflink copy failed/);
    const two = hook('two');
    assert.equal(two.status, 0);
    assert.match(two.said, parent ? /reflink copy of the saved install/ : /npm ci \(/);
    assert.equal(realpathSync(join(two.worktree, 'node_modules/@f/a')), join(two.worktree, 'packages/a'));
  });
});
