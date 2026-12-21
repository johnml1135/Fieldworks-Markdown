import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { baseKeymap, chainCommands } from 'prosemirror-commands';
import { redo, undo } from 'prosemirror-history';
import { DOMParser, DOMSerializer, Slice } from 'prosemirror-model';
import { splitListItem } from 'prosemirror-schema-list';
import { TextSelection } from 'prosemirror-state';
import { JSDOM } from 'jsdom';

import {
  createFwmdEditorState,
  fwmdSchema,
  serializeFwmd,
  setHeading,
  setLink,
  setParagraph,
  removeLink,
  toggleBold,
  toggleBulletList,
  toggleCode,
  toggleOrderedList,
  toggleWritingSystem,
} from '../dist/index.js';
import { keepPastedAttrs } from '../dist/plugins/keep-attrs.js';
import { getActiveWritingSystemFromState, wsDecorationsPluginKey } from '../dist/plugins/ws-decorations.js';
import { html, parse } from './_fwmd-html.mjs';

const enter = chainCommands(splitListItem(fwmdSchema.nodes.list_item), baseKeymap.Enter);

/** An editor on `source`; `at('word', n)` is the position n characters into that word. */
function edit(source) {
  const parsed = parse(source);
  let state = createFwmdEditorState(parsed.doc);
  const editor = {
    get state() {
      return state;
    },
    at(word, offset = 0) {
      let found = -1;
      state.doc.descendants((node, pos) => {
        if (found < 0 && node.isText && node.text.includes(word)) found = pos + node.text.indexOf(word) + offset;
      });
      assert.ok(found >= 0, `${word} not in the document`);
      return found;
    },
    select(from, to = from) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
      return editor;
    },
    selectWord(word) {
      return editor.select(editor.at(word), editor.at(word, word.length));
    },
    run(command) {
      assert.ok(command(state, (tr) => (state = state.apply(tr))), 'the command did not apply');
      return editor;
    },
    dispatch(tr) {
      state = state.apply(tr);
      return editor;
    },
    text: () => serializeFwmd(state.doc, parsed).markdown,
  };
  return editor;
}

function renders(editor, expected) {
  assert.equal(html(editor.text()), html(expected), editor.text());
}

describe('splitting', () => {
  test('both halves of a paragraph keep its attributes, and the id stays on the first', () => {
    const e = edit('one two {#p lang=ar .k}\n');
    e.select(e.at('two')).run(enter);
    renders(e, 'one {#p lang=ar .k}\n\ntwo {lang=ar .k}\n');
  });

  test('Enter at the end of a paragraph starts a plain one', () => {
    const e = edit('one {lang=ar}\n');
    e.select(e.at('one', 3)).run(enter);
    e.dispatch(e.state.tr.insertText('new'));
    renders(e, 'one {lang=ar}\n\nnew\n');
  });

  test('Enter at the start leaves the attributes with the text', () => {
    const e = edit('one {#p lang=ar}\n');
    e.select(e.at('one')).run(enter);
    assert.equal(e.text(), '\n\none {#p lang=ar}\n');
  });

  test('both halves of a bold run and of a list item keep their attributes', () => {
    const e = edit('**one two**{lang=ar}\n');
    e.select(e.at('two')).run(enter);
    renders(e, '**one**{lang=ar}\n\n**two**{lang=ar}\n');
    const list = edit('- one two {lang=ar}\n');
    list.select(list.at('two')).run(enter);
    renders(list, '- one {lang=ar}\n- two {lang=ar}\n');
  });
});

describe('joining', () => {
  const backspace = baseKeymap.Backspace;
  const joinAt = (e, word) => e.select(e.at(word)).run((s, d) => backspace(s, d, { endOfTextblock: () => true }));

  test('a paragraph joined to a plain one takes its attributes on a span', () => {
    const e = edit('one\n\ntwo {lang=ar .k}\n');
    joinAt(e, 'two');
    renders(e, 'one[two]{.k lang=ar}\n');
  });

  test('a plain paragraph joined to a marked one does not take its language', () => {
    const e = edit('one {lang=ar}\n\ntwo\n');
    joinAt(e, 'two');
    renders(e, '[one]{lang=ar}two\n');
  });

  test('two languages stay on their own words; what both share stays on the block', () => {
    const e = edit('one {lang=ar .k}\n\ntwo {lang=he .k}\n');
    joinAt(e, 'two');
    renders(e, '[one]{lang=ar}[two]{lang=he} {.k}\n');
  });

  test('a span inside a joined paragraph stays inside its language', () => {
    const e = edit('one\n\n[two]{lang=fr} six {lang=ar}\n');
    joinAt(e, 'two');
    renders(e, 'one[[two]{lang=fr} six]{lang=ar}\n');
  });

  test('deleting from the start of one paragraph into another keeps the rest as it was', () => {
    const e = edit('one {lang=ar}\n\ntwo six\n');
    e.dispatch(e.state.tr.delete(e.at('one'), e.at('six')));
    renders(e, 'six\n');
  });

  test('a list item joined into the one above keeps its language', () => {
    const e = edit('- one\n- two {lang=ar}\n');
    joinAt(e, 'two');
    renders(e, '- one\n\n  two {lang=ar}\n');
  });
});

