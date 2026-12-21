import assert from 'node:assert/strict';
import test from 'node:test';
import { createWsResolver } from '@fwmd/editor';
import { loadTs } from './_load.mjs';

const { ActiveWsTracker } = loadTs('src/active-ws-tracker.ts');

const resolver = createWsResolver(null, {
  seh: { font: 'Andika', keyboard: 'keyman:seh' },
  ar: { direction: 'rtl', keyboard: 'keyman:ar' },
});
const at = (lang) => resolver.resolveElement({ lang }).active;

test('fires once per writing-system change with the right keyboard, not on same-ws moves', () => {
  const t = new ActiveWsTracker();
  const seen = [];
  const move = (uri, lang) => {
    const u = t.update(uri, lang ? at(lang) : null);
    if (u) seen.push([u.state.uri, u.state.writingSystem?.lang ?? null, u.state.writingSystem?.keyboard]);
  };
  move('file:///a.md', 'seh');
  move('file:///a.md', 'seh'); // same span again
  move('file:///a.md', 'seh'); // another caret move in the same ws
  move('file:///a.md', 'ar');
  move('file:///a.md', null);
  assert.deepEqual(seen, [
    ['file:///a.md', 'seh', 'keyman:seh'],
    ['file:///a.md', 'ar', 'keyman:ar'],
    ['file:///a.md', null, undefined],
  ]);
});

test('fires when the active document changes even if the writing system is the same', () => {
  const t = new ActiveWsTracker();
  assert.ok(t.update('file:///a.md', at('seh')));
  const u = t.update('file:///b.md', at('seh'));
  assert.ok(u);
  assert.equal(u.writingSystemChanged, false);
  assert.equal(t.update('file:///b.md', at('seh')), null);
  assert.equal(t.update(undefined, null)?.state.uri, undefined);
});
