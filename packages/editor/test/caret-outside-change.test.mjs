/** An outside change wins; the caret and the selection stay with their text (#275). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { undo } from 'prosemirror-history';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { parseFwmd } from '../dist/index.js';
import { replaceDocument } from '../dist/replace-document.js';
import { open } from './_operate.mjs';
import { rng } from './_random.mjs';

/** The position at `¦` in `mark`, in the `nth` block that holds the rest of it. */
function at(doc, mark, nth = 0) {
  const text = mark.replace('¦', '');
  const found = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const i = node.textContent.indexOf(text);
    if (i >= 0) found.push(pos + 1 + i + mark.indexOf('¦'));
    return false;
  });
  assert.ok(found.length > nth, `no ${text}`);
  return found[nth];
}

/** The text on each side of a position, in its block, and which block of that text it is. */
function around(doc, pos) {
  const $pos = doc.resolve(pos);
  const { parent, parentOffset } = $pos;
  let nth = 0;
  doc.nodesBetween(0, $pos.before(), (node, p) => {
    if (node.isTextblock && p < $pos.before() && node.eq(parent)) nth++;
  });
  return `${parent.type.name} ${nth}: ${parent.textContent.slice(0, parentOffset)}¦${parent.textContent.slice(parentOffset)}`;
}

function after(source, next, anchor, head = anchor) {
  const h = open(source);
  const pick = (m) => at(h.view.state.doc, ...[m].flat());
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, pick(anchor), pick(head))));
  h.editor.setText(next);
  const { doc, selection } = h.view.state;
  const result = { anchor: around(doc, selection.anchor), head: around(doc, selection.head), text: h.editor.getText(), selection };
  assert.equal(result.text, next);
  h.destroy();
  return result;
}

const stays = (name, source, next, mark, want) =>
  test(name, () => assert.equal(after(source, next, mark).head, want));

stays(
  'the reported case: typing is dropped and a paragraph is added elsewhere',
  'First typed alpha.\n\nLast one here.\n',
  'First alpha.\n\nLast one here.\n\nOUTSIDE.\n',
  'First typed¦',
  'paragraph 0: First ¦alpha.',
);
stays('typing is dropped and a paragraph is added next to it', 'First typed alpha.\n', 'First alpha.\n\nOUTSIDE.\n', 'First typed¦', 'paragraph 0: First ¦alpha.');
stays('changes above and below', 'one\n\nalpha bravo\n\nthree\n', 'ONE\n\nalpha bravo\n\nTHREE\n', 'alpha¦ bravo', 'paragraph 0: alpha¦ bravo');
stays('blocks added above and removed below', 'one\n\nalpha bravo\n\nthree\n', 'new\n\nnewer\n\none\n\nalpha bravo\n', 'alpha¦', 'paragraph 0: alpha¦ bravo');
stays('blocks removed above and changed below', 'one\n\ntwo\n\nalpha bravo\n\nthree\n', 'alpha bravo\n\nTHREE\n', 'alpha¦', 'paragraph 0: alpha¦ bravo');
stays('the block moves down', 'alpha bravo\n\ntwo\n\nthree\n', 'two\n\nthree\n\nalpha bravo\n', 'alpha¦', 'paragraph 0: alpha¦ bravo');
stays('the block moves up', 'two\n\nthree\n\nalpha bravo\n\nend\n', 'alpha bravo\n\ntwo\n\nthree\n\nEND\n', 'alpha¦', 'paragraph 0: alpha¦ bravo');
stays('identical repeated blocks', 'x\n\nsame\n\nsame\n\nsame\n\ny\n', 'X\n\nsame\n\nsame\n\nsame\n\nY\n', ['sa¦me', 1], 'paragraph 1: sa¦me');
stays('a list', '- one\n- alpha bravo\n- three\n', '- ONE\n- alpha bravo\n- THREE\n', 'alpha¦', 'paragraph 0: alpha¦ bravo');
stays('a table', '| a | b |\n|---|---|\n| one | alpha |\n\nend\n', '| A | b |\n|---|---|\n| one | alpha |\n\nEND\n', 'al¦pha', 'paragraph 0: al¦pha');
stays('a language section', 'one\n\n::: {lang=fr}\nbonjour\n\nle monde\n:::\n\nend\n', 'ONE\n\n::: {lang=fr}\nbonjour\n\nle monde\n:::\n\nEND\n', 'le ¦monde', 'paragraph 0: le ¦monde');
stays('its own block is split', 'one\n\nalpha bravo\n\nend\n', 'ONE\n\nalpha\n\nbravo\n\nend\n', 'alpha bra¦vo', 'paragraph 0: bra¦vo');
stays('its own block changes on both sides of a change elsewhere', 'one\n\nalpha bravo\n\nend\n', 'ONE\n\nalpha BRAVO\n\nEND\n', 'al¦pha', 'paragraph 0: al¦pha BRAVO');
stays('typing dropped with a new paragraph above', 'First typed alpha.\n\nend\n', 'new\n\nFirst alpha.\n\nend\n', 'First typed¦', 'paragraph 0: First ¦alpha.');
stays('typing dropped with a changed paragraph above', 'one\n\nFirst typed alpha.\n\nend\n', 'ONE\n\nFirst alpha.\n\nend\n', 'First typed¦', 'paragraph 0: First ¦alpha.');
stays('typing dropped and rest of its block changed with a change above', 'one\n\nFirst typed alpha ending.\n\nend\n', 'ONE\n\nFirst alpha OUTSIDE.\n\nend\n', 'First typed¦', 'paragraph 0: First alpha OUTSIDE¦.');
stays('caret inside the changed part of its block with changes above and below', 'one\n\nalpha bravo\n\nend\n', 'ONE\n\nalpha BRAVO\n\nEND\n', 'bra¦vo', 'paragraph 0: alpha BRAVO¦');
stays('its own block goes away', 'one\n\nalpha bravo\n\nthree\n\nfour\n', 'ONE\n\nthree\n\nFOUR\n', 'alpha¦', 'paragraph 0: ONE¦');

