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
    e.destroy();
  });

  const EXAMPLE = '```{.gloss}\n\\tx aa bb cc dd\n\\mb aa bb cc dd\n\\ge a b c d\n```\n';
  const gloss = (tx) => '```{.gloss}\n\\tx ' + tx + '\n```\n';

  test('dividing one morpheme and typing in another does not underline the ones between', async () => {
    const e = mount({}, EXAMPLE);
    const mb = e.editor.getText().indexOf('\\mb ') + 4;
    e.set({ severity: 'info', message: 'bb', from: mb + 3, to: mb + 5 });
    const first = e.cell('mb', 0);
    e.focus(first);
    e.type(first, 'a-a');
    const last = e.$('[data-fwmd-cell="mb"][data-word="3"]');
    e.focus(last);
    e.type(last, 'ddx');
    for (const text of e.marked()) assert.equal(text, 'mb 1 0');
    if (!e.marked().length) assert.equal(e.block(), true);
    e.click(e.$('[data-fwmd-cell="mb"][data-word="2"]'));
    await wait();
    assert.ok(e.asked.every((asked) => asked === 'bb'), JSON.stringify(e.asked));
    e.destroy();
  });

  test('new text that moves or replaces the word marks the block, never another word', () => {
    for (const [was, part, now] of [
      ['aa bb cc', 'bb', 'zz aa bb'],
      ['aa bb cc', 'bb', 'bb aa cc'],
      ['aa bb', 'bb', 'xx yy'],
      ['aa bb', 'bb', 'aa bbq bb'],
      ['aa bb cc', 'bb', 'aa cc'],
      ['aa bb', 'bb', 'aa yy zz'],
    ]) {
      const e = mount({}, gloss(was));
      e.set(e.on(part));
      e.editor.setText(gloss(now));
      assert.deepEqual(e.marked(), [], now);
      assert.equal(e.block(), true, now);
      e.destroy();
    }
  });

  test('a removed tier does not hand its finding to the next one', () => {
    const e = mount({}, "```{.gloss}\n\\tx aa\n\\lt 'one'\n\\ft 'two'\n```\n");
    e.set(e.on('one'));
    e.editor.setText("```{.gloss}\n\\tx aa\n\\ft 'two'\n```\n");
    assert.deepEqual(e.marked(), []);
    assert.equal(e.block(), true);
    e.destroy();
  });

  test('a finding that lost its place offers no fixes, narrow or wide', async () => {
    const e = mount({}, gloss('aa bb cc'));
    e.set(e.on('bb'));
    e.editor.setText(gloss('aa cc'));
    const cell = e.cell('tx', 1);
    e.click(cell);
    await wait();
    assert.deepEqual(e.asked, []);
    e.fire(cell, 'mousemove');
    await wait(320);
    assert.equal(e.$('.fwmd-tooltip-action'), null);
    e.destroy();
  });

  test('a finding on part of a cell keeps its own range after edits elsewhere and in it', async () => {
    const e = mount({}, "```{.gloss}\n\\tx aa bb\n\\ft 'teh quikc fox'\n```\n");
    e.set(e.on('teh'));
    const tx = e.cell('tx', 0);
    e.focus(tx);
    e.type(tx, 'aaaaaaaa');
    e.click(e.cell('free'));
    await wait();
    const free = e.cell('free');
    e.type(free, "'teeh quikc fox'");
    e.click(free);
    await wait();
    assert.deepEqual(e.asked, ['teh', 'teeh']);
    e.destroy();
  });

  test('two findings in one cell offer the fixes of both', async () => {
    const e = mount({}, "```{.gloss}\n\\tx aa\n\\ft 'teh quikc fox'\n```\n");
    e.set(e.on('teh'), e.on('quikc'));
    e.click(e.cell('free'));
    await wait();
    assert.deepEqual(e.asked, ['teh', 'quikc']);
    assert.equal(e.menu().querySelectorAll('button').length, 2);
    e.destroy();
  });

  test('a Ctrl+. menu closes when the text changes, in a cell and in ordinary text', async () => {
    for (const where of ['cell', 'text']) {
      const e = mount();
      e.set(where === 'cell' ? e.on('dos') : e.on('Before'));
      const target = where === 'cell' ? e.cell('tx', 1) : e.$('.fwmd-pm');
      e.focus(target);
      e.key(target, '.', { ctrlKey: true });
      await wait();
      assert.ok(e.menu(), where);
      const other = e.cell('tx', 0);
      e.focus(other);
      e.type(other, 'longer');
      assert.equal(e.menu(), null, where);
      e.destroy();
    }
  });

  test('hover over a cell also shows a finding on the block around the example', async () => {
    const e = mount({}, '::: {.x}\n```{.gloss}\n\\tx aa bb\n```\n:::\n');
    e.set({ severity: 'info', message: 'around', from: 0, to: e.editor.getText().length }, e.on('bb', 0, 'word'));
    e.fire(e.cell('tx', 1), 'mousemove');
    await wait(320);
    const shown = [...e.document.querySelectorAll('.fwmd-tooltip-diag span:first-child')].map((n) => n.textContent);
    assert.deepEqual(shown.sort(), ['around', 'word']);
    e.destroy();
  });

  test('a hover whose fixes arrive after the text changed closes, and the next hover opens', async () => {
    let reply;
    const e = mount({ getCodeActions: () => new Promise((resolve) => (reply = resolve)) });
    e.set(e.on('dos', 0, 'second'), e.on('wrod', 0, 'first'));
    const shown = () => {
      const tip = e.$('.fwmd-tooltip');
      return tip && !tip.hidden ? [...tip.querySelectorAll('.fwmd-tooltip-diag span:first-child')].map((n) => n.textContent) : [];
    };
    e.fire(e.cell('tx', 1), 'mousemove');
    await wait(320);
    e.$('.fwmd-tooltip-action').click();
    e.editor.setText(e.editor.getText().replace('translatoin', 'translation'));
    reply([{ title: 'Replace', edits: [] }]);
    await wait(20);
    assert.equal(e.menu(), null);
    assert.deepEqual(shown(), []);
    e.set(e.on('wrod', 0, 'first'));
    e.fire(e.cell('tx', 0), 'mousemove');
    await wait(320);
    assert.deepEqual(shown(), ['first']);
    e.destroy();
  });

  test('deleting the letters of a morpheme beside a joiner never leaves the mark on the joiner', async () => {
    const text = '```{.gloss}\n\\tx ab\n\\mb -x-b\n\\ge p\n```\n';
    const e = mount({}, text);
    const at = text.indexOf('-x-');
    e.set({ severity: 'info', message: 'x', from: at, to: at + 3 });
    e.editor.setText(text.replace('-x-b', '-b'));
    assert.deepEqual(e.marked(), []);
    assert.equal(e.block(), true);
    e.click(e.$('[data-fwmd-cell="mb"]'));
    await wait();
    assert.deepEqual(e.asked, []);
    e.destroy();
  });

  test('a mark covers the text it was reported for, edited in place, or else the block', { timeout: 120_000 }, () => {
    let seed = 7;
    const random = (n) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    let used = new Set();
    const spelling = () => {
      for (;;) {
        const w = Array.from({ length: 1 + random(3) }, () => 'ab'[random(2)]).join('') + (random(3) ? '' : 'c');
        if (!used.has(w)) return used.add(w), w;
      }
    };
    let ids = 0;
    const fresh = () => ({ id: ids++, text: spelling(), morphs: Array.from({ length: 1 + random(2) }, () => ({ id: ids++, text: spelling() })) });
    const build = (words) => {
      const pad = () => ' '.repeat(1 + random(2));
      const line = (of) => words.map(of).join(pad());
      return `\`\`\`{.gloss}\n\\tx ${line((w) => w.text)}\n\\mb ${line((w) => w.morphs.map((m) => m.text).join('-'))}\n\\ge ${line((w) => w.morphs.map(() => 'g').join('-'))}\n\`\`\`\n`;
    };
    const kept = { marked: 0, block: 0 };
    for (let run = 0; run < 200; run++) {
      used = new Set();
      let words = Array.from({ length: 3 + random(3) }, fresh);
      const e = mount({}, build(words));
      const word = words[random(words.length)];
      const tier = random(2) ? 'tx' : 'mb';
      const target = tier === 'tx' ? word : word.morphs[random(word.morphs.length)];
      const line = e.editor.getText().indexOf(`\\${tier} `);
      const at = line + e.editor.getText().slice(line).search(new RegExp(`(?<=[ -])${target.text}(?=[ \\n-])`));
      e.set({ severity: 'info', message: 'm', from: at, to: at + target.text.length });
      const all = () => words.flatMap((w) => (tier === 'tx' ? [w] : w.morphs));
      const trail = [build(words)];
      for (let step = 0; step < 6; step++) {
        const i = random(words.length);
        const op = random(7);
        if (op < 3) {
          // Typing in a cell: a letter in or out, or a mark that divides a morpheme.
          const kind = random(2) ? 'tx' : 'mb';
          const j = kind === 'tx' ? -1 : random(words[i].morphs.length);
          const piece = kind === 'tx' ? words[i] : words[i].morphs[j];
          const cell = e.$(`[data-fwmd-cell="${kind}"][data-word="${i}"][data-morph="${j}"]`);
          const shown = cell.textContent;
          const k = random(shown.length + 1);
          const typed =
            op === 1 && shown.length > 1 ? shown.slice(0, k) + shown.slice(k + 1) : shown.slice(0, k) + (op === 2 && kind === 'mb' ? '-' : 'xyz'[random(3)]) + shown.slice(k);
          const text = typed;
          if (!text || /^-|-$|--/.test(text) || used.has(text)) continue;
          used.add(text);
          e.focus(cell);
          e.type(cell, typed);
          cell.blur();
          // Draws the columns of a morpheme just divided.
          e.fire(e.$('.fwmd-gloss-raw-toggle'), 'click');
          e.fire(e.$('.fwmd-gloss-raw-toggle'), 'click');
          const parts = text.split('-');
          if (kind === 'tx') piece.text = text;
          else {
            piece.text = parts[0];
            words[i].morphs.splice(j + 1, 0, ...parts.slice(1).map((t) => ({ id: ids++, text: t, of: piece })));
          }
          trail.push(`type ${kind} ${i} ${j} ${typed}`);
        } else {
          if (op === 3) words.splice(i, 0, fresh());
          else if (op === 4 && words.length > 1) words.splice(i, 1);
          else if (op === 5) words.push(...words.splice(i, 1));
          else words[i] = { ...fresh(), id: words[i].id };
          const src = build(words);
          e.editor.setText(src);
          trail.push(src);
        }
        const now = all().filter((w) => w.id === target.id || w.of === target).map((w) => w.text).join('');
        const marked = [...e.document.querySelectorAll('[data-fwmd-cell].fwmd-diag-info')];
        const shown = marked.map((c) => c.textContent.replace(/-/g, '')).join('');
        kept[marked.length ? 'marked' : 'block']++;
        // A replaced word has new morphemes: the marked one is then no longer known, and only one cell may stand in.
        const replaced = tier === 'mb' && !all().some((w) => w.id === target.id);
        // Divided in place, the reported letters may be the first part alone or all of it.
        if (marked.length && !replaced) assert.ok([now, target.text].includes(shown), JSON.stringify([shown, now, trail]));
        if (marked.length && replaced) assert.equal(marked.length, 1, JSON.stringify(trail));
      }
      e.destroy();
    }
    assert.ok(kept.marked > 100 && kept.block > 100, JSON.stringify(kept));
  });

  test('a morpheme whose letters are also in the one before it is told from it', () => {
    const e = mount({}, '```{.gloss}\n\\tx babcbc\n\\mb babc-bc\n\\ge a-b\n```\n');
    const at = e.editor.getText().indexOf('babc-');
    e.set({ severity: 'info', message: 'first', from: at, to: at + 4 });
    assert.deepEqual(e.marked(), ['mb 0 0']);
    e.destroy();
  });

  test('findings sent again leave the example untouched', async () => {
    const e = mount();
    const found = e.on('wrod', 1, 'first');
    e.set(found);
    const writes = [];
    const observer = new e.window.MutationObserver((records) => writes.push(...records));
    observer.observe(e.$('.fwmd-gloss'), { subtree: true, childList: true, attributes: true, characterData: true });
    e.set({ ...found });
    await Promise.resolve();
    writes.push(...observer.takeRecords());
    observer.disconnect();
    assert.deepEqual(writes.map((r) => `${r.type} ${r.target.className}`), []);
    assert.deepEqual(e.marked(), ['tx 2 -1']);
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
