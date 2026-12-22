// Runs dist/cjs/cli.js once per command line in one process: starting Node costs far more than rendering a fixture.
// argv: the CLI's path. stdin: JSON list of argument lists. stdout: JSON list of {code, stdout, stderr}.
// The package's modules are loaded afresh for each, with its own argv, output and exit status, as a process of its own has.
const { readFileSync } = require('node:fs');
const { dirname } = require('node:path');

const cli = require.resolve(process.argv[2]);
const dist = dirname(cli);
const real = { exit: process.exit, out: process.stdout.write, err: process.stderr.write, argv: process.argv };
const EXIT = Symbol('exit');

const results = JSON.parse(readFileSync(0, 'utf8')).map((args) => {
  const r = { code: 0, stdout: '', stderr: '' };
  process.argv = [real.argv[0], cli, ...args];
  process.exit = (code = 0) => {
    r.code = code;
    throw EXIT;
  };
  process.stdout.write = (s) => ((r.stdout += s), true);
  process.stderr.write = (s) => ((r.stderr += s), true);
  try {
    for (const file in require.cache) if (file.startsWith(dist)) delete require.cache[file];
    require(cli);
  } catch (e) {
    if (e !== EXIT) {
      r.code = 1;
      r.stderr += e?.stack ?? String(e);
    }
  } finally {
    process.argv = real.argv;
    process.exit = real.exit;
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
  return r;
});
process.stdout.write(JSON.stringify(results));