test('a selection across blocks keeps both ends', () => {
  const got = after('a\n\nalpha\n\nmid\n\nbravo\n\nz\n', 'A\n\nalpha\n\nNEW\n\nbravo\n\nZ\n', 'al¦pha', 'bra¦vo');
  assert.equal(got.anchor, 'paragraph 0: al¦pha');
  assert.equal(got.head, 'paragraph 0: bra¦vo');
  const back = after('a\n\nalpha\n\nmid\n\nbravo\n\nz\n', 'A\n\nalpha\n\nNEW\n\nbravo\n\nZ\n', 'bra¦vo', 'al¦pha');
  assert.equal(back.anchor, 'paragraph 0: bra¦vo');
  assert.equal(back.head, 'paragraph 0: al¦pha');
});

test('a block the writer selected stays selected between two changes', () => {
  const h = open('one\n\n***\n\nend\n');
  let pos;
  h.view.state.doc.forEach((node, p) => { if (node.type.name === 'horizontal_rule') pos = p; });
  h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, pos)));
  h.editor.setText('ONE\n\nnew\n\n***\n\nEND\n');
  assert.equal(h.view.state.selection.node?.type.name, 'horizontal_rule');
  h.destroy();
});

test('a selected inline image stays selected between two changes', () => {
  const h = open('one\n\n![a](x.png) world\n\nend\n');
  let pos;
  h.view.state.doc.descendants((node, p) => { if (pos === undefined && node.type.name === 'image') pos = p; });
  h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, pos)));
  h.editor.setText('ONE\n\n![a](x.png) world\n\nEND\n');
  assert.equal(h.view.state.selection.node?.type.name, 'image');
  h.destroy();
});

test('deleting or replacing a selected block never lands at a footnote start or selects the new block', () => {
  for (const [source, next] of [
    ['***\n\n[^1]: note\n', '[^1]: note\n'],
    ['***\n\nend\n', '```{.gloss}\n\\tx  mbuzi\n\\mb  mbuzi\n\\ge  goat\n```\n\nend\n'],
  ]) {
    const h = open(source);
    let pos;
    h.view.state.doc.forEach((node, p) => { if (node.type.name === 'horizontal_rule') pos = p; });
    h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, pos)));
    h.editor.setText(next);
    const { selection } = h.view.state;
    assert.ok(!(selection.$head.parent.type.name === 'note_def' && selection.$head.parentOffset === 0), source);
    assert.ok(!(selection instanceof NodeSelection && selection.node.isBlock), next);
    assert.equal(h.editor.getText(), next);
    h.destroy();
  }
});

