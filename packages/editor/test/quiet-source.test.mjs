import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMSerializer } from 'prosemirror-model';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { parseFwmd, serializeFwmd } from '../dist/core.js';
import { fwmdSchema } from '../dist/index.js';
import { open } from './_operate.mjs';

test('sequential footnote numbering matches Pandoc order, case/NFC folding, previews, and separator class', () => {
  const longText = 'word '.repeat(35).trim();
  const source = [
    'First[^Z] and second[^Cafe\u0301] and repeat[^z] and long[^long] and empty[^empty].',
    '',
    '[^unused]: Not referenced anywhere',
    '',
    '[^café]: Accented',
    '    second line',
    '',
    '[^Z]: Zee note body',
    '',
    `[^long]: ${longText}`,
    '',
    '[^empty]:',
    '',
  ].join('\n');

  const h = open(source);
  try {
    const refs = [...h.pmEl().querySelectorAll('span.fwmd-note-ref')];
    assert.equal(refs.length, 5);

    // Order of first reference: Z -> 1, Cafe\u0301 -> 2, repeat z -> 1, long -> 3, empty -> 4
    assert.deepEqual(
      refs.map((el) => ({
        raw: el.textContent,
        numbered: el.classList.contains('fwmd-note-ref-numbered'),
        num: el.getAttribute('data-note-num'),
      })),
      [
        { raw: '[^Z]', numbered: true, num: '1' },
        { raw: '[^Cafe\u0301]', numbered: true, num: '2' },
        { raw: '[^z]', numbered: true, num: '1' },
        { raw: '[^long]', numbered: true, num: '3' },
        { raw: '[^empty]', numbered: true, num: '4' },
      ],
    );

    // Tooltips contain collapsed plain-text snippet, truncated long text, and label fallback when empty
    assert.equal(refs[0].getAttribute('title'), 'Zee note body');
    assert.equal(refs[1].getAttribute('title'), 'Accented second line');
    assert.equal(refs[2].getAttribute('title'), 'Zee note body');
    const longTitle = refs[3].getAttribute('title');
    assert.ok(longTitle.endsWith('…'), `expected truncated preview to end with …, got ${longTitle}`);
    assert.ok(longTitle.length <= 120, `expected truncated preview <= 120 chars, got ${longTitle.length}`);
    assert.equal(refs[4].getAttribute('title'), 'empty');

    // Definitions: unreferenced gets 5 (after referenced 1..4), first def in group gets separator class
    const defs = [...h.pmEl().querySelectorAll('pre.fwmd-note-def')];
    assert.equal(defs.length, 5);
    assert.deepEqual(
      defs.map((el) => ({
        num: el.getAttribute('data-note-num'),
        first: el.classList.contains('fwmd-note-def-first'),
      })),
      [
        { num: '5', first: true },
        { num: '2', first: false },
        { num: '1', first: false },
        { num: '3', first: false },
        { num: '4', first: false },
      ],
    );

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('undefined note_ref stays unnumbered and does not crash or jump on click', () => {
  const source = 'Broken ref and valid[^a].\n\n[^a]: valid note\n';
  const h = open(source);
  try {
    const { view } = h;
    // Insert an undefined note_ref node directly (parser leaves raw [^missing] as plain text)
    const refPos = 1 + 'Broken '.length;
    view.dispatch(
      view.state.tr.insert(refPos, fwmdSchema.nodes.note_ref.create({ raw: '[^missing]' })),
    );

    const refs = [...h.pmEl().querySelectorAll('span.fwmd-note-ref')];
    assert.equal(refs.length, 2);
    assert.equal(refs[0].textContent, '[^missing]');
    assert.equal(refs[0].classList.contains('fwmd-note-ref-numbered'), false);
    assert.equal(refs[0].getAttribute('data-note-num'), null);
    assert.equal(refs[0].getAttribute('title'), null);

    assert.equal(refs[1].textContent, '[^a]');
    assert.equal(refs[1].classList.contains('fwmd-note-ref-numbered'), true);
    assert.equal(refs[1].getAttribute('data-note-num'), '1');

    // Clicking undefined ref leaves selection where it is
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    refs[0].dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(view.state.selection.from, 1);

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('clicking a numbered note_ref moves caret into matching note_def body; modifier clicks do not jump', () => {
  const source = 'Alpha[^b] beta[^a].\n\n[^a]: Note A body\n\n[^b]: Note B body\n';

  for (const controls of ['fewer', 'more']) {
    const h = open(source, { controls });
    try {
      const { view } = h;
      const refs = [...h.pmEl().querySelectorAll('span.fwmd-note-ref.fwmd-note-ref-numbered')];
      assert.equal(refs.length, 2);

      // Ctrl/Meta/Shift/Alt clicks do not jump
      for (const mod of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
        refs[0].dispatchEvent(
          new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...mod }),
        );
        assert.equal(view.state.selection.from, 1, `${controls} mode modifier ${JSON.stringify(mod)} should not jump`);
      }

      // Plain click on [^b] (numbered 1) jumps to start of "Note B body"
      refs[0].dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      assert.equal(view.state.selection.$from.parent.type.name, 'note_def');
      assert.equal(view.state.selection.$from.parent.textContent, '[^b]: Note B body');
      assert.equal(view.state.selection.$from.parentOffset, '[^b]: '.length);

      // Plain click on [^a] (numbered 2) jumps to start of "Note A body"
      refs[1].dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      assert.equal(view.state.selection.$from.parent.type.name, 'note_def');
      assert.equal(view.state.selection.$from.parent.textContent, '[^a]: Note A body');
      assert.equal(view.state.selection.$from.parentOffset, '[^a]: '.length);

      assert.deepEqual(h.uncaughtErrors, []);
    } finally {
      h.destroy();
    }
  }
});

test('clicking a note_ref whose note_def is empty lands at end of [^label]:', () => {
  const source = 'Note[^empty].\n\n[^empty]:\n';
  const h = open(source);
  try {
    const ref = h.pmEl().querySelector('span.fwmd-note-ref.fwmd-note-ref-numbered');
    assert.ok(ref);
    ref.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(h.view.state.selection.$from.parent.type.name, 'note_def');
    assert.equal(h.view.state.selection.$from.parentOffset, '[^empty]:'.length);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('1-3-space-indented note_def is numbered, gets preview/separator class, and jumps into body', () => {
  const source = 'Hi[^a]\n\n  [^a]: indented def\n';
  const h = open(source);
  try {
    const ref = h.pmEl().querySelector('span.fwmd-note-ref');
    const def = h.pmEl().querySelector('pre.fwmd-note-def');
    assert.equal(ref.classList.contains('fwmd-note-ref-numbered'), true);
    assert.equal(ref.getAttribute('data-note-num'), '1');
    assert.equal(ref.getAttribute('title'), 'indented def');
    assert.equal(def.getAttribute('data-note-num'), '1');
    assert.equal(def.classList.contains('fwmd-note-def-first'), true);

    ref.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(h.view.state.selection.$from.parent.type.name, 'note_def');
    assert.equal(h.view.state.selection.$from.parentOffset, '  [^a]: '.length);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('click-to-jump focuses before dispatch when editable and scrolls nodeDOM in read-only mode', () => {
  const source = 'Hi[^a]\n\n[^a]: body\n';
  const h = open(source);
  try {
    const { view } = h;
    const order = [];
    const origFocus = view.focus.bind(view);
    const origDispatch = view.dispatch.bind(view);
    view.focus = () => {
      order.push('focus');
      return origFocus();
    };
    view.dispatch = (tr) => {
      if (tr.selectionSet) order.push('dispatch');
      return origDispatch(tr);
    };
    const ref = h.pmEl().querySelector('span.fwmd-note-ref.fwmd-note-ref-numbered');
    ref.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert.deepEqual(order, ['focus', 'dispatch']);

    // Read-only mode scrolls the target note_def element directly into view without calling focus
    order.length = 0;
    h.editor.setEditable(false);
    const defEl = h.pmEl().querySelector('pre.fwmd-note-def');
    const scrolled = [];
    defEl.scrollIntoView = (opts) => scrolled.push(opts);
    ref.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert.deepEqual(order, ['dispatch']);
    assert.deepEqual(scrolled, [{ block: 'nearest' }]);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('dynamic edits update sequential footnote numbering', () => {
  const source = 'First[^b] then[^a].\n\n[^a]: A\n\n[^b]: B\n';
  const h = open(source);
  try {
    const nums = () => [...h.pmEl().querySelectorAll('span.fwmd-note-ref')].map((el) => el.getAttribute('data-note-num'));
    assert.deepEqual(nums(), ['1', '2']);

    // Insert a ref to [^a] at the very start of the paragraph -> [^a] becomes 1, [^b] becomes 2
    h.view.dispatch(h.view.state.tr.insert(1, fwmdSchema.nodes.note_ref.create({ raw: '[^a]' })));
    assert.deepEqual(nums(), ['1', '2', '1']);
    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('attr_line (lost: true) and attr_space chips carry full raw title and expand when touched or selected', () => {
  const source = [
    'Bonjour {lang=fr}',
    '',
    '{.lost-on-note}',
    '[^1]: footnote',
    '',
    '{.trailing}',
    '',
  ].join('\n');

  const h = open(source);
  try {
    const { view } = h;
    const findPos = (name) => {
      let found = -1;
      view.state.doc.descendants((node, pos) => {
        if (found < 0 && node.type.name === name) found = pos;
      });
      return found;
    };

    const spacePos = findPos('attr_space');
    const attrLinePos = findPos('attr_line');
    assert.ok(spacePos >= 0, 'expected attr_space node in document');
    assert.ok(attrLinePos >= 0, 'expected attr_line node in document');

    const attrLineNode = view.state.doc.nodeAt(attrLinePos);
    assert.equal(attrLineNode.attrs.lost, true, 'expected lost: true on attr_line before note_def');

    // Place caret far from both chips (start of paragraph)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    const getSpaceEl = () => h.pmEl().querySelector('span.fwmd-attr-space');
    const getLineEl = () => h.pmEl().querySelector('pre.fwmd-attr-line');
    const allLineEls = () => [...h.pmEl().querySelectorAll('pre.fwmd-attr-line')];

    assert.equal(getSpaceEl().getAttribute('title'), ' {lang=fr}');
    assert.equal(getSpaceEl().classList.contains('fwmd-chip-expanded'), false);
    assert.equal(getLineEl().getAttribute('title'), '{.lost-on-note}');
    assert.equal(getLineEl().classList.contains('fwmd-chip-expanded'), false);
    assert.equal(allLineEls()[1].getAttribute('title'), '{.trailing}');
    assert.equal(allLineEls()[1].classList.contains('fwmd-chip-expanded'), false);

    // Adjoining caret immediately before attr_space expands it
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, spacePos)));
    assert.equal(getSpaceEl().classList.contains('fwmd-chip-expanded'), true);
    assert.equal(getLineEl().classList.contains('fwmd-chip-expanded'), false);

    // Adjoining caret immediately after attr_space keeps it expanded
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, spacePos + 1)));
    assert.equal(getSpaceEl().classList.contains('fwmd-chip-expanded'), true);

    // Moving caret away collapses attr_space
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
    assert.equal(getSpaceEl().classList.contains('fwmd-chip-expanded'), false);

    // Selecting attr_line (NodeSelection) expands it; moving away collapses it
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, attrLinePos)));
    assert.equal(getLineEl().classList.contains('fwmd-chip-expanded'), true);
    assert.equal(allLineEls()[1].classList.contains('fwmd-chip-expanded'), false);

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    assert.equal(getLineEl().classList.contains('fwmd-chip-expanded'), false);

    // Range selection spanning across attr_line expands it
    const noteDefInsidePos = attrLinePos + attrLineNode.nodeSize + 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, noteDefInsidePos)));
    assert.equal(getLineEl().classList.contains('fwmd-chip-expanded'), true);
    assert.equal(getSpaceEl().classList.contains('fwmd-chip-expanded'), true);

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});

test('round-trip serialization and toDOM clipboard text are byte-identical with quiet-source active', () => {
  const source = [
    'Text with note[^second] and another[^first] and space {lang=fr}',
    '',
    '{.lost-attr}',
    '[^first]: First body',
    '',
    '[^second]: Second body',
    '',
  ].join('\n');

  const h = open(source);
  try {
    const parsed = parseFwmd(source);
    assert.equal(parsed.ok, true);

    // Raw text content in DOM stays intact (CSS hides raw label visually only)
    const refs = [...h.pmEl().querySelectorAll('span.fwmd-note-ref')];
    assert.deepEqual(refs.map((el) => el.textContent), ['[^second]', '[^first]']);

    // toDOM produces clean unmodified markup without decoration attributes/classes
    const serializer = DOMSerializer.fromSchema(fwmdSchema);
    const frag = serializer.serializeFragment(h.view.state.doc.content);
    const div = h.document.createElement('div');
    div.appendChild(frag);
    assert.equal(div.querySelector('.fwmd-note-ref-numbered'), null);
    assert.equal(div.querySelector('.fwmd-note-def-first'), null);
    assert.equal(div.querySelector('.fwmd-chip-expanded'), null);
    assert.deepEqual(
      [...div.querySelectorAll('span.fwmd-note-ref')].map((el) => el.textContent),
      ['[^second]', '[^first]'],
    );

    // serializeFwmd is byte-identical regardless of numbering, chip expansion, or controls mode
    assert.equal(serializeFwmd(h.view.state.doc, parsed).markdown, source);
    h.pmEl().querySelector('span.fwmd-note-ref').dispatchEvent(
      new h.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
    );
    h.editor.setControls('more');
    h.editor.setControls('fewer');
    assert.equal(serializeFwmd(h.view.state.doc, parsed).markdown, source);
    assert.equal(h.text(), source);

    assert.deepEqual(h.uncaughtErrors, []);
  } finally {
    h.destroy();
  }
});
