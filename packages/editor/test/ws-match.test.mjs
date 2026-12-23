// The editor matches front matter and host entries to a tag as markdown-it-fwmd does, #59.
import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveEffectiveWs } from '../dist/index.js';

test('a host entry applies to a near tag, without its name across a region', () => {
  const host = { ta: { name: 'Tamil', font: 'Latha', fontSizeScale: 1.2 } };
  assert.deepEqual(resolveEffectiveWs('ta-Taml', null, host), {
    tag: 'ta-Taml', name: 'Tamil', font: 'Latha', direction: 'ltr', fontSizeScale: 1.2,
  });
  assert.deepEqual(resolveEffectiveWs('ta-IN', null, host), {
    tag: 'ta-IN', font: 'Latha', direction: 'ltr', fontSizeScale: 1.2,
  });
});

test('front matter beats the host, except across a region when the host has the writing system itself', () => {
  const meta = { 'writing-systems': { ta: { font: 'From file', keyboard: 'keyman:file' } } };
  const host = { 'ta-IN': { name: 'India', font: 'From host' } };
  const own = resolveEffectiveWs('ta-IN', meta, host);
  assert.deepEqual([own.name, own.font, own.keyboard], ['India', 'From host', 'keyman:file']);
  assert.equal(resolveEffectiveWs('ta', meta, host).font, 'From file');
  assert.equal(resolveEffectiveWs('ta-Taml', meta, { 'ta-Taml': { font: 'From host' } }).font, 'From file');
  assert.equal(resolveEffectiveWs('ta', meta, { ta: { font: 'From host' } }).font, 'From file');
});
