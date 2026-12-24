// Bold, italic or struck text that ends or starts with an emoji or punctuation, with a letter right beside it:
// an edit writes the letter as a character code, so that no space appears, in a paragraph, a cell and a caption.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { open } from './_operate.mjs';

/** Each as an edit writes it. */
const CASES = {
  'bold, then a letter': '**a😀**&#98;',
  italic: '*a😀*&#98;',
  struck: '~~a😀~~&#98;',
  'a letter, then bold': '&#98;**😀a**',
  'a letter on each side': '&#98;**😀a**c',
  'a skin tone': '**a👍🏽**&#98;',
  'a joined emoji': '**a👩‍💻**&#98;',
  // a variation selector is not punctuation, so no code is needed
  'a variation selector': '**a❤️**b',
  'a flag': '**a🇺🇸**&#98;',
  'a full stop': '**ab.**&#98;',
  'a writing system inside bold': '**[a😀]{lang=seh}**&#98;',
  'bold inside a writing system': '[**a😀**]{.v}b',
  'a writing system alone': '[a😀]{.v}b',
  'a link inside bold': '**a[😀](u)**&#98;',
  'a link alone': '[a😀](u)b',
  'code inside bold': '**a`😀`**&#98;',
  'code alone': '`a😀`b',
  superscript: 'a^😀^b',
  'a space that is there': '**a😀** b',
  'the whole text': '**a😀**',
};

const PLACES = {
  'a paragraph': (s) => `${s}\n\nfin`,
  'a table cell': (s) => `| h |\n| --- |\n| ${s} |`,
  'a caption': (s) => `![${s}](p.png)`,
};

/** ` z`, unmarked, at the end of the text under test. */
function type(view, place) {
  if (place === 'a caption') view = view.dom.querySelector('.fwmd-caption').fwmdCaptionView;
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent.includes('a')) at = pos + node.nodeSize - 1;
  });
  view.dispatch(view.state.tr.insert(at, view.state.schema.text(' z')));
}

for (const [place, wrap] of Object.entries(PLACES)) {
  describe(`in ${place}`, () => {
    for (const [name, written] of Object.entries(CASES)) {
      test(name, () => {
        const h = open(wrap(written));
        try {
          assert.equal(h.text(), wrap(written), 'saved without an edit');
          type(h.view, place);
          assert.equal(h.text(), wrap(`${written} z`));
          assert.deepEqual(h.rewrites, []);
        } finally {
          h.destroy();
        }
      });
    }
  });
}
