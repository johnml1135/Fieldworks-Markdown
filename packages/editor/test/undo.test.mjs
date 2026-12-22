import assert from 'node:assert/strict';
import test from 'node:test';
import { closeHistory, redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import { generate, repoMarkdown, rng } from './_random.mjs';
import { mountTestEditor } from './_dom-harness.mjs';
import { open, operate } from './_operate.mjs';

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);

const newStep = (h) => h.view.dispatch(closeHistory(h.view.state.tr));
const ctrlZ = (h) => h.pressKey(h.pmEl(), 'z', { ctrlKey: true });
const ctrlY = (h) => h.pressKey(h.pmEl(), 'y', { ctrlKey: true });

const ISSUE =
  '# T\n\nalpha beta\ngamma delta\n\nsee [d] now\n\n[d]: http://a.org/x\n\n[n]: /n\n\n- [ ] task\n\nSetext\n------\n\nthe wrng word\n';

test('undo of a quick fix gives back the earlier text, redo the fixed one', () => {
  const h = open(ISSUE);
  const at = ISSUE.indexOf('wrng');
  h.editor.applyEdits([{ from: at, to: at + 4, insert: 'wrong' }]);
  const fixed = ISSUE.replace('wrng', 'wrong');
  assert.equal(h.text(), fixed);
  ctrlZ(h);
  assert.equal(h.text(), ISSUE);
  ctrlY(h);
  assert.equal(h.text(), fixed);
  h.destroy();
});

test('undo of typing and of a structural edit gives back the earlier text', () => {
  for (const source of ['alpha beta\ngamma delta\n', 'an _em_ word\nand a [r][d]\n\n[d]: /u\n']) {
    const h = open(source);
    h.editor.revealRange(3, 3);
    h.pressKey(h.pmEl(), 'Enter', { shiftKey: true });
    assert.notEqual(h.text(), source);
    const edited = h.text();
    ctrlZ(h);
    assert.equal(h.text(), source);
    ctrlY(h);
    assert.equal(h.text(), edited);
    h.destroy();
  }
});

test('an outside edit can be undone, and marks and caret elsewhere survive it and a quick fix', () => {
  const h = open(ISSUE);
  const mark = (word) => ({ severity: 'info', message: 'x', source: 's', from: ISSUE.indexOf(word), to: ISSUE.indexOf(word) + word.length });
  h.editor.setDiagnostics([mark('alpha'), mark('word')], 0);
  const marks = () => h.container.querySelectorAll('.fwmd-diag-info').length;
  const caret = ISSUE.indexOf('task') + 2;
  h.editor.revealRange(caret, caret);
  const before = h.view.state.selection.head;
  assert.equal(marks(), 2);

  const at = ISSUE.indexOf('wrng');
  h.editor.applyEdits([{ from: at, to: at + 4, insert: 'wrong' }]);
  assert.equal(marks(), 2);
  assert.equal(h.view.state.selection.head, before);

  const outside = h.text().replace('# T', '# Title');
  h.editor.setText(outside);
  assert.equal(marks(), 2);
  assert.equal(h.view.state.selection.head, before + 4);
  assert.equal(h.text(), outside);
  ctrlZ(h);
  ctrlZ(h);
  assert.equal(h.text(), ISSUE);
  h.destroy();
});

test('an outside edit that changes only the style of a block is kept and undone exactly', () => {
  const h = open('an *a* word\n\nan *a* word\n');
  h.editor.setText('an *a* word\n\nan _a_ word\n');
  assert.equal(h.text(), 'an *a* word\n\nan _a_ word\n');
  ctrlZ(h);
  assert.equal(h.text(), 'an *a* word\n\nan *a* word\n');
  ctrlY(h);
  assert.equal(h.text(), 'an *a* word\n\nan _a_ word\n');
  h.destroy();
});

test("the host's own undo, arriving as text, moves back through the history", () => {
  const h = open('one\ntwo\n');
  h.editor.applyEdits([{ from: 0, to: 3, insert: 'ONE' }]);
  h.editor.setText('one\ntwo\n');
  assert.equal(redoDepth(h.view.state), 1);
  assert.equal(undoDepth(h.view.state), 0);
  h.editor.setText('ONE\ntwo\n');
  assert.equal(undoDepth(h.view.state), 1);
  h.destroy();
});

