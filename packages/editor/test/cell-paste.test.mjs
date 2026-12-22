// A table cell is written as one line of text, so what is pasted or put into one stays as text (#110).
import assert from 'node:assert/strict';
import test from 'node:test';
import { AllSelection, TextSelection } from 'prosemirror-state';

import { insertGlossExample } from '../dist/commands.js';
import { open } from './_operate.mjs';

const TABLE = '| xx | yy |\n|---|---|\n| zz | ww |';

/** The table after `act`, with the caret after `zz`; what it shows must be what the file holds. */
function inCell(act) {
  const h = open(TABLE);
  try {
    let at;
    h.view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'zz') at = pos + 2;
    });
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at)));
    act(h.view);
    const out = h.text();
    const again = open(out);
    try {
      const words = (view) => view.state.doc.textBetween(0, view.state.doc.content.size, ' ', ' ').replace(/\s+/g, ' ');
      assert.equal(words(again.view), words(h.view), 'the file says what is shown');
    } finally {
      again.destroy();
    }
    return out;
  } finally {
    h.destroy();
  }
}

/** Everything in `source`, copied and pasted into the cell. */
function pasted(source) {
  const from = open(source);
  from.view.dispatch(from.view.state.tr.setSelection(new AllSelection(from.view.state.doc)));
  const html = from.view.serializeForClipboard(from.view.state.selection.content()).dom.innerHTML;
  from.destroy();
  return inCell((view) => view.pasteHTML(html, new view.dom.ownerDocument.defaultView.Event('paste')));
}

for (const [name, source, expected] of [
  ['a gloss block', '```{.gloss}\n\\tx  mbuzi\n\\ge  goat\n```', 'zz\\tx mbuzi \\ge goat'],
  ['a raw HTML block and a paragraph', '<div>h</div>\n\npp', 'zz<div>h</div> pp'],
  ['a raw HTML block alone', '<div>h</div>', 'zz<div>h</div>'],
  ['a code block', '```\nc1\nc2\n```', 'zz c1 c2'],
  ['a list', '- l1\n- l2', 'zz l1 l2'],
  ['a rule between paragraphs', 'a\n\n---\n\nb', 'zz a --- b'],
  ['a footnote definition', 'mot[^a]\n\n[^a]: la note', 'la note'],
  ['a quote in a language', '::: {lang=fr}\n\n> un\n\n:::', 'zz [un]{lang=fr}'],
  ['a marked block in a div', '::: note\n\n{lang=de}\n- eins\n\n:::', 'zz [eins]{lang=de}'],
  ['a gloss block in a language', '```{.gloss lang=sw}\nmbuzi\n```', '[mbuzi]{lang=sw}'],
]) {
  test(`${name} pasted into a cell keeps its text`, () => {
    const out = pasted(source);
    // the text as the file has it, spaces and escapes aside
    const bare = (text) => text.replace(/\\(?=[\\<>[\]`*_])/g, '').replace(/\s+/g, '');
    assert.ok(bare(out).includes(expected.replace(/\s+/g, '')), JSON.stringify(out));
  });
}

test('a table pasted into a cell fills cells, and a table with text around it keeps every word', () => {
  assert.ok(pasted('| T1 |\n|---|\n| t3 |').includes('T1'));
  const out = pasted('pp\n\n| T1 |\n|---|\n| t3 |\n\nqq');
  for (const word of ['pp', 'T1', 't3', 'qq']) assert.ok(out.includes(word), `${word}: ${out}`);
});

test('a gloss inserted into a cell by command is kept as text', () => {
  const out = inCell((view) => insertGlossExample()(view.state, view.dispatch, view));
  assert.ok(out.includes('tx'), out);
});