test('the caret never comes to the start of a footnote definition', () => {
  const got = after('a[^1]\n\ngone\n\n[^1]: note\n', 'A[^1]\n\n[^1]: note\n', 'gon¦e');
  assert.ok(!got.head.startsWith('note_def 0: ¦'), got.head);

  for (const [source, next] of [
    ['gone\n\n[^1]: note\n', '[^1]: note\n'],
    ['***\n\ngone\n\n[^1]: note\n', '***\n\n[^1]: note\n'],
    ['a\n\ngone\n\n[^1]: note\n', '[^1]: note\n'],
  ]) {
    const h = open(source);
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at(h.view.state.doc, 'gon¦e'))));
    h.editor.setText(next);
    const { $head } = h.view.state.selection;
    assert.ok(!($head.parent.type.name === 'note_def' && $head.parentOffset === 0), source);
    assert.equal(h.editor.getText(), next);
    h.destroy();
  }
});

test('an outside change does not ask the view to scroll', () => {
  const h = open('one\n\nalpha bravo\n\nthree\n');
  h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at(h.view.state.doc, 'alpha¦ bravo'))));
  const tr = replaceDocument(h.view.state, parseFwmd('ONE\n\nalpha bravo\n\nTHREE\n').doc);
  assert.equal(tr.scrolledIntoView, false);
  h.destroy();
});

test('one Undo gives back the old text', () => {
  const source = 'one\n\nalpha bravo\n\nthree\n';
  const h = open(source);
  h.editor.setText('ONE\n\nalpha bravo\n\nTHREE\n');
  undo(h.view.state, h.view.dispatch);
  assert.equal(h.editor.getText(), source);
  h.destroy();
});

for (const [name, block] of [
  ['an example cell', '```{.gloss}\n\\tx  mbuzi\n\\mb  mbuzi\n\\ge  goat\n```'],
  ['a caption', '![a](x.png "c")'],
  ['the settings box', null],
]) {
  test(`the keyboard stays in ${name} between two changes`, () => {
    const doc = (a, b) => (block ? `${a}\n\n${block}\n\n${b}\n` : `---\nfwmd: 1\nvernacular: seh\n---\n\n${a}\n\nmid\n\n${b}\n`);
    const h = open(doc('one', 'end'));
    const toggle = h.pmEl().querySelector('.fwmd-fm-toggle');
    if (toggle) h.clickButton(toggle);
    const box = h.pmEl().querySelector('.fwmd-flex-cell-input, .fwmd-fm-textarea, .fwmd-caption');
    assert.ok(box, 'there is a box');
    // jsdom gives no focus to an editable element without this.
    box.tabIndex = 0;
    box.focus();
    assert.equal(box.ownerDocument.activeElement, box);
    h.editor.setText(doc('ONE', 'END'));
    assert.ok(box.isConnected && box.ownerDocument.activeElement === box);
    h.destroy();
  });
}

test('through long runs of outside changes around it, the caret stays in its paragraph', () => {
  const OTHERS = ['same', 'same', '- same\n- item', '***', '> quoted', '## Head', 'word', '```\ncode\n```'];
  for (let seed = 1; seed <= 20; seed++) {
    const r = rng(seed);
    const blocks = Array.from({ length: 8 }, () => r.pick(OTHERS));
    blocks.splice(r.int(9), 0, 'keep me here');
    const text = () => `${blocks.join('\n\n')}\n`;
    const h = open(text());
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at(h.view.state.doc, 'keep¦ me'))));
    for (let step = 0; step < 15; step++) {
      for (let edits = 1 + r.int(4); edits > 0; edits--) {
        const i = r.int(blocks.length);
        const roll = r.int(4);
        if (roll === 0) blocks.splice(i, 0, r.pick([...OTHERS, `new ${seed} ${step}`]));
        else if (roll === 1 && blocks[i] !== 'keep me here') blocks.splice(i, 1);
        else if (roll === 2 && blocks[i] !== 'keep me here') blocks[i] = r.pick(OTHERS);
        else blocks.splice(r.int(blocks.length), 0, ...blocks.splice(i, 1));
      }
      h.editor.setText(text());
      assert.equal(around(h.view.state.doc, h.view.state.selection.head), 'paragraph 0: keep¦ me here', `seed ${seed} step ${step}`);
    }
    h.destroy();
  }
});