test('random edits, quick fixes and outside edits undo and redo to the exact earlier text', () => {
  const sources = repoMarkdown().filter((f) => f.text.length < 8000);
  const failures = [];
  let changes = 0;
  for (let seed = 1; seed <= 0.16 * SEEDS; seed++) {
    const r = rng(seed);
    const source = seed % 4 === 0 ? sources[seed % sources.length].text : generate(r);
    const h = open(source);
    if (!h.view) {
      h.destroy();
      continue;
    }
    const texts = [h.text()];
    const log = [];
    try {
      assert.equal(texts[0], source);
      for (let step = 0; step < 12; step++) {
        newStep(h);
        log.push(operate(r, h));
        const depth = undoDepth(h.view.state);
        if (depth === texts.length) changes++;
        texts.length = depth;
        texts[depth] = h.text();
      }
      while (undoDepth(h.view.state) > 0) {
        undo(h.view.state, h.view.dispatch);
        const depth = undoDepth(h.view.state);
        assert.equal(h.text(), texts[depth], `undo to step ${depth}`);
      }
      while (redoDepth(h.view.state) > 0) {
        redo(h.view.state, h.view.dispatch);
        const depth = undoDepth(h.view.state);
        assert.equal(h.text(), texts[depth], `redo to step ${depth}`);
      }
      assert.deepEqual(h.uncaughtErrors, []);
    } catch (error) {
      failures.push({ seed, log: log.join(' '), message: error.message.slice(0, 600) });
    }
    h.destroy();
  }
  assert.deepEqual(failures.slice(0, 3), [], `${failures.length} seeds failed`);
  assert.ok(changes > 0.8 * SEEDS, `only ${changes} changes`);
});

for (const mode of ['rich', 'source']) {
  test(`an outside edit and a quick fix leave the reported caret on the same text (${mode} mode)`, () => {
    const source = 'first words\n\nmiddle\n\nthe last one here\n';
    let reported = null;
    let h = null;
    h = mountTestEditor(source, {
      freshDom: true,
      onViewStateChange: () => (reported = h?.editor.getViewState()?.head),
    });
    if (mode === 'source') h.editor.setMode('source');
    const at = source.indexOf('one here');
    if (mode === 'source') h.container.querySelector('.fwmd-full-source-wrap textarea').setSelectionRange(at, at);
    else h.editor.revealRange(at);
    assert.equal(h.editor.getViewState().head, at);

    const outside = source.replace('first words', 'first few more words');
    reported = null;
    h.editor.setText(outside);
    assert.equal(h.editor.getViewState().head, outside.indexOf('one here'));
    assert.equal(reported, outside.indexOf('one here'));

    reported = null;
    const from = outside.indexOf('few more ');
    h.editor.applyEdits([{ from, to: from + 'few more '.length, insert: '' }]);
    assert.equal(h.editor.getViewState().head, at);
    assert.equal(reported, at);
    h.destroy();
  });
}

for (const outside of ['quick fix', 'outside edit']) {
  test(`after source mode, undoing a ${outside} keeps what was typed in the source box`, () => {
    const source = 'alpha\n\nwrng\n';
    const h = open(source);
    h.editor.setMode('source');
    const box = h.container.querySelector('.fwmd-full-source-wrap textarea');
    box.value = 'alpha typed in source\n\nwrng\n';
    box.dispatchEvent(new (box.ownerDocument.defaultView.Event)('input', { bubbles: true }));
    const typed = box.value;
    const fixed = typed.replace('wrng', 'wrong');
    if (outside === 'quick fix') h.editor.applyEdits([{ from: typed.indexOf('wrng'), to: typed.indexOf('wrng') + 4, insert: 'wrong' }]);
    else h.editor.setText(fixed);
    assert.equal(h.text(), fixed);
    h.editor.setMode('rich');
    ctrlZ(h);
    assert.equal(h.text(), typed);
    ctrlZ(h);
    assert.equal(h.text(), source);
    ctrlY(h);
    ctrlY(h);
    assert.equal(h.text(), fixed);
    h.destroy();
  });
}
