import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { baseKeymap, chainCommands } from 'prosemirror-commands';
import { redo, undo } from 'prosemirror-history';
import { DOMParser, DOMSerializer, Fragment, Node, Slice } from 'prosemirror-model';
import { sinkListItem, splitListItem } from 'prosemirror-schema-list';
import { EditorState, TextSelection } from 'prosemirror-state';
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
  toggleCodeBlock,
  toggleOrderedList,
  toggleWritingSystem,
} from '../dist/index.js';
import { keepAttrsPlugin, keepPastedAttrs } from '../dist/plugins/keep-attrs.js';
import { getActiveWritingSystemFromState, wsDecorationsPluginKey } from '../dist/plugins/ws-decorations.js';
import { html, parse } from './_fwmd-html.mjs';

const enter = chainCommands(splitListItem(fwmdSchema.nodes.list_item), baseKeymap.Enter);

/**
 * A `text {attrs}` in these sources stands for a paragraph that has the attributes itself, as one has after a
 * heading is made a paragraph or a block is pasted; a file can only say it as `[text]{attrs}`.
 */
function asSpans(source) {
  const texts = new Set();
  const lines = source.split('\n').map((line) => {
    if (/^(?: *(?:[-*>]|\d+\.) +)*(?:#|`|:::|---|$|\{)/.test(line)) return line;
    const wrap = (text, attrs) => (texts.add(text), `[${text}]${attrs}`);
    if (line.startsWith('|')) return line.replace(/(?<=\| )([^|]*?) (\{[^{}]*\})(?= \|)/g, (_all, t, a) => wrap(t, a));
    return line.replace(/^((?: *(?:[-*>]|\d+\.) +)* *)(.*?) (\{[^{}]*\})$/, (_all, prefix, t, a) => prefix + wrap(t, a));
  });
  return { source: lines.join('\n'), texts };
}

/** The document with each of those spans as the attributes of its paragraph. */
function onParagraphs(node, texts) {
  if (node.type.name === 'paragraph' && node.childCount && texts.has(node.textContent.replace(/[*`]/g, ''))) {
    const spans = node.firstChild.marks.filter((m) => m.type.name === 'ws');
    const outer = spans.find((m) => !m.attrs.nest);
    let whole = !!outer;
    node.forEach((child) => (whole &&= !!outer?.isInSet(child.marks)));
    if (whole) {
      const { via, nest, ...attrs } = outer.attrs;
      const content = [];
      node.forEach((child) => content.push(child.mark(outer.removeFromSet(child.marks))));
      return node.type.create({ ...attrs, classes: via ? [...attrs.classes, via] : attrs.classes }, content);
    }
  }
  if (node.isTextblock || node.isLeaf) return node;
  const children = [];
  node.forEach((child) => children.push(onParagraphs(child, texts)));
  return node.copy(Fragment.from(children));
}

/** An editor on `source`; `at('word', n)` is the position n characters into that word. */
function edit(written) {
  const { source, texts } = asSpans(written);
  const parsed = parse(source);
  let state = createFwmdEditorState(onParagraphs(parsed.doc, new Set([...texts].map((t) => t.replace(/[*`]/g, '')))));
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
  assert.equal(html(asSpans(editor.text()).source), html(asSpans(expected).source), editor.text());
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
    assert.equal(e.text(), '[one]{#p lang=ar}\n');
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

  test('a paragraph joined to a plain one takes only its language, on a span', () => {
    const e = edit('one\n\ntwo {lang=ar .k}\n');
    joinAt(e, 'two');
    renders(e, 'one[two]{lang=ar}\n');
  });

  test('the surviving block keeps its own attributes, and unmarked text joining it takes its language', () => {
    const e = edit('one {#p lang=ar .k}\n\ntwo\n');
    joinAt(e, 'two');
    renders(e, 'onetwo {#p lang=ar .k}\n');
  });

  test('text in another language stays in it on a span; the block keeps its id and classes', () => {
    const e = edit('one {lang=ar .k}\n\ntwo {#gone lang=he .j}\n');
    joinAt(e, 'two');
    renders(e, 'one[two]{lang=he} {.k lang=ar}\n');
  });

  test('a span inside a joined paragraph stays inside its language', () => {
    const e = edit('one\n\n[two]{lang=fr} six {lang=ar}\n');
    joinAt(e, 'two');
    renders(e, 'one[[two]{lang=fr} six]{lang=ar}\n');
  });

  test('deleting from the start of one paragraph into another keeps the rest as it was', () => {
    const e = edit('one {lang=ar}\n\ntwo six\n');
    e.dispatch(e.state.tr.delete(e.at('one'), e.at('six')));
    renders(e, 'six {lang=ar}\n');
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
    const e = edit('{.k lang=ar}\n- one\n- two\n');
    e.select(e.at('one')).run(toggleOrderedList());
    renders(e, '{.k lang=ar}\n1. one\n2. two\n');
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
      '[para]{lang=ar}',
      '{.list}\n- [item]{lang=ar}\n- two',
      '{.t}\n| [a]{lang=ar} | b |\n| --- | --- |\n| [c]{.k} | d |',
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
    assert.equal(e.text(), '[six twoten]{lang=ar}\n');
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
    ['a list', '{lang=ar}\n- kit'],
    ['a table cell', '| kit {lang=ar} |\n| --- |'],
    ['nested marks, innermost', '**[kit]{lang=ar}**{lang=fr}'],
    ['a span around bold, innermost', '[**kit**{lang=ar}]{lang=fr}'],
  ]) {
    test(name, () => {
      const e = edit(`${FM}${source}\n`);
      e.select(e.at('kit', 1));
      assert.equal(getActiveWritingSystemFromState(e.state)?.dir, 'rtl');
      const decorations = wsDecorationsPluginKey.getState(e.state).decorations.find().filter((d) => d.type.attrs.lang);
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

describe('review findings', () => {
  const press = (key) => (s, d) => baseKeymap[key](s, d, { endOfTextblock: () => true });

  test('1: heading level and Paragraph leave the attributes', () => {
    const e = edit('## Title {#sec .unnumbered lang=seh}\n\nmbira {#p lang=seh}\n\nsix {lang=fr}\n');
    e.select(e.at('Title')).run(setHeading(3));
    e.select(e.at('mbira'), e.at('six', 3));
    e.run((s, d) => setHeading(2)(s, d));
    e.run(setParagraph());
    renders(e, '### Title {#sec .unnumbered lang=seh}\n\nmbira {#p lang=seh}\n\nsix {lang=fr}\n');
    assert.equal(setParagraph()(e.state), false);
  });

  test('1: a paragraph keeps its attributes into a code block and back', () => {
    const e = edit('one {#p .k lang=ar}\n');
    e.select(e.at('one')).run(toggleCodeBlock()).run(toggleCodeBlock());
    renders(e, 'one {#p .k lang=ar}\n');
  });

  test('2: an emptied paragraph writes no attribute line for the list above to take', () => {
    for (const above of ['- apple\n- pear', '| a |\n| --- |']) {
      const e = edit(`${above}\n\nmbira {#p lang=seh}\n`);
      e.dispatch(e.state.tr.delete(e.at('mbira'), e.at('mbira', 5)));
      assert.doesNotMatch(e.text(), /\{/);
    }
  });

  test('3: taking one item out of a list leaves the other items alone', () => {
    const e = edit('{lang=fr}\n- one\n- two {lang=de}\n  - three\n');
    e.select(e.at('one')).run(toggleBulletList());
    renders(e, '{lang=fr}\n\none\n\n{lang=fr}\n\n- two {lang=de}\n  - three\n');
  });

  for (const [name, source] of [
    ['a span', 'a [hello world]{#s1 lang=seh} b\n'],
    ['bold', 'a **hello world**{#s1} b\n'],
    ['a link', 'see [hello world](u){#s1} here\n'],
  ]) {
    test(`5: splitting ${name} leaves its id on one part`, () => {
      const e = edit(source);
      e.select(e.at('world')).run(enter);
      assert.equal(e.text().match(/#s1/g).length, 1, e.text());
      assert.ok(e.text().indexOf('#s1') < e.text().indexOf('world'), e.text());
    });
  }

  test('5: unbolding part of a run leaves its id on the bold part', () => {
    const e = edit('**hello world**{#x lang=fr}\n');
    e.selectWord('world').run(toggleBold());
    renders(e, '**hello** {#x lang=fr} [world]{lang=fr}\n'.replace('** {', '**{'));
    const first = edit('**hello world**{#x lang=fr}\n');
    first.selectWord('hello').run(toggleBold());
    renders(first, '[hello]{lang=fr}** world**{#x lang=fr}\n'.replace('** world', ' **world'));
  });

  test('5 and 6: a pasted copy gives up an id the document has; a cut one keeps it', () => {
    for (const source of ['[word]{#s1 lang=seh} x\n', '![p](i.png){#s1} x\n', '## word {#s1}\n\nx\n']) {
      const e = edit(source);
      const block = e.state.doc.firstChild;
      const whole = new Slice(e.state.doc.slice(0, block.nodeSize).content, 0, 0);
      // Above the original.
      e.select(1);
      e.dispatch(e.state.tr.replace(0, 0, keepPastedAttrs(whole, e.state)));
      assert.equal(e.text().match(/#s1/g).length, 1, e.text());
      assert.ok(e.text().indexOf('#s1') > e.text().indexOf('\n'), e.text());
      const cut = edit(source);
      cut.dispatch(cut.state.tr.delete(0, block.nodeSize));
      cut.dispatch(cut.state.tr.replace(0, 0, keepPastedAttrs(whole, cut.state)));
      assert.equal(cut.text().match(/#s1/g).length, 1, cut.text());
      // A move keeps it too.
      assert.equal(keepPastedAttrs(whole, e.state, 'move'), whole);
    }
  });

  test('7: text deleted from one item into a nested one keeps its language', () => {
    const e = edit('- one {lang=pt}\n  - two three\n');
    e.dispatch(e.state.tr.delete(e.at('one', 3), e.at('two')));
    renders(e, '- onetwo three {lang=pt}\n');
  });

  test('7: an item moved into a list item with a language inherits it', () => {
    const e = edit('- one {lang=seh}\n- two\n');
    e.select(e.at('two')).run(sinkListItem(fwmdSchema.nodes.list_item));
    renders(e, '- one {lang=seh}\n  - two\n');
  });

  test('8: code beside code with attributes stays a second span', () => {
    const e = edit('x `w1q`{lang=de}\n');
    e.select(e.at('x', 1), e.at('x', 2)).run(toggleCode());
    assert.equal(e.text(), 'x` `[`w1q`]{lang=de}\n');
  });

  test('9: a paragraph joined onto a heading leaves the heading its id', () => {
    const e = edit('## Title {#sec}\n\nbody\n');
    e.select(e.at('body')).run(press('Backspace'));
    renders(e, '## Titlebody {#sec}\n');
  });
});

describe('cost of a structural edit', () => {
  /** How many nodes the walks of one Enter in the first of `n` paragraphs call back for. */
  function visits(n) {
    const source = Array.from({ length: n }, (_, i) => `para${i} {#p${i} lang=ar}`).join('\n\n');
    let state = EditorState.create({ doc: parse(source).doc, plugins: [keepAttrsPlugin()] });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    const tr = state.tr.split(3);
    let count = 0;
    const { nodesBetween, forEach } = Node.prototype;
    const counted = (callback) => (...args) => (count++, callback(...args));
    Node.prototype.nodesBetween = function (from, to, callback, start) {
      return nodesBetween.call(this, from, to, counted(callback), start);
    };
    Node.prototype.forEach = function (callback) {
      return forEach.call(this, counted(callback));
    };
    try {
      state.apply(tr);
    } finally {
      Object.assign(Node.prototype, { nodesBetween, forEach });
    }
    return count;
  }

  test('does not grow with the document', () => {
    assert.equal(visits(2000), visits(20));
    assert.ok(visits(20) > 0);
  });
});

describe('text that a step carries with it', () => {
  test('an item lifted from the middle of a list keeps its classes', () => {
    const e = edit('- a\n- kit {.v}\n- c\n');
    e.select(e.at('kit')).run(toggleBulletList());
    renders(e, '- a\n\nkit {.v}\n\n- c\n');
  });

  test('every block of a section joined into another keeps its language', () => {
    const e = edit('::: {lang=ar}\n\none\n\n:::\n\n::: {lang=de}\n\ntwo\n\nsix\n\n:::\n');
    const first = e.state.doc.firstChild.nodeSize;
    e.dispatch(e.state.tr.join(first));
    renders(e, '::: {lang=ar}\n\none\n\ntwo {lang=de}\n\nsix {lang=de}\n\n:::\n');
  });
});

describe('second review', () => {
  /** Types at the selection, letting the input rules see each character. */
  function type(e, text) {
    const rules = e.state.plugins.find((p) => p.spec.isInputRules);
    const view = { composing: false, dispatch: (tr) => e.dispatch(tr), get state() { return e.state; } };
    for (const ch of text) {
      const { from, to } = e.state.selection;
      if (!rules.props.handleTextInput.call(rules, view, from, to, ch)) e.dispatch(e.state.tr.insertText(ch, from, to));
    }
  }

  for (const [source, typed, expected] of [
    ['mbira {#p .k lang=seh}\n', '## ', '## mbira {#p .k lang=seh}\n'],
    ['## mbira {#p lang=seh}\n', '# ', '# mbira {#p lang=seh}\n'],
    ['mbira {#p .k lang=seh}\n', '``` ', '``` {#p .k lang=seh}\nmbira\n```\n'],
  ]) {
    test(`typing "${typed}" before ${JSON.stringify(source)} keeps its attributes`, () => {
      const e = edit(source);
      e.select(1);
      type(e, typed);
      renders(e, expected);
    });
  }

  test('typing "--- " keeps the attributes on the rule', () => {
    const e = edit('abc {#p lang=seh}\n');
    e.dispatch(e.state.tr.insertText('---', 1, 4));
    e.select(4);
    type(e, ' ');
    assert.match(e.text(), /^\{#p lang=seh\}\n+---/);
  });

  test('closing bold around a span keeps its language', () => {
    const e = edit('a [mbira]{lang=seh} z\n');
    const from = e.at('mbira');
    e.dispatch(e.state.tr.insert(from + 5, fwmdSchema.text('*')).insert(from, fwmdSchema.text('**')));
    e.select(from + 8);
    type(e, '*');
    renders(e, 'a [**mbira**]{lang=seh} z\n');
  });

  for (const [name, source, change] of [
    ['a space', '- apple\n\nmbira {#p lang=seh}\n', (s, at) => s.tr.insertText(' ', at, at + 5)],
    ['a space under a table', '| a |\n| --- |\n\nmbira {#p lang=seh}\n', (s, at) => s.tr.insertText(' ', at, at + 5)],
    ['a hard break', '- apple\n\nmbira {lang=seh}\n', (s, at) => s.tr.replaceWith(at, at + 5, fwmdSchema.nodes.hard_break.create())],
  ]) {
    test(`a paragraph left with only ${name} writes no attribute line`, () => {
      const e = edit(source);
      e.dispatch(change(e.state, e.at('mbira')));
      assert.doesNotMatch(e.text(), /\{/);
    });
  }

  for (const [name, source] of [
    ['list item', '- mbira {lang=seh}\n- b\n'],
    ['table cell', '| mbira {lang=seh} | b |\n| --- | --- |\n'],
  ]) {
    test(`a ${name} left with only a hard break writes no attribute block`, () => {
      const e = edit(source);
      const at = e.at('mbira');
      e.dispatch(e.state.tr.replaceWith(at, at + 5, fwmdSchema.nodes.hard_break.create()));
      assert.doesNotMatch(e.text(), /\{/);
      assert.equal(parse(e.text()).doc.childCount, 1, e.text());
    });
  }

  test('changing one block leaves the decorations of the blocks above it alone', () => {
    const e = edit('one {lang=seh}\n\ntwo {lang=seh}\n\nthree {lang=seh}\n');
    const above = () => wsDecorationsPluginKey.getState(e.state).decorations.find(0, 5)[0];
    const before = above();
    const second = e.state.doc.child(0).nodeSize;
    e.dispatch(e.state.tr.setNodeMarkup(second, undefined, { ...e.state.doc.child(1).attrs, id: 'x' }));
    assert.equal(above().type, before.type);
    assert.equal(wsDecorationsPluginKey.getState(e.state).decorations.find().length, 3);
  });

  test('a pasted copy of a span that only had an id is plain text', () => {
    const e = edit('[word]{#s1} and more\n');
    const copied = e.state.doc.slice(e.at('word'), e.at('word', 4));
    e.select(e.at('more', 4));
    e.dispatch(e.state.tr.replaceSelection(keepPastedAttrs(copied, e.state)));
    assert.equal(e.text(), '[word]{#s1} and moreword\n');
  });

  test('a drag leaves the slice alone, and a copying drag drops the ids', () => {
    const e = edit('mbira [yedu]{#s1 lang=seh}\n\nplain target\n');
    e.selectWord('yedu');
    const slice = e.state.selection.content();
    const plugin = keepAttrsPlugin();
    const drag = (move) => plugin.props.transformPasted.call(plugin, slice, { state: e.state, dragging: { move } });
    const ids = (s) => JSON.stringify(s.toJSON()).includes('"s1"');
    assert.equal(drag(true), slice);
    assert.equal(ids(drag(false)), false);
    assert.equal(drag(false).openStart, slice.openStart);
    // Ctrl (Alt on a Mac) pressed after the drag began.
    plugin.props.handleDOMEvents.drop.call(plugin, {}, { ctrlKey: true, altKey: true });
    assert.equal(ids(drag(true)), false);
    assert.equal(drag(true), slice);
  });
});
