// Issue #178 (rows 1 & 2): adjacent identical links must not coalesce, and empty links/spans must survive edits.
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { redo, undo } from 'prosemirror-history';
import { NodeSelection, AllSelection, TextSelection } from 'prosemirror-state';

import { parseFwmd, serializeFwmd, setLink } from '../dist/index.js';
import { setLinkWithText } from '../dist/commands.js';
import { open } from './_operate.mjs';

const event = (view, name) => new view.dom.ownerDocument.defaultView.Event(name);
const all = (view) => view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
const copy = (view) => view.serializeForClipboard(view.state.selection.content()).dom.innerHTML;

function linkNodes(doc) {
  const out = [];
  doc.descendants((node) => {
    if (!node.isText) return true;
    const link = node.marks.find((m) => m.type.name === 'link');
    if (link) out.push({ text: node.text, href: link.attrs.href, run: link.attrs.run });
    return true;
  });
  return out;
}

function linkAnchorCount(view) {
  return view.dom.querySelectorAll('a[href]').length;
}

function rawInlineAtoms(doc) {
  const out = [];
  doc.descendants((node) => {
    if (node.type.name === 'raw_html_inline') {
      out.push({ raw: node.attrs.raw, marks: node.marks.map((m) => m.type.name) });
    }
  });
  return out;
}

function editBlockEnd(src, insert = '!') {
  const parsed = parseFwmd(src);
  assert.ok(parsed.ok);
  let pos = -1;
  parsed.doc.descendants((node, p) => {
    if (pos < 0 && node.isTextblock) {
      pos = p + 1 + node.content.size;
      return false;
    }
    return true;
  });
  assert.ok(pos >= 0);
  const h = open(src);
  try {
    h.view.dispatch(h.view.state.tr.insertText(insert, pos));
    return { text: h.text(), rewrites: h.rewrites, doc: h.view.state.doc, links: linkAnchorCount(h.view) };
  } finally {
    h.destroy();
  }
}

