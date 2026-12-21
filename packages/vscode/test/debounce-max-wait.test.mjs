import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './_load.mjs';

const { MaxWaitDebouncer } = loadTs('src/debounce-max-wait.ts');

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const runs = [];
  const flags = [];
  const d = new MaxWaitDebouncer((forced) => {
    runs.push(Date.now());
    flags.push(forced);
  }, 10_000);
  return { runs, flags, d };
}

test('continuous typing every 100 ms for 25 s runs at the max-wait boundaries', (t) => {
  const { runs, flags, d } = setup(t);
  for (let i = 0; i <= 250; i++) {
    d.schedule(400);
    t.mock.timers.tick(100);
  }
  // A run fires 10 s after the first unchecked edit, then again 10 s later.
  assert.deepEqual(runs, [10_000, 20_000]);
  // Typing ended at 25.1 s (the loop ticks one extra 100 ms), so the quiet period ends at 25.5 s.
  t.mock.timers.tick(400);
  assert.equal(runs.length, 3);
  assert.equal(runs[2], 25_500);
  assert.deepEqual(flags, [true, true, false]);
  t.mock.timers.tick(60_000);
  assert.equal(runs.length, 3);
});

test('a pause yields one run after the quiet period', (t) => {
  const { runs, d } = setup(t);
  d.schedule(400);
  t.mock.timers.tick(200);
  d.schedule(400);
  t.mock.timers.tick(399);
  assert.equal(runs.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(runs, [600]);
  t.mock.timers.tick(30_000);
  assert.equal(runs.length, 1);
});

test('the max wait restarts after a run', (t) => {
  const { runs, d } = setup(t);
  d.schedule(400);
  t.mock.timers.tick(400);
  t.mock.timers.tick(5_000);
  d.schedule(1_500);
  t.mock.timers.tick(1_500);
  assert.deepEqual(runs, [400, 6_900]);
});

test('cancel drops the pending run', (t) => {
  const { runs, d } = setup(t);
  d.schedule(400);
  d.cancel();
  t.mock.timers.tick(60_000);
  assert.deepEqual(runs, []);
  d.schedule(400);
  t.mock.timers.tick(400);
  assert.equal(runs.length, 1);
});
