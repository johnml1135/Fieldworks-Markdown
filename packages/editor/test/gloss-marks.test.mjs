// Findings in an interlinear example mark the cell they are about. test/geometry.test.mjs does real clicks.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { mountTestEditor } from './_dom-harness.mjs';

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const TEXT = [
  'Before.',
  '',
  '```{.gloss}',
  '\\tx wrod  dos  wrod',
  '\\mb wr-od dos  wrod',
  '\\ge a-b   c    d',
  "\\ft 'A long free translatoin here.'",
  '```',
  '',
].join('\n');

function mount(overrides = {}, text = TEXT) {
  const asked = [];
  const hovered = [];
  const t = mountTestEditor(text, {
    toolbar: 'none',
    getCodeActions: (from, to) => {
      asked.push(t.editor.getText().slice(from, to));
      return [{ title: 'Replace', edits: [{ from, to, insert: 'word' }] }];
    },
    getHover: (at) => {
      hovered.push(at);
      return null;
    },
    ...overrides,
  });
  const { window, document } = t;
  const $ = (s) => document.querySelector(s);
  const cell = (kind, word = 0, morph = kind === 'tx' || kind === 'free' ? -1 : 0, free = kind === 'free' ? 0 : -1) =>
    $(`[data-fwmd-cell="${kind}"][data-word="${kind === 'free' ? -1 : word}"][data-morph="${morph}"][data-free="${free}"]`);
  /** A finding over the `nth` occurrence of `part` at or after `after`. */
  const on = (part, nth = 0, message = part) => {
    const src = t.editor.getText();
    let at = -1;
    for (let i = 0; i <= nth; i++) at = src.indexOf(part, at + 1);
    return { severity: 'info', message, from: at, to: at + part.length };
  };
  const set = (...d) => t.editor.setDiagnostics(d);
  const marked = () =>
    [...document.querySelectorAll('[data-fwmd-cell].fwmd-diag-info')].map((e) =>
      [e.dataset.fwmdCell, e.dataset.word, e.dataset.morph].join(' '),
    );
  const block = () => $('.fwmd-gloss').matches('.fwmd-diag-info, [data-fwmd-diag="info"]');
  const fire = (el, type, init = {}) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, ...init });
    el.dispatchEvent(event);
    return event;
  };
  // jsdom gives no focus to an editable element without a tabindex.
  const focus = (el) => {
    el.tabIndex = 0;
    el.focus();
  };
  const click = (el, init = {}) => {
    focus(el);
    fire(el, 'mousedown', init);
    fire(el, 'mouseup', init);
    fire(el, 'click', init);
  };
  const key = (el, name, init = {}) => {
    const event = new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(event);
    return event;
  };
  const type = (el, value) => {
    el.textContent = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const menu = () => {
    const el = $('.fwmd-quickfix-popover');
    return el && !el.hidden ? el : null;
  };
  return { ...t, asked, hovered, cell, on, set, marked, block, fire, focus, click, key, type, menu, $ };
}