describe('issue #178 row 1: adjacent matching links stay separate', () => {
  const cases = [
    ['<http://a><http://a> end', '<http://a><http://a> end!', 2],
    ['<http://a><http://a><http://a> end', '<http://a><http://a><http://a> end!', 3],
    ['<a@b.org><a@b.org> end', '[a@b.org](mailto:a@b.org)[a@b.org](mailto:a@b.org) end!', 2],
    ['[a](u)[b](u) end', '[a](u)[b](u) end!', 2],
    ['[http://a](http://a)<http://a> end', '<http://a><http://a> end!', 2],
    ['[a](http://a)<http://a> end', '[a](http://a)<http://a> end!', 2],
    ['[a](u){.x}[b](u){.x} end', '[a](u){.x}[b](u){.x} end!', 2],
    ['[a *b*](u)[c](u) end', '[a *b*](u)[c](u) end!', 2],
    ['*[a](u)[b](u)* end', '*[a](u)[b](u)* end!', 2],
    ['[[a](u)[b](u)]{.v} end', '[[a](u)[b](u)]{.v} end!', 2],
  ];

  for (const [src, expected, count] of cases) {
    test(`round-trips on edit: ${src}`, () => {
      const a = parseFwmd(src);
      const b = parseFwmd(src);
      assert.ok(a.ok && b.ok);
      assert.ok(a.doc.eq(b.doc), 'parseFwmd is deterministic');

      const res = editBlockEnd(src);
      assert.deepEqual(res.rewrites, []);
      assert.equal(res.text, expected);
      assert.equal(res.links, count);

      const reparsed = parseFwmd(res.text);
      assert.ok(reparsed.ok);
      assert.equal(new Set(linkNodes(reparsed.doc).map((l) => l.run)).size, Math.min(count, 3));
    });
  }

  test('changing link 1 href in <http://a><http://a> leaves link 2 separate and quiet', () => {
    const h = open('<http://a><http://a> end');
    try {
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, 3)));
      setLink('http://b')(h.view.state, h.view.dispatch, h.view);
      assert.deepEqual(h.rewrites, []);
      assert.equal(linkAnchorCount(h.view), 2);
      assert.equal(h.text(), '[http://a](http://b)<http://a> end');

      undo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), '<http://a><http://a> end');
      redo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), '[http://a](http://b)<http://a> end');
    } finally {
      h.destroy();
    }
  });

  test('deleting the middle link in a chain of 3 keeps the outer 2 separate', () => {
    const h = open('<http://a><http://a><http://a> end');
    try {
      const len = 'http://a'.length;
      h.view.dispatch(h.view.state.tr.delete(1 + len, 1 + 2 * len));
      assert.deepEqual(h.rewrites, []);
      assert.equal(linkAnchorCount(h.view), 2);
      assert.equal(h.text(), '<http://a><http://a> end');

      undo(h.view.state, h.view.dispatch);
      assert.equal(h.text(), '<http://a><http://a><http://a> end');
    } finally {
      h.destroy();
    }
  });

  test('typing inside link 1 stays in link 1; typing between links creates unmarked text', () => {
    const h = open('<http://a><http://a> end');
    try {
      const len = 'http://a'.length;
      h.view.dispatch(h.view.state.tr.insertText('X', 3));
      assert.equal(h.text(), '[htXtp://a](http://a)<http://a> end');
      assert.equal(linkAnchorCount(h.view), 2);

      // Insert a space right between the two links (after the first link's new length).
      h.view.dispatch(h.view.state.tr.insertText(' ', 1 + len + 1));
      assert.equal(h.text(), '[htXtp://a](http://a) <http://a> end');
      assert.equal(linkAnchorCount(h.view), 2);
      assert.deepEqual(h.rewrites, []);
    } finally {
      h.destroy();
    }
  });

  test('selecting across both links and running setLink merges them intentionally', () => {
    const h = open('<http://a><http://a> end');
    try {
      const len = 'http://a'.length;
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, 1, 1 + 2 * len)));
      setLink('http://a')(h.view.state, h.view.dispatch, h.view);
      assert.deepEqual(h.rewrites, []);
      assert.equal(linkAnchorCount(h.view), 1);
      assert.equal(h.text(), '[http://ahttp://a](http://a) end');
    } finally {
      h.destroy();
    }
  });

  test('link preview bubble Edit and Remove target only the selected sibling link', () => {
    const h = open('<http://a><http://a> end');
    try {
      const { view } = h;
      const preview = () => h.document.querySelector('.fwmd-link-preview');
      const len = 'http://a'.length;
      assert.equal(view.dom.querySelectorAll('a[href]').length, 2);

      // Place caret inside link 2 and edit via two-field link command (Edit button).
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + len + 3)));
      assert.equal(preview().hidden, false);
      h.clickButton(preview().querySelector('.fwmd-link-preview-edit'));
      const pop = h.document.querySelector('.fwmd-link-popover');
      assert.ok(pop);
      assert.equal(pop.querySelector('.fwmd-link-text-input').value, 'http://a');
      assert.equal(pop.querySelector('.fwmd-link-input').value, 'http://a');
      h.pressKey(pop.querySelector('.fwmd-link-input'), 'Escape');

      // setLinkWithText inside link 2 changes only link 2.
      setLinkWithText('two', 'http://b')(view.state, view.dispatch, view);
      assert.equal(h.editor.getText(), '<http://a>[two](http://b) end');
      assert.equal(view.dom.querySelectorAll('a[href]').length, 2);

      // Reset via undo, move caret to link 1 then link 2, and verify Remove acts only on link 2.
      undo(view.state, view.dispatch);
      assert.equal(h.editor.getText(), '<http://a><http://a> end');
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + len + 3)));
      assert.equal(preview().hidden, false);
      h.clickButton(preview().querySelector('.fwmd-link-preview-remove'));
      assert.equal(h.editor.getText(), '<http://a>http://a end');
      assert.equal(view.dom.querySelectorAll('a[href]').length, 1);
      assert.deepEqual(h.uncaughtErrors, []);
    } finally {
      h.destroy();
    }
  });

  test('same-window copy/paste preserves data-fwmd-run; cross-window paste ignores it', () => {
    let html = '';
    const src = open('<http://a><http://a> end');
    try {
      all(src.view);
      html = copy(src.view);
      assert.ok(html.includes('data-fwmd-run="1"'), html);
    } finally {
      src.destroy();
    }

    const sameWindow = open('');
    try {
      all(sameWindow.view);
      sameWindow.view.pasteHTML(html, event(sameWindow.view, 'paste'));
      assert.equal(linkAnchorCount(sameWindow.view), 2);
      assert.equal(sameWindow.text(), '<http://a><http://a> end');
      assert.deepEqual(sameWindow.rewrites, []);
    } finally {
      sameWindow.destroy();
    }

    // Strip data-fwmd-own to simulate external/cross-window HTML.
    const externalHtml = html.replace(/\s*data-fwmd-own="[^"]*"/g, '');
    const crossWindow = open('');
    try {
      all(crossWindow.view);
      crossWindow.view.pasteHTML(externalHtml, event(crossWindow.view, 'paste'));
      assert.equal(linkAnchorCount(crossWindow.view), 1);
      assert.equal(crossWindow.text(), '[http://ahttp://a](http://a) end');
    } finally {
      crossWindow.destroy();
    }
  });
});

