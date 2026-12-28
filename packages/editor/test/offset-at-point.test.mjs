// sourceOffsetAtPoint: the source offset of the text at a screen point. jsdom has no layout, so the browser's caret
// lookup is stood in for; the harness gives every range the box (40, 80, 60, 18). test/geometry.test.mjs does it
// with real points.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountTestEditor } from './_dom-harness.mjs';

const TEXT = 'Some **bold** words&amp;more.\n\n```{.gloss}\n\\tx ndi-buku\n\\mb ndi -buku\n\\ge be -book\n```\n';

function textNode(root, containing) {
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.data.includes(containing)) return n;
  assert.fail(`no text ${containing}`);
}

test('the offset under a point in prose and in a gloss cell, and null off the text', () => {
  const h = mountTestEditor(TEXT, { freshDom: true, toolbar: 'none' });
  const { editor, document } = h;
  try {
    let caret = null;
    document.caretPositionFromPoint = () => caret;
    const at = (node, offset, x = 50, y = 90) => {
      caret = node && { offsetNode: node, offset };
      return editor.sourceOffsetAtPoint(x, y);
    };
    const pm = document.querySelector('.fwmd-pm');
    const before = editor.getViewState();
    const focused = document.activeElement;

    assert.equal(at(textNode(pm, 'bold'), 2), TEXT.indexOf('bold') + 2);
    assert.equal(at(textNode(pm, 'more'), textNode(pm, 'more').data.indexOf('more') + 1), TEXT.indexOf('more') + 1);
    const cell = document.querySelector('[data-fwmd-cell="tx"]');
    assert.equal(at(cell.firstChild, 3), TEXT.indexOf('ndi-buku') + 3);

    assert.equal(at(textNode(pm, 'bold'), 2, 5, 5), null, 'a point beside the text');
    assert.equal(at(null, 0), null, 'no text there');
    // As the browser does for a point that is no number.
    document.caretPositionFromPoint = () => {
      throw new TypeError('non-finite');
    };
    for (const bad of [NaN, Infinity]) {
      assert.equal(editor.sourceOffsetAtPoint(bad, 1), null);
      assert.equal(editor.sourceOffsetAtPoint(1, bad), null);
    }
    document.caretPositionFromPoint = () => caret;
    assert.equal(at(document.body.appendChild(document.createTextNode('outside')), 1), null, 'outside the editor');
    // A cell that no longer shows its source: the offset cannot be told.
    cell.textContent = 'ndi-bukux';
    assert.equal(at(cell.firstChild, 3), null);

    assert.deepEqual(editor.getViewState(), before, 'the caret is where it was');
    assert.equal(document.activeElement, focused);
  } finally {
    h.destroy();
  }
});