describe('changing the block', () => {
  test('paragraph to heading and back', () => {
    const e = edit('one {#p lang=ar .k}\n');
    e.select(e.at('one')).run(setHeading(2));
    renders(e, '## one {#p lang=ar .k}\n');
    e.run(setParagraph());
    renders(e, 'one {#p lang=ar .k}\n');
  });

  test('a list keeps its attributes when its kind changes', () => {
    const e = edit('- one\n- two\n\n{.k lang=ar}\n');
    e.select(e.at('one')).run(toggleOrderedList());
    renders(e, '1. one\n2. two\n\n{.k lang=ar}\n');
  });

  test('an item taken out of a list keeps its language', () => {
    const e = edit('- one {lang=ar}\n');
    e.select(e.at('one')).run(toggleBulletList());
    renders(e, 'one {lang=ar}\n');
  });
});

describe('removing a mark', () => {
  for (const [name, source, command] of [
    ['bold', '**kit**{lang=seh .k} here\n', toggleBold()],
    ['code', '`kit`{lang=seh .k} here\n', toggleCode()],
    ['a link', '[kit](u){lang=seh .k guid=g} here\n', removeLink()],
  ]) {
    test(`${name} leaves its attributes on a span`, () => {
      const e = edit(source);
      e.selectWord('kit').run(command);
      renders(e, '[kit]{.k lang=seh} here\n');
    });
  }

  test('bold toggled off a partly bold selection leaves the attributes on the bold words', () => {
    const e = edit('**one**{lang=seh} two\n');
    e.select(e.at('one'), e.at('two', 3)).run(toggleBold());
    renders(e, '[one]{lang=seh} two\n');
  });

  test('changing a link keeps its language', () => {
    const e = edit('[kit](u){lang=seh} here\n');
    e.selectWord('kit').run(setLink('v'));
    renders(e, '[kit](v){lang=seh} here\n');
  });

  test('a chosen writing system replaces the language of the bold it covers', () => {
    const e = edit('**kit**{lang=seh .k} here\n');
    e.selectWord('kit').run(toggleWritingSystem({ lang: 'fr' }));
    renders(e, '[**kit**{.k}]{lang=fr} here\n');
    assert.equal(getActiveWritingSystemFromState(e.state).lang, 'fr');
  });

  test('a writing system chosen inside bold with a language is inside it', () => {
    const e = edit('**one kit six**{lang=seh}\n');
    e.selectWord('kit').run(toggleWritingSystem({ lang: 'fr' }));
    renders(e, '**one [kit]{lang=fr} six**{lang=seh}\n');
  });
});

