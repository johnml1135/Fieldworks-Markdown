// scripts/check-marketplace.mjs passes only when the registry serves the version's vsix.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';

const checker = join(import.meta.dirname, 'check-marketplace.mjs');

// Runs the checker once (timeout 0) against a local server; `routes` maps a path to [status, body].
async function check(args, routes) {
  const server = createServer((req, res) => {
    const [status, body] = routes(`http://127.0.0.1:${server.address().port}`)[req.url] ?? [404, ''];
    res.writeHead(status).end(body);
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, OPEN_VSX_BASE: base, MARKETPLACE_BASE: base };
  try {
    return await new Promise((done) => execFile(process.execPath, [checker, ...args], { env },
      (error, stdout, stderr) => done({ code: error?.code ?? 0, out: stdout + stderr })));
  } finally {
    server.close();
  }
}

const meta = (base, version) => [200, JSON.stringify({ version, files: { download: `${base}/file.vsix` } })];

test('open-vsx: passes when the version and its download are served', async () => {
  const r = await check(['0.5.1', '0', '0', 'open-vsx'],
    (base) => ({ '/api/johnml1135/fwmd/0.5.1': meta(base, '0.5.1'), '/file.vsix': [200, 'x'] }));
  assert.equal(r.code, 0, r.out);
});

test('open-vsx: fails while the version is missing, or listed without a download', async () => {
  for (const routes of [() => ({}), (base) => ({ '/api/johnml1135/fwmd/0.5.1': meta(base, '0.5.1') })]) {
    const r = await check(['0.5.1', '0', '0', 'open-vsx'], routes);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /not downloadable from Open VSX/);
  }
});

test('marketplace stays the default', async () => {
  const r = await check(['0.5.1', '0', '0'],
    () => ({ '/_apis/public/gallery/publishers/johnml1135/vsextensions/fwmd/0.5.1/vspackage': [200, 'x'] }));
  assert.equal(r.code, 0, r.out);
});
