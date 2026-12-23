// The editor shows footnotes as the text and links it did before: what it must not do is change their bytes.
import { seen, TYPED } from './_meaning.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { open } from './_operate.mjs';

for (const id of ['l0-footnotes', 'l0-footnotes-refs', 'l1-footnote-lang', 'l1-check-footnotes']) {
  test(`fixture ${id}: opening changes no byte, and typing in a word changes what is read only there`, () => {
    const source = fs.readFileSync(new URL(`../../../fixtures/${id}/input.md`, import.meta.url), 'utf8');
    const first = open(source);
    assert.equal(first.text(), source);
    const spots = [];
    first.view.state.doc.descendants((node, pos) => {
      const word = node.isText && /\p{L}{3}/u.exec(node.text);
      // `[^code]:` on a line of its own shows as a link whose text is the label: that is an edit of the mark itself
      // nor in the label of a definition inside a quote or list
      const label = word && node.text.startsWith('[^') && word.index < node.text.indexOf(']:');
      if (word && !label && !node.text.startsWith('^')) {
        const $pos = first.view.state.doc.resolve(pos);
        spots.push([pos + word.index + 1, $pos.depth === 1 && $pos.parent.type.name === 'note_def']);
      }
    });
    first.destroy();
    assert.ok(spots.length > 3, String(spots.length));
    for (const [spot, isDefinition] of spots) {
      const h = open(source);
      h.view.dispatch(h.view.state.tr.insertText(TYPED, spot));
      const out = h.text();
      // A footnote definition is its source: only the typed letters are new. Another block may be written in
      // another style, and reads as it did but for the typed word.
      if (isDefinition) assert.equal(out.replace(TYPED, ''), source);
      else assert.equal(seen(out).replaceAll(TYPED, ''), seen(source));
      h.destroy();
    }
  });
}