describe('findings in an interlinear example', () => {
  test('a finding inside one cell marks that cell, in every kind of tier', () => {
    const e = mount();
    e.set(e.on('wrod', 1));
    assert.deepEqual(e.marked(), ['tx 2 -1']);
    assert.equal(e.block(), false);
    const od = e.editor.getText().indexOf('wr-od') + 3;
    e.set({ severity: 'info', message: 'od', from: od, to: od + 2 });
    assert.deepEqual(e.marked(), ['mb 0 1']);
    const b = e.editor.getText().indexOf('a-b') + 2;
    e.set({ severity: 'info', message: 'b', from: b, to: b + 1 });
    assert.deepEqual(e.marked(), ['ge 0 1']);
    e.set(e.on('translatoin'));
    assert.deepEqual(e.marked(), ['free -1 -1']);
    e.set();
    assert.deepEqual(e.marked(), []);
    assert.equal(e.block(), false);
    e.destroy();
  });

  test('several cells of one tier are each marked; anything wider marks the block', () => {
    const e = mount();
    e.set(e.on('wrod  dos'));
    assert.deepEqual(e.marked(), ['tx 0 -1', 'tx 1 -1']);
    assert.equal(e.block(), false);
    for (const part of ['dos  wrod\n\\mb wr', '```{.gloss}', '\\tx ', TEXT.slice(TEXT.indexOf('```'), TEXT.lastIndexOf('```') + 3)]) {
      e.set(e.on(part));
      assert.deepEqual(e.marked(), [], part);
      assert.equal(e.block(), true, part);
    }
    e.destroy();
  });

  test('in a quote, a list and a CRLF file the same cell is marked', () => {
    for (const text of [
      TEXT.replace(/^(```|\\)/gm, '> $1'),
      TEXT.replace(/^```\{/m, '- ```{').replace(/^(\\|```$)/gm, '  $1'),
      TEXT.replace(/\n/g, '\r\n'),
    ]) {
      const e = mount({}, text);
      e.set(e.on('dos'));
      assert.deepEqual(e.marked(), ['tx 1 -1'], text);
      e.destroy();
    }
  });

  test('source view falls back to the block, and the grid marks the cell again', () => {
    const e = mount();
    e.set(e.on('dos'));
    e.fire(e.$('.fwmd-gloss-raw-toggle'), 'click');
    assert.equal(e.block(), true);
    e.fire(e.$('.fwmd-gloss-raw-toggle'), 'click');
    assert.equal(e.block(), false);
    assert.deepEqual(e.marked(), ['tx 1 -1']);
    e.destroy();
  });

  test('marks stay with their word through typing, a redraw and undo, without redrawing the cell', () => {
    const e = mount();
    e.set(e.on('wrod', 1), e.on('dos'));
    const typing = e.cell('tx', 0);
    e.focus(typing);
    e.type(typing, 'longerword');
    assert.equal(e.cell('tx', 0), typing, 'the cell being typed in is not drawn again');
    assert.equal(e.document.activeElement, typing);
    assert.deepEqual(e.marked(), ['tx 1 -1', 'tx 2 -1']);
    e.key(e.$('.fwmd-pm'), 'z', { ctrlKey: true });
    assert.match(e.editor.getText(), /\\tx wrod  dos/);
    assert.deepEqual(e.marked(), ['tx 1 -1', 'tx 2 -1']);
    assert.equal(e.block(), false);
    // A morpheme divided in one word moves the later ones along its tier.
    e.set(e.on('dos', 1));
    const mb = e.cell('mb', 0, 1);
    e.focus(mb);
    e.type(mb, 'od-x');
    assert.deepEqual(e.marked(), ['mb 1 0']);
    e.destroy();
  });

  test('words added or removed before the marked one do not move the mark to another word', () => {
    const e = mount({}, '```{.gloss}\n\\tx aa bb cc\n```\n');
    e.set(e.on('bb'));
    const at = () => e.editor.getText().indexOf('aa');
    e.editor.applyEdits([{ from: at(), to: at(), insert: 'zz ' }]);
    assert.deepEqual(e.marked(), ['tx 2 -1']);
    e.editor.applyEdits([{ from: e.editor.getText().indexOf('zz'), to: at() + 3, insert: '' }]);
    assert.deepEqual(e.marked(), ['tx 0 -1']);
    // With the marked word gone the finding is not dropped: it marks the block until the host sends again.
    e.editor.applyEdits([{ from: e.editor.getText().indexOf('bb'), to: e.editor.getText().indexOf('cc'), insert: '' }]);
    assert.deepEqual(e.marked(), []);
    assert.equal(e.block(), true);
    e.destroy();
  });

  test('a suppressed source still marks nothing in an example', () => {
    const e = mount({ ignoreDiagnosticSourcesInVernacular: ['cSpell'] });
    e.set({ ...e.on('dos'), source: 'cSpell' });
    assert.deepEqual(e.marked(), []);
    assert.equal(e.block(), false);
    e.destroy();
  });

  test('a click in a marked cell offers its fixes, keeps the keyboard there, and typing or Escape closes them', async () => {
    const e = mount();
    e.set(e.on('wrod', 1), e.on('dos'));
    const dos = e.cell('tx', 1);
    e.click(dos);
    await wait();
    assert.deepEqual(e.asked, ['dos']);
    assert.ok(e.menu());
    assert.equal(e.document.activeElement, dos);
    assert.equal(e.key(dos, 'Escape').defaultPrevented, true);
    assert.equal(e.menu(), null);
    assert.equal(e.document.activeElement, dos, 'Escape keeps the keyboard in the cell');
    e.click(dos);
    await wait();
    e.type(dos, 'dosx');
    assert.equal(e.menu(), null);
    e.destroy();
  });

  test('no menu for an unmarked cell, a block finding, a drag, a double-click or a modifier', async () => {
    const e = mount();
    e.set(e.on('dos'));
    for (const [el, init] of [
      [e.cell('tx', 0), {}],
      [e.cell('tx', 1), { detail: 2 }],
      [e.cell('tx', 1), { shiftKey: true }],
      [e.cell('tx', 1), { ctrlKey: true }],
    ]) {
      e.click(el, init);
      await wait();
    }
    const dos = e.cell('tx', 1);
    e.fire(dos, 'mousedown', { clientX: 1, clientY: 1 });
    e.fire(dos, 'click', { clientX: 30, clientY: 1 });
    await wait();
    e.set(e.on('\\tx '));
    e.click(dos);
    await wait();
    assert.deepEqual(e.asked, []);
    e.destroy();
  });

  test('right-click where asked for, and Ctrl+. or Cmd+. in a marked cell', async () => {
    const off = mount();
    off.set(off.on('dos'));
    assert.equal(off.fire(off.cell('tx', 1), 'contextmenu', { button: 2 }).defaultPrevented, false);
    off.destroy();

    const e = mount({ quickFixOnContextMenu: true });
    e.set(e.on('dos'), e.on('wrod', 1));
    assert.equal(e.fire(e.cell('tx', 1), 'contextmenu', { button: 2 }).defaultPrevented, true);
    await wait();
    assert.ok(e.menu());
    for (const [kind, init] of [[2, { ctrlKey: true }], [1, { metaKey: true }]]) {
      e.document.body.dispatchEvent(new e.window.MouseEvent('mousedown', { bubbles: true }));
      const cell = e.cell('tx', kind);
      e.focus(cell);
      assert.equal(e.key(cell, '.', init).defaultPrevented, true);
      await wait();
      assert.equal(e.asked.at(-1), kind === 2 ? 'wrod' : 'dos');
      assert.ok(e.menu());
      e.key(cell, 'Escape');
      assert.equal(e.document.activeElement, cell);
    }
    e.destroy();
  });

  test('a fix changes only that cell', async () => {
    for (const text of [TEXT, TEXT.replace(/\n/g, '\r\n')]) {
      const e = mount({}, text);
      // The findings were made before the text above grew.
      e.set(e.on('dos'));
      e.editor.applyEdits([{ from: 0, to: 0, insert: 'Now ' }]);
      e.set(e.on('dos'));
      const before = e.editor.getText();
      e.click(e.cell('tx', 1));
      await wait();
      e.fire(e.menu().querySelector('button'), 'click');
      assert.equal(e.editor.getText(), before.replace('dos', 'word'));
      e.destroy();
    }
  });

  test('hover shows the finding of the cell under the pointer, not of the whole example', async () => {
    const e = mount();
    e.set(e.on('wrod', 0, 'first'), e.on('dos', 0, 'second'));
    const hover = async (el) => {
      e.fire(el, 'mousemove');
      await wait(320);
      const tip = e.$('.fwmd-tooltip');
      return tip && !tip.hidden ? [...tip.querySelectorAll('.fwmd-tooltip-diag span:first-child')].map((s) => s.textContent) : [];
    };
    assert.deepEqual(await hover(e.cell('tx', 1)), ['second']);
    assert.deepEqual(await hover(e.cell('tx', 0)), ['first']);
    assert.deepEqual(await hover(e.cell('tx', 2)), []);
    const src = e.editor.getText();
    assert.deepEqual(e.hovered.slice(0, 2), [src.indexOf('dos'), src.indexOf('wrod')]);
    e.destroy();
  });
});
