// An HTML block or front matter is one unit in the Rich view, so a finding cannot be put on its words (#61).
import assert from 'node:assert/strict';
import test from 'node:test';

import { open } from './_operate.mjs';

const SOURCE = '---\nfwmd: 1\ntitle: Teh\n---\n\n<div>teh cat</div>\n\nteh end\n';
const BLOCKS = ['.fwmd-fm-card', '.fwmd-raw-html'];

/** A finding on each "teh" or "Teh" of the file. */
const findings = (source, extra) =>
  [...source.matchAll(/teh/gi)].map((m, i) => ({ id: `d${i}`, severity: 'info', message: `word ${i}`, from: m.index, to: m.index + 3, ...extra }));

const marked = (h, selector) => h.pmEl().querySelector(selector).matches('[class*="fwmd-diag-"]');

test('a spelling finding does not mark a whole HTML block or front matter', () => {
  const h = open(SOURCE);
  try {
    h.editor.setDiagnostics(findings(SOURCE, { source: 'cSpell' }));
    for (const block of BLOCKS) assert.equal(marked(h, block), false, block);
    assert.equal(h.pmEl().querySelectorAll('p [class*="fwmd-diag-"], p[class*="fwmd-diag-"]').length, 1, 'the word in the text');
  } finally {
    h.destroy();
  }
});

test("FWMD's own finding marks the block", () => {
  const h = open(SOURCE);
  try {
    h.editor.setDiagnostics(findings(SOURCE, { source: 'fwmd', severity: 'error' }));
    for (const block of BLOCKS) assert.equal(marked(h, block), true, block);
  } finally {
    h.destroy();
  }
});

test('the host is not asked for a hover at the edge of such a block', async (t) => {
  const asked = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hovering = open(SOURCE, { getHover: (offset) => (asked.push(offset), null) });
  try {
    hovering.view.posAtCoords = () => ({ pos: 0, inside: -1 });
    const move = (selector) => {
      hovering.pmEl().querySelector(selector).dispatchEvent(new hovering.window.MouseEvent('mousemove', { bubbles: true }));
      t.mock.timers.tick(300);
    };
    for (const block of BLOCKS) move(block);
        assert.deepEqual(asked, []);
    move('p:last-of-type');
    assert.equal(asked.length, 1, 'text still has its hover');
  } finally {
    t.mock.timers.reset();
    hovering.destroy();
  }
});