describe('issue #178 row 2: empty links and empty spans are preserved', () => {
  const cases = [
    ['a [](u) b []{.v} c', 'a [](u) b []{.v} c!'],
    ['a [](u "title") b [](u){.x} c', 'a [](u "title") b [](u){.x} c!'],
    ['a [](<u v>) b []{#id .v lang=ta} c', 'a [](<u v>) b []{#id .v lang=ta} c!'],
    ['a [](){} b []{} c', 'a [](){} b \\[\\]{} c!'],
    ['a [[]{.a}]{.b} c', 'a [[]{.a}]{.b} c!'],
    ['a [[](u)]{.v} c', 'a [[](u)]{.v} c!'],
    ['a [a](u)[](u) c', 'a [a](u)[](u) c!'],
    ['a [](u)[a](u) c', 'a [](u)[a](u) c!'],
    ['a [](u)[](u) c', 'a [](u)[](u) c!'],
    ['a [](u){.a}{.b} c', 'a [](u){.a}{.b} c!'],
    ['a []{.a}{.b} c', 'a []{.a}{.b} c!'],
    ['a [][ref] c\n\n[ref]: http://r', 'a [][ref] c!\n\n[ref]: http://r'],
    ['a [][ref]{.x} c\n\n[ref]: http://r', 'a [][ref]{.x} c!\n\n[ref]: http://r'],
    ['[](u)', '[](u)!'],
    ['[]{.v}', '[]{.v}!'],
    ['# h [](u) []{.v}', '# h [](u) []{.v}!'],
    ['> a [](u\n> "t") c', '> a [](u\n> "t") c!'],
    ['- a [](u\n  "t") c', '- a [](u\n  "t") c!'],
    ['| a [](u) b |\n| --- |\n| [](<a\\|b>) |', '| a [](u) b! |\n| --- |\n| [](<a\\|b>) |'],
    ['| a []{k="x\\|y"} b |\n| --- |\n| c |', '| a []{k="x\\|y"} b! |\n| --- |\n| c |'],
  ];

  for (const [src, expected] of cases) {
    test(`round-trips on edit: ${JSON.stringify(src)}`, () => {
      // Untouched save stays byte-identical.
      const untouched = parseFwmd(src);
      assert.ok(untouched.ok);
      assert.equal(serializeFwmd(untouched.doc, untouched).markdown, src);

      const res = editBlockEnd(src);
      assert.deepEqual(res.rewrites, []);
      assert.equal(res.text, expected);
    });
  }

  test('Backspace deletes selected [](u) and []{.v} atoms in one press and Undo restores them', () => {
    for (const [src, target, expected] of [
      ['a [](u) b', '[](u)', 'a  b'],
      ['a []{.v} b', '[]{.v}', 'a  b'],
    ]) {
      const h = open(src);
      try {
        let atomPos = -1;
        h.view.state.doc.descendants((node, pos) => {
          if (atomPos < 0 && node.type.name === 'raw_html_inline' && node.attrs.raw === target) atomPos = pos;
        });
        assert.ok(atomPos >= 0, `atom ${target} missing`);
        h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, atomPos)));
        h.pressKey(h.pmEl(), 'Backspace');
        assert.equal(h.text(), expected);
        undo(h.view.state, h.view.dispatch);
        assert.equal(h.text(), src);
      } finally {
        h.destroy();
      }
    }
  });

  test('same-window copy/paste preserves atoms; cross-window HTML posing as raw_html_inline is escaped', () => {
    let html = '';
    const src = open('a [](u) b []{.v} c');
    try {
      all(src.view);
      html = copy(src.view);
      assert.ok(html.includes('fwmd-raw-html-inline'), html);
    } finally {
      src.destroy();
    }

    const sameWindow = open('');
    try {
      all(sameWindow.view);
      sameWindow.view.pasteHTML(html, event(sameWindow.view, 'paste'));
      assert.equal(sameWindow.text(), 'a [](u) b []{.v} c');
      assert.deepEqual(
        rawInlineAtoms(sameWindow.view.state.doc).map((a) => a.raw),
        ['[](u)', '[]{.v}'],
      );
    } finally {
      sameWindow.destroy();
    }

    const hostile = open('');
    try {
      all(hostile.view);
      hostile.view.pasteHTML(
        '<span class="fwmd-raw-html-inline">[](javascript:alert(1))</span>',
        event(hostile.view, 'paste'),
      );
      assert.deepEqual(rawInlineAtoms(hostile.view.state.doc), []);
      assert.equal(hostile.text(), '\\[\\](javascript:alert(1))');
    } finally {
      hostile.destroy();
    }
  });

  test('source map maps [](u) and []{.v} to their exact source byte ranges', () => {
    const src = 'a [](u) b []{.v} c';
    const parsed = parseFwmd(src);
    assert.ok(parsed.ok);
    const ranges = [];
    parsed.doc.descendants((node, pos) => {
      if (node.type.name === 'raw_html_inline') {
        const { from, to } = parsed.sourceMap.pmRangeToMd(pos, pos + node.nodeSize);
        ranges.push({ raw: node.attrs.raw, slice: src.slice(from, to), from, to });
      }
    });
    assert.deepEqual(
      ranges.map((r) => [r.raw, r.slice]),
      [
        ['[](u)', '[](u)'],
        ['[]{.v}', '[]{.v}'],
      ],
    );
  });

  test('paragraph containing only [](u) between two bullet lists is not treated as blank', () => {
    const src = '- one\n\n[](u)\n\n- two\n';
    const h = open(src);
    try {
      h.view.dispatch(h.view.state.tr.insertText('!', 4));
      assert.ok(!h.text().includes('<!-- -->'), h.text());
      assert.ok(h.text().includes('[](u)'), h.text());
      assert.deepEqual(h.rewrites, []);
    } finally {
      h.destroy();
    }
  });

  test('parseFwmd({ positions: false }) keeps the empty links and spans the default keeps', () => {
    for (const src of ['a [](u) b', 'a [](u){.a}{.b} b', 'a [][ref] b\n\n[ref]: u', 'a []{.v} b']) {
      const read = (options) => rawInlineAtoms(parseFwmd(src, undefined, options).doc).map((a) => a.raw);
      assert.equal(read().length, 1, src);
      assert.deepEqual(read({ positions: false }), read(), src);
    }
  });

  test('inline HTML, a link or a span over two lines in an underlined heading stays in the heading', () => {
    for (const inline of [
      '[](u\n"t")', '[]{k="x\ny"}', '<!--x\ny-->', '<span\nclass="q"></span>',
      '[b](u "t\nu")', '![b](i.png "t\nu")', '![b\nd](i.png)', '[b]{k="x\ny"}',
    ]) {
      const { text, rewrites, doc } = editBlockEnd(`a ${inline} c\n===\n`);
      assert.equal(text, `# a ${inline.replace('\n', ' ')} c!\n`, inline);
      assert.equal(doc.childCount, 1, inline);
      assert.deepEqual(rewrites, [], inline);
    }
  });

  test('parseFwmd({ positions: false }) never emits an empty raw_html_inline atom', () => {
    const parsed = parseFwmd('a [](u) b []{.v} c', undefined, { positions: false });
    assert.ok(parsed.ok);
    for (const atom of rawInlineAtoms(parsed.doc)) {
      assert.ok(atom.raw.length > 0, 'atom raw must be non-empty');
    }
  });
});
