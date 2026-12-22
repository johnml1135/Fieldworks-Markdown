// The editor shows footnotes as the text and links it did before: what it must not do is change their bytes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { open } from './_operate.mjs';

for (const id of ['l0-footnotes', 'l0-footnotes-refs', 'l1-footnote-lang', 'l1-check-footnotes']) {
  test(`fixture ${id}: opening changes no byte, and typing in a word changes only that`, () => {
    const source = fs.readFileSync(new URL(`../../../fixtures/${id}/input.md`, import.meta.url), 'utf8');
    const first = open(source);
    assert.equal(first.text(), source);
    const spots = [];
    first.view.state.doc.descendants((node, pos) => {
      const word = node.isText && /\p{L}{3}/u.exec(node.text);
      // `[^code]:` on a line of its own shows as a link whose text is the label: that is an edit of the mark itself
      if (word && !node.text.startsWith('^')) spots.push(pos + word.index + 1);
    });
    first.destroy();
    assert.ok(spots.length > 5);
    for (const spot of spots) {
      const h = open(source);
      h.view.dispatch(h.view.state.tr.insertText('Q', spot));
      const out = h.text();
      let at = 0;
      while (out[at] === source[at]) at++;
      assert.equal(out.slice(0, at) + out.slice(at + 1), source);
      h.destroy();
    }
  });
}