describe('copy and paste', () => {
  const { window } = new JSDOM('');
  /** The copy as the clipboard carries it: through `toDOM` and back through `parseDOM`. */
  function copy(source, from, to) {
    const e = edit(source);
    const slice = e.state.doc.slice(e.at(...from), e.at(...to), true);
    const dom = DOMSerializer.fromSchema(fwmdSchema).serializeFragment(slice.content, { document: window.document });
    const box = window.document.createElement('div');
    box.appendChild(dom);
    const parsed = DOMParser.fromSchema(fwmdSchema).parseSlice(box);
    return new Slice(parsed.content, slice.openStart, slice.openEnd);
  }
  const paste = (e, slice) => e.dispatch(e.state.tr.replaceSelection(keepPastedAttrs(slice, e.state)));

  test('whole blocks of every kind arrive with their attributes', () => {
    const source = [
      '## h **b**{lang=ar .k foo="a b"} *i*{dir=rtl} ~~s~~{.v} `c`{.a} [l](u){lang=he guid=g} ![p](p.jpg){lang=fr #x} [s]{lang=de bold=on} {#h lang=ru}',
      'para {lang=ar}',
      '- item {lang=ar}\n- two\n\n{.list}',
      '| a {lang=ar} | b |\n| --- | --- |\n| c {.k} | d |\n\n{.t}',
      '::: {#d .note lang=he foo=bar}\n\nin\n\n:::',
      '``` {.py lang=ar}\nx\n```',
    ].join('\n\n');
    const parsed = parse(source);
    const dom = DOMSerializer.fromSchema(fwmdSchema).serializeFragment(parsed.doc.content, { document: window.document });
    const box = window.document.createElement('div');
    box.appendChild(dom);
    const back = DOMParser.fromSchema(fwmdSchema).parse(box);
    assert.equal(html(serializeFwmd(back, parsed).markdown), html(source));
  });

  test('part of a marked paragraph pasted into a plain one brings its language on a span', () => {
    const slice = copy('one two {lang=ar}\n', ['two'], ['two', 3]);
    const e = edit('six ten\n');
    paste(e.select(e.at('ten')), slice);
    renders(e, 'six [two]{lang=ar}ten\n');
  });

  test('part of a marked paragraph pasted into an empty one keeps it on the block', () => {
    const slice = copy('one two {lang=ar}\n', ['two'], ['two', 3]);
    const e = edit('six\n');
    e.select(e.at('six', 3)).run(enter);
    paste(e, slice);
    renders(e, 'six\n\ntwo {lang=ar}\n');
  });

  test('text pasted into the same language gets no second mark', () => {
    const slice = copy('one two {lang=ar}\n', ['two'], ['two', 3]);
    const e = edit('six ten {lang=ar}\n');
    paste(e.select(e.at('ten')), slice);
    assert.equal(e.text(), 'six twoten {lang=ar}\n');
  });
});

describe('undo', () => {
  test('one undo restores a join, a split and an unbold exactly', () => {
    const source = 'one\n\n**two**{lang=ar} six {lang=he}\n';
    for (const change of [
      (e) => e.dispatch(e.state.tr.join(e.at('one', 3) + 1)),
      (e) => e.select(e.at('six')).run(enter),
      (e) => e.selectWord('two').run(toggleBold()),
    ]) {
      const e = edit(source);
      const before = e.state.doc;
      change(e);
      const changed = e.state.doc;
      e.run(undo);
      assert.ok(e.state.doc.eq(before), e.text());
      e.run(redo);
      assert.ok(e.state.doc.eq(changed), e.text());
    }
  });
});

describe('the editor shows the language', () => {
  const FM = '---\nfwmd: 1\nvernacular: ar\n---\n\n';
  for (const [name, source] of [
    ['bold', '**kit**{lang=ar}'],
    ['italic .v', '*kit*{.v}'],
    ['code', '`kit`{lang=ar}'],
    ['a link', '[kit](u){lang=ar}'],
    ['a paragraph', 'kit {lang=ar}'],
    ['a heading', '## kit {.v}'],
    ['a list item', '- kit {lang=ar}'],
    ['a list', '- kit\n\n{lang=ar}'],
    ['a table cell', '| kit {lang=ar} |\n| --- |'],
    ['nested marks, innermost', '**[kit]{lang=ar}**{lang=fr}'],
    ['a span around bold, innermost', '[**kit**{lang=ar}]{lang=fr}'],
  ]) {
    test(name, () => {
      const e = edit(`${FM}${source}\n`);
      e.select(e.at('kit', 1));
      assert.equal(getActiveWritingSystemFromState(e.state)?.dir, 'rtl');
      const decorations = wsDecorationsPluginKey.getState(e.state).baseDecorations.find();
      const langs = decorations.map((d) => d.type.attrs.lang);
      assert.ok(langs.includes('ar') && !(name.includes('innermost') && langs.includes('fr')), String(langs));
    });
  }
});

test('a .v or .a span and section render with the classes styles select on', () => {
  for (const via of ['v', 'a']) {
    const { doc } = parse(`[x]{.${via} .k}\n\n::: {.${via}}\n\ny\n\n:::\n`);
    const span = doc.firstChild.firstChild.marks[0];
    const section = doc.child(1);
    for (const dom of [span.type.spec.toDOM(span, true), section.type.spec.toDOM(section)]) {
      const classes = dom[1].class.split(' ');
      assert.ok(classes.includes(`fwmd-${via}`) && !classes.includes(via), dom[1].class);
      assert.equal(dom[1]['data-via'], via);
    }
  }
});
