# Building and testing

Builds do nothing when nothing changed, so there is no reason to skip one. The costs below are CPU seconds (user plus system) on the shared 20-core machine.

## While you work

| You want | Run | CPU s |
|---|---|---|
| One test file, with the packages it needs built | `npm test -- packages/editor/test/commands.test.mjs` | from 1.4 |
| One package's tests | `npm test -- editor` (or `markdown-it-fwmd`, `vscode`) | up to about 35 (editor), most of it random tests |
| Every test file your change can affect | `npm run test:changed` | 1.2 if nothing changed |
| One package built, with what it depends on | `npm run build -- editor` | about 6 after an edit, 0.4 if nothing changed |
| The type check | `npm run typecheck` | 0.4 if nothing changed, about 7 the first time |

Before review, once:

```sh
npm test && npm run typecheck
PANDOC=/path/to/pandoc .venv/bin/pytest conformance
```

`npm test` builds first, and the build type checks `markdown-it-fwmd` and the editor; do not run a build before it. The Chromium and Electron tests (`npm run test:smoke`) run in CI on every pull request; run them locally only when you change what they cover, and never on a real display (`xvfb-run`).

To reproduce a fault, write a failing test in the suite and run its file alone (`npm test -- <file>`); do not use a script outside the suite.

On a machine that runs stile, put every one of these behind it: `stile run --class normal --memory-max 4G --name fwmd-<what> -- <command>`. One run at a time.

Do not give an element, a view or a document to `assert.equal` or `deepEqual`: when it fails, printing a jsdom element has taken over 20 GB. Use `sameNode` from `packages/editor/test/_same-node.mjs`.

## New worktrees

`stile worktree new` runs `.stile/on-worktree-new`, which gives the worktree a `node_modules` that is a reflink copy of one install kept in the main clone's `.git/fwmd-modules`: it shares the data, so it costs little disk. The copy is for one lockfile, set of manifests and Node version. Without one (or without reflinks) the hook runs `npm ci` and saves the result; the last two used are kept. Run `node .stile/node-modules.mjs` to do the same by hand; deleting `.git/fwmd-modules` is safe.

## Random tests

A test that tries random documents or edits takes its number of seeds from `FWMD_FUZZ_SEEDS`, whatever the package, and defaults to at most 200:

```js
const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);
```

Run the big count once before review, on the file you changed: `FWMD_FUZZ_SEEDS=5000 stile run --class background --memory-max 4G --name fwmd-fuzz -- npm test -- <file>`. CI runs 1,000 seeds, not the big count. For the editor's structural-edit test 5,000 seeds took 79 CPU seconds, so 1,000 cost CI about a quarter of a minute and 5,000 would cost it more than a minute for each such test.

## How the build decides

`scripts/build.mjs` keeps a record per package in `.build/`: the content hash of everything the last build read (sources, configs, `package.json` files, the lockfile, what npm installed, each dependency file the compiler opened, the script itself, the Node version) and of everything it wrote.

- All the same: nothing runs.
- Only the content of source files or dependencies changed: `tsc` runs incrementally, or esbuild bundles again.
- Anything else, including an output that is missing, altered or left over, or a build that was interrupted: that package is built from nothing.

File times are never consulted, so switching branches is safe. A package is rebuilt when a file it reads changes, so a change to `markdown-it-fwmd` that leaves its `.d.ts` files alone does not recompile the editor. `scripts/scripts.test.mjs` (`npm run test:scripts`, in CI when `scripts/` or the lockfile changes) checks each of these rules. Deleting `.build/` is always safe.

`npm run build:extension` builds only what a loadable `packages/vscode` needs, with no type check, for another project that uses a pinned commit after `npm ci`. The extension is byte for byte the one `npm run build` makes.

## How the tests run

On your machine all files of a package share one process, so jsdom and the packages load once. In CI each file has a process of its own, which costs about twice the CPU but shows a file that only passes because of another. So keep `before`, `after`, `beforeEach` and `afterEach` inside a `describe` or a test (at the top level of a file they would apply to every file), and put back any global a test changes. To run as CI does: `CI=1 npm test`. CI also runs the reader's scale test at full size.

`npm run test:changed` leaves out a test file only if it passed before with the same content, the same package (sources, outputs, helpers), the same fixtures and an untouched `node_modules`, and only if that run went to its end. `npm test` always runs everything.

The conformance suite keeps Pandoc's answers in `.build/pandoc.json`, by the content of the program, filter, arguments and document. It runs `fwmd-html` for all fixtures in one Node process, and a few times on its own to check that the two agree.

In CI every run starts from a clean checkout, so nothing there comes from a record.

## Windows hand test

Types real key presses into the packaged extension in VS Code on GitHub's Windows runners, with Windows layouts and Keyman keyboards, uses the real clipboard, saves, and takes a picture of the whole desktop at every step. Nothing runs on your machine. CI does not call it: start it by hand with Actions > windows-hands > Run workflow, or

```sh
gh workflow run windows-hands.yml -f ref=main -f parts=typing,shortcuts,clipboard,save
```

`ref` is what is tested; the test scripts come from the branch the workflow is started on. The run's `windows-hands` artifact holds every picture and `index.html`, which shows each beside the check, the keys sent, the text expected and found, and the result; it opens offline from the unzipped download and is kept 90 days. The job summary has the same table. `FAIL` is a fault of the extension and fails the run; `SETUP` means a keyboard did not work in Notepad, or the harness or an install did not, and says nothing about the extension; `known` is a fault with an issue already.

The scripts are in `packages/vscode/test/windows-hands/`, the pinned versions and checksums in `pins.json` and `requirements.txt` there.
