import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './_load.mjs';

const { buildWebviewHtml } = loadTs('src/webview-html.ts');

test('buildWebviewHtml renders strict CSP, nonced script, style link, and #app mount', () => {
  const html = buildWebviewHtml({
    cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
    scriptUri: 'https://file+.vscode-resource.vscode-cdn.net/dist/webview.js',
    styleUri: 'https://file+.vscode-resource.vscode-cdn.net/dist/webview.css',
    nonce: 'testNonce123==',
  });

  assert.match(html, /<meta charset="utf-8">/i);
  assert.match(
    html,
    /content="default-src 'none'; img-src https:\/\/file\+\.vscode-resource\.vscode-cdn\.net https: data:; style-src https:\/\/file\+\.vscode-resource\.vscode-cdn\.net 'unsafe-inline'; font-src https:\/\/file\+\.vscode-resource\.vscode-cdn\.net data:; script-src 'nonce-testNonce123==';"/,
  );
  assert.match(
    html,
    /<link rel="stylesheet" href="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\/dist\/webview\.css">/,
  );
  assert.match(html, /<div id="app"><\/div>/);

  const scripts = [...html.matchAll(/<script\b[^>]*>/g)];
  assert.equal(scripts.length, 1);
  assert.match(
    scripts[0][0],
    /<script nonce="testNonce123==" src="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\/dist\/webview\.js">/,
  );
});

test('buildWebviewHtml escapes attribute special characters in URIs and nonce', () => {
  const html = buildWebviewHtml({
    cspSource: 'vscode-webview://123',
    scriptUri: 'https://example.test/a.js?x=1&y="2"',
    styleUri: 'https://example.test/a.css?x=<1>',
    nonce: 'n"o<n>c&e',
  });

  assert.ok(!html.includes('?x=1&y="2"'));
  assert.ok(html.includes('?x=1&amp;y=&quot;2&quot;'));
  assert.ok(html.includes('?x=&lt;1&gt;'));
  assert.ok(html.includes('nonce="n&quot;o&lt;n&gt;c&amp;e"'));
});

test('buildWebviewHtml carries the document folder URI as a meta tag, never a base href', () => {
  const opts = { cspSource: 'x', scriptUri: 's.js', styleUri: 's.css', nonce: 'n' };
  assert.doesNotMatch(buildWebviewHtml(opts), /fwmd-image-base/);
  const html = buildWebviewHtml({ ...opts, baseUri: 'https://file+.vscode-resource.vscode-cdn.net/doc/dir/' });
  assert.match(html, /<meta name="fwmd-image-base" content="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\/doc\/dir\/">/);
  assert.doesNotMatch(html, /<base /);
});

test('resolveImageSrc puts relative pictures under the document folder and leaves other URLs alone', () => {
  const { resolveImageSrc } = loadTs('src/webview/image-base.ts');
  const base = 'https://file+.vscode-resource.vscode-cdn.net/w/doc/';
  assert.equal(resolveImageSrc('pictures/hut.jpg', base), base + 'pictures/hut.jpg');
  assert.equal(resolveImageSrc('../shared/a.png', base), 'https://file+.vscode-resource.vscode-cdn.net/w/shared/a.png');
  assert.equal(resolveImageSrc('https://x.test/a.png', base), 'https://x.test/a.png');
  assert.equal(resolveImageSrc('data:image/png;base64,AA==', base), 'data:image/png;base64,AA==');
  assert.equal(resolveImageSrc('pictures/hut.jpg', null), 'pictures/hut.jpg');
  assert.equal(resolveImageSrc('pictures\\hut.jpg', base), base + 'pictures/hut.jpg');
  for (const abs of ['C:\\pics\\hut.jpg', 'C:/pics/hut.jpg', 'd:\\a.png', '\\\\server\\share\\a.png']) {
    assert.equal(resolveImageSrc(abs, base), abs, abs);
  }
});
