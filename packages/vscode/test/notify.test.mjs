import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';

import { describeRewrite } from '@fwmd/editor';
import { buildSync } from 'esbuild';

import { pkgDir } from './_load.mjs';

/** The pattern VS Code finds links in a notification with. */
const LINK = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^\)\s]+)(?: (["'])(.+?)(\3))?\)/gi;

/** `notify` with a `vscode` that only records what it is asked to show. */
function load() {
  const shown = [];
  const vscode = {
    window: {
      showErrorMessage: (m) => shown.push(['error', m]),
      showWarningMessage: (m) => shown.push(['warning', m]),
    },
  };
  const { outputFiles } = buildSync({
    entryPoints: [resolve(pkgDir, 'src/notify.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    write: false,
  });
  const require = createRequire(import.meta.url);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, (id) =>
    id === 'vscode' ? vscode : require(id),
  );
  return { ...mod.exports, shown };
}

const rewrite = { type: 'paragraph', line: 1, removed: [], inexact: false };

const messages = {
  command: 'see [run](command:workbench.action.terminal.new)',
  http: '*a* [hxttp://b](http://b)',
  https: '[b](https://b.example/c)',
  file: '[c](file:///etc/passwd)',
  'with a title': `[d](command:x "a title") and [e](http://e 'another')`,
  'in upper case': '[F](COMMAND:x) [G](HTTP://g) [H](FILE:h)',
  'two quotes of a rewrite that make one link': describeRewrite({ ...rewrite, before: 'a [label', after: 'b](command:x)' }),
  'removed words that make one link': describeRewrite({ ...rewrite, before: '', after: '', removed: ['[a', 'b](command:x)'] }),
  'a long quote cut short': describeRewrite({ ...rewrite, before: `[${'a'.repeat(95)}](command:x) tail`, after: 'x' }),
};

for (const [name, message] of Object.entries(messages)) {
  test(`a notification makes no link of ${name}`, () => {
    const { notify, shown } = load();
    assert.match(message, new RegExp(LINK.source, 'i'), 'the message would be a link as it stands');
    for (const kind of ['error', 'warning']) notify(kind, message);
    assert.deepEqual(shown.map(([kind]) => kind), ['error', 'warning']);
    for (const [, text] of shown) {
      assert.doesNotMatch(text, new RegExp(LINK.source, 'i'));
      assert.equal(text.replaceAll('\u2060', ''), message, 'and reads as it was written');
    }
  });
}
