import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redo, undo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { Transform } from 'prosemirror-transform';
import { fwmdSchema, serializeFwmd } from '../dist/core.js';
import { describeRewrite, parseFwmd } from '../dist/index.js';
import { open } from './_operate.mjs';

/** The position `offset` characters into the first text that holds `word`. */
function at(view, word, offset = 0) {
  let found;
  view.state.doc.descendants((node, pos) => {
    if (found === undefined && node.isText && node.text.includes(word)) found = pos + node.text.indexOf(word) + offset;
  });
  return found;
}

/** Opens `source`, types `typed` there, and hands back the editor. */
function type(source, word, offset, typed) {
  const h = open(source);
  h.view.dispatch(h.view.state.tr.insertText(typed, at(h.view, word, offset)));
  return h;
}

const undone = (h) => {
  undo(h.view.state, h.view.dispatch);
  return h.text();
};

/** A nested item with an empty value in braces makes its list read as loose, which the writer cannot say (yet). */
const UNSAYABLE = '- - {k=""}\n    a\n\n- b\n';

test('a block whose text cannot say what is shown is reported, and one undo gives its bytes back', () => {
  for (const source of [UNSAYABLE, `\uFEFF${UNSAYABLE.replace(/\n/g, '\r\n')}`, `top\n\n\n${UNSAYABLE}\n\n[d]: /u\n`]) {
    const h = type(source, 'a', 1, 'x');
    assert.equal(h.rewrites.length, 1);
    const [block] = h.rewrites;
    assert.equal(block.type, 'bullet_list');
    assert.ok(h.text().slice(block.from, block.to).includes('ax'), h.text());
    assert.match(describeRewrite(block), /^The bullet list at line \d+ could not be written exactly as shown: .* Undo brings the earlier text back\.$/);
    assert.equal(undone(h), source);
    redo(h.view.state, h.view.dispatch);
    assert.ok(h.text().includes('ax'));
    h.destroy();
  }
});

test('making a paragraph a heading is not reported', () => {
  const h = open('quoted\nlazy line\n');
  const heading = h.view.state.schema.nodes.heading;
  h.view.dispatch(h.view.state.tr.setBlockType(1, 1, heading, { level: 2 }));
  assert.equal(h.text(), '## quoted lazy line\n');
  assert.deepEqual(h.rewrites, []);
  h.destroy();
});

const padded = (rows) => {
  const row = (a, b) => `| ${a.padEnd(20)} | ${b.padEnd(90)} |`;
  const lines = [row('word', 'gloss'), `|${'-'.repeat(22)}|${'-'.repeat(92)}|`];
  for (let i = 0; i < rows; i++) lines.push(row(`w${i}`, `g${i}`));
  lines.push(`${row('last', 'note[^1]')} SECRETCELL |`);
  return `${lines.join('\n')}\n\n[^1]: the long note\n`;
};

test('a large padded table keeps its extra cells and footnotes, inside a div too', () => {
  for (const source of [padded(60), `::: {.example #ex}\n\n\`\`\`{.gloss #ex-a}\n\\tx-seh  mwana\n\\ft-en   'child'\n\`\`\`\n\n${padded(60).split('\n\n')[0]}\n\n:::\n`]) {
    for (const word of ['w3', 'last', 'note']) {
      const h = type(source, word, 1, 'Q');
      // the div's copy of the table has no definition, so its `[^1]` is typed text
      const cell = word === 'note' ? 'nQote' : `${word[0]}Q${word.slice(1)}`;
      // The table is written again, without its padding; its cells stay.
      assert.ok(h.text().includes(`| ${cell}`) || h.text().includes(`${cell} |`), word);
      assert.ok(h.text().includes('SECRETCELL'), word);
      if (source.includes('[^1]: the long note')) assert.ok(h.text().includes('[^1]: the long note'), word);
      assert.equal(undone(h), source);
      h.destroy();
    }
  }
});

test('removing a block keeps the definition written above the next one', () => {
  const h = open('alpha\n\n\n[^1]: Ibid.\n\n\nclaim[^1]\n');
  h.view.dispatch(h.view.state.tr.delete(0, h.view.state.doc.firstChild.nodeSize));
  assert.ok(h.text().includes('[^1]: Ibid.'), h.text());
  h.destroy();
});

test('a line break at the end of emphasis is written outside it', () => {
  const h = open('an *em* word\n');
  const br = h.view.state.schema.nodes.hard_break;
  const pos = at(h.view, 'em', 2);
  h.view.dispatch(h.view.state.tr.insert(pos, br.create(null, null, h.view.state.doc.resolve(pos - 1).marks())));
  assert.match(h.text(), /^an \*em\*( {2}|\\)\n word\n$/);
  h.destroy();
});

test('a link in another script stays in its own letters when its paragraph is rewritten', () => {
  const h = type('_[x](./தமிழ்.md)_ <http://b>\n', 'http', 1, 'x');
  assert.ok(h.text().includes('(./தமிழ்.md)'), h.text());
  h.destroy();
});

test('a gloss cell typed in a large padded div reaches the file', () => {
  const source = `::: {.example #ex}\n\n\`\`\`{.gloss #ex-a}\n\\tx-seh  mwana\n\\ft-en   'child'\n\`\`\`\n\n${padded(60).split('\n\n')[0]}\n\n:::\n`;
  const h = open(source);
  const cell = h.pmEl().querySelector('[data-fwmd-cell="free"]');
  cell.textContent = 'childTYPED';
  cell.dispatchEvent(new (cell.ownerDocument.defaultView.Event)('input', { bubbles: true }));
  assert.ok(h.text().includes('childTYPED'), h.text().slice(0, 200));
  assert.equal(h.pmEl().querySelector('[data-fwmd-cell="free"]').textContent, 'childTYPED');
  assert.ok(h.text().includes('SECRETCELL'));
  assert.equal(undone(h), source);
  h.destroy();
});

test('two blank lines before an edited block stay', () => {
  for (const source of ['a\n\n\nbeta\n', 'a\n\n\n## beta\n\n\nc\n']) {
    const h = type(source, 'beta', 1, 'Q');
    assert.equal(h.text(), source.replace('beta', 'bQeta'));
    h.destroy();
  }
});

test('splitting a heading is not reported', () => {
  const h = open('## alpha beta \n');
  h.view.dispatch(h.view.state.tr.split(6));
  assert.match(h.text(), /^## alpha\n\n## +beta *\n$/);
  assert.deepEqual(h.rewrites, []);
  h.destroy();
});

test('Enter at the start of a block keeps the definition written above it', () => {
  const source = 'one\n\n[^1]: Ibid.\n\nclaim[^1] here\n';
  const h = open(source);
  let pos;
  h.view.state.doc.forEach((node, offset) => (pos = offset + 1));
  h.view.dispatch(h.view.state.tr.split(pos));
  assert.equal(h.text(), source);
  assert.equal(undone(h), source);
  h.destroy();
});

test('undo takes away the closer added to an unclosed div', () => {
  const source = '::: {lang=ar}\none\n';
  const h = open(source);
  const { schema, doc } = h.view.state;
  h.view.dispatch(h.view.state.tr.insert(doc.content.size, schema.nodes.paragraph.create(null, schema.text('two'))));
  assert.match(h.text(), /^::: \{lang=ar\}\none\n:::\n\ntwo\n?$/);
  assert.equal(undone(h), source);
  h.destroy();
});

test('emphasis that would not close is written with the letter beside it as a reference', () => {
  for (const [source, before, offset, expected] of [
    ['**~~g~~** word\n', ' word', 0, '**~~g~~**&#119;ord\n'],
    ['a **$x** b\n', 'a ', 1, '&#97;**$x** b\n'],
  ]) {
    const h = open(source);
    const space = at(h.view, before, offset);
    h.view.dispatch(h.view.state.tr.delete(space, space + 1));
    assert.equal(h.text(), expected);
    assert.equal(parseFwmd(h.text()).doc.textContent, h.view.state.doc.textContent);
    assert.deepEqual(h.rewrites, []);
    assert.equal(undone(h), source);
    h.destroy();
  }
});

test('removing the first block leaves the definitions at both ends where they are', () => {
  for (const [source, blocks, expected] of [
    ['[d]: /u\n\none\n\n## two\n\nthree\n\n[^1]: Ibid.\n', 1, '[d]: /u\n\n## two\n\nthree\n\n[^1]: Ibid.\n'],
    ['[d]: /u\n\none\n\n## two\n\n- c\n\n[e]: /e\n', 1, '[d]: /u\n\n## two\n\n- c\n\n[e]: /e\n'],
    ['[d]: /u\n\none\n\n[m]: /m\n\ntwo\n\nthree\n\nfour\n\n[e]: /e\n', 2, '[d]: /u\n\n[m]: /m\n\nthree\n\nfour\n\n[e]: /e\n'],
  ]) {
    const h = open(source);
    let to = 0;
    for (let i = 0; i < blocks; i++) to += h.view.state.doc.child(i).nodeSize;
    h.view.dispatch(h.view.state.tr.delete(0, to));
    assert.equal(h.text(), expected);
    assert.equal(undone(h), source);
    h.destroy();
  }
});

test('removing the only block keeps the definition above it', () => {
  for (const source of ['[^1]: Note.\n\none\n', '---\nfwmd: 1\n---\n\n[^1]: Note.\n\n| a |\n|---|\n| 1 |\n', '[d]: /u\r\n\r\none\r\n']) {
    const h = open(source);
    const { doc } = h.view.state;
    // a footnote definition is a block of its own, which stays when the others are deleted
    let from = 0;
    for (let i = 0; /^(front_matter|note_def)$/.test(doc.child(i).type.name); i++) from += doc.child(i).nodeSize;
    h.view.dispatch(h.view.state.tr.delete(from, doc.content.size));
    const definition = source.match(/^\[.*?\]: [^\r\n]*/m)[0];
    assert.ok(h.text().split(/\r?\n/).includes(definition), JSON.stringify(h.text()));
    assert.equal(undone(h), source);
    h.destroy();
  }
});

test('a new first paragraph typed above definitions gives each of them once', () => {
  for (const source of [
    '[d]: /u\n\nsee [d] here\n',
    '[a]: /a\n\n[b]: /b\n\ntext [a] [b]\n',
    '---\nt: 1\n---\n\n[d]: /u\n\n# Head [d]\n',
    '[^1]: Note.\r\n\r\ntext\r\n',
  ]) {
    for (const typed of ['N', 'New']) {
      const h = open(source);
      const { doc } = h.view.state;
      const front = doc.child(0).type.name === 'front_matter' ? doc.child(0).nodeSize : 0;
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(doc, front + 1)));
      h.pressKey(h.pmEl(), 'Enter');
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, front + 1)));
      for (const letter of typed) {
        h.view.dispatch(h.view.state.tr.insertText(letter));
        for (const [definition] of source.matchAll(/^\[[^\]]*\]: [^\r\n]*/gm)) {
          assert.equal(h.text().split(definition).length, 2, `${definition} in ${JSON.stringify(h.text())}`);
        }
        assert.ok(parseFwmd(h.text()).doc.textContent.includes(typed.slice(0, 1)), h.text());
      }
      h.destroy();
    }
  }
});

test('a break that comes to open the file is not written as the start of front matter', () => {
  const source = '| a |\n|---|\n| 1 |\n\n---\n\n## Next\n\ntext\n\n---\n';
  const h = open(source);
  h.view.dispatch(h.view.state.tr.delete(0, h.view.state.doc.child(0).nodeSize));
  assert.equal(h.text(), '***\n\n## Next\n\ntext\n\n---\n');
  assert.equal(undone(h), source);
  h.destroy();
});

test('a break is written as `---` until a later line would make it front matter', () => {
  const h = open('para\n\n---\n');
  h.view.dispatch(h.view.state.tr.delete(0, h.view.state.doc.child(0).nodeSize));
  assert.equal(h.text(), '---\n');
  h.destroy();
});

const BLOCKS = [
  '## Head ##',
  'one  two\nwrapped   line',
  '*   loose\n*   list',
  '| a |    b |\n|---|-----:|\n| 1 |    2 |',
  '> quoted\nlazy',
  'see [the docs][d] &amp; __more__',
  '```{.gloss}\n\\tx  mbuzi\n\\ge  goat\n```',
  'Setext\n------',
  'last one',
];
const DOCUMENT = `---\nfwmd: 1\n---\n\n${BLOCKS.join('\n\n\n')}\n\n[d]: /u "T"\n`;

/** The top-level positions of the blocks of `BLOCKS`, which follow the front matter. */
const startOf = (doc, i) => {
  let pos = 0;
  for (let j = 0; j <= i; j++) pos += doc.child(j).nodeSize;
  return pos;
};

const STRUCTURAL = {
  move: (tr, doc, i) => tr.delete(startOf(doc, i), startOf(doc, i) + doc.child(i + 1).nodeSize).insert(0 + doc.child(0).nodeSize, doc.child(i + 1)),
  delete: (tr, doc, i) => tr.delete(startOf(doc, i), startOf(doc, i) + doc.child(i + 1).nodeSize),
  split: (tr, doc, i) => (doc.child(i + 1).isTextblock ? tr.split(startOf(doc, i) + 3) : null),
  join: (tr, doc, i) => (doc.child(i + 1).isTextblock && doc.maybeChild(i + 2)?.isTextblock ? tr.join(startOf(doc, i + 1)) : null),
};

test('moving, deleting, splitting and joining blocks leaves every other block byte for byte', () => {
  for (const source of [DOCUMENT, `\uFEFF${DOCUMENT.replace(/\n/g, '\r\n')}`]) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const done = {};
    for (const [name, act] of Object.entries(STRUCTURAL)) {
      for (let i = 0; i < BLOCKS.length; i++) {
        const h = open(source);
        const { doc } = h.view.state;
        const tr = act(h.view.state.tr, doc, i);
        if (tr) {
          h.view.dispatch(tr);
          done[name] = (done[name] ?? 0) + 1;
          const out = h.text();
          const at = `${name} ${i}: ${JSON.stringify(out)}`;
          // The blocks the edit took part in; a move takes only its place from the one it moves.
          const touched = new Set(name === 'join' ? [i, i + 1] : [i]);
          BLOCKS.forEach((block, j) => {
            if (!touched.has(j) || name === 'move') assert.ok(out.includes(block.replace(/\n/g, eol)), `${j} is kept, ${at}`);
          });
          assert.ok(out.startsWith(`${source.startsWith('\uFEFF') ? '\uFEFF' : ''}---${eol}fwmd: 1${eol}---${eol}`), at);
          assert.equal(out.split('[d]: /u "T"').length, 2, at);
          assert.ok(eol === '\n' ? !out.includes('\r') : !/(^|[^\r])\n/.test(out), at);
          assert.deepEqual(h.rewrites, [], at);
          assert.equal(undone(h), source);
        }
        h.destroy();
      }
    }
    assert.ok(Object.keys(done).length === 4, JSON.stringify(done));
  }
});

test('removing every block below the front matter leaves it closed, with the definitions below it', () => {
  const h = open('---\ntitle: a\n---\n\n[d]: /u\n\nalpha\n\n[e]: /e\n');
  const { doc } = h.view.state;
  h.view.dispatch(h.view.state.tr.delete(doc.firstChild.nodeSize, doc.content.size));
  assert.match(h.text(), /^---\ntitle: a\n---\n\n/);
  assert.equal(parseFwmd(h.text()).doc.firstChild.type.name, 'front_matter');
  for (const definition of ['[d]: /u', '[e]: /e']) assert.equal(h.text().split(definition).length, 2, h.text());
  h.destroy();
});

test('lifting a paragraph out of a quote keeps the definition written inside the quote', () => {
  const sources = [
    '> [a]: /a\n>\n> text\n\nsee [link][a] here\n',
    '> text\n>\n> [a]: /a\n\nsee [link][a] here\n',
    '> [a]: /a\n>\n> text\n>\n> more\n\nsee [link][a] here\n',
  ];
  for (const source of sources) {
    const h = open(source);
    try {
      let at;
      h.view.state.doc.descendants((node, pos) => {
        if (at === undefined && node.isText && node.text.startsWith('text')) at = pos;
      });
      h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at)));
      h.pressKey(h.pmEl(), 'Backspace');
      const saved = h.text();
      assert.ok(saved.startsWith('text\n'), JSON.stringify(saved));
      assert.equal(saved.split('[a]: /a\n').length, 2, JSON.stringify(saved));
      assert.ok(saved.includes('see [link][a] here'), JSON.stringify(saved));
    } finally {
      h.destroy();
    }
  }
});

test('an alert keeps its mark when its text is deleted and typed again', () => {
  const h = open('> [!NOTE]\n> text\n');
  try {
    let at;
    h.view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text.includes('text')) at = pos + node.text.indexOf('text');
    });
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, at, at + 4)));
    h.view.dispatch(h.view.state.tr.deleteSelection());
    h.view.dispatch(h.view.state.tr.insertText('new', h.view.state.selection.from));
    assert.equal(h.text(), '> [!NOTE]\n> new\n');
  } finally {
    h.destroy();
  }
});

const t = (view, text, ...marks) => view.state.schema.text(text, marks.map((name) => view.state.schema.marks[name].create()));
const paragraph = (view, ...content) => view.state.schema.nodes.paragraph.create(null, content);
const list = (view, type, order, text) => {
  const { schema } = view.state;
  return schema.nodes[type].create(type === 'ordered_list' ? { order } : null, schema.nodes.list_item.create(null, paragraph(view, schema.text(text))));
};

/** What the file says, block by block: the type, a list's start number and the text. */
const shown = (doc) => doc.content.content.map((n) => [n.type.name, n.attrs.order, n.textContent]);

/** Puts `blocks` in place of everything from `from` on, and reads the saved file back. */
function written(source, from, blocks) {
  const h = open(source);
  const { doc } = h.view.state;
  h.view.dispatch(h.view.state.tr.replaceWith(from === 'end' ? doc.content.size : from, doc.content.size, blocks(h.view)));
  const text = h.text();
  assert.deepEqual(shown(parseFwmd(text).doc), shown(h.view.state.doc), text);
  assert.deepEqual(h.rewrites, []);
  h.destroy();
  return text;
}

test('only the letter an emphasis marker needs is written as a reference, whole', () => {
  for (const [content, expected] of [
    [[['வீட்டு'], ['-இல்', 'strong']], 'வீட்&#2975;&#3009;**-இல்**\n'],
    [[['cafe\u0301'], ['-x', 'strong']], 'caf&#101;&#769;**-x**\n'],
    [[['வீட்டு'], ['-இல்', 'strong'], [' and '], ['plain', 'strong'], ['s']], 'வீட்&#2975;&#3009;**-இல்** and **plain**s\n'],
    [[['ab'], ['-x-', 'em'], ['cd']], 'a&#98;*-x-*&#99;d\n'],
    [[['a'], ['g', 'strong', 'strike'], ['word']], '&#97;**~~g~~**&#119;ord\n'],
    [[['ok❤️'], ['-x', 'strong']], 'ok❤&#65039;**-x**\n'],
    [[['a'], ['😀', 'strong'], ['b']], '&#97;**😀**&#98;\n'],
    // the letter written as a reference is punctuation to the edge before it
    [[['x'], ['b', 'em'], ['-c', 'strong']], '&#120;*&#98;***-c**\n'],
  ]) {
    assert.equal(written('z\n', 0, (v) => paragraph(v, ...content.map(([text, ...marks]) => t(v, text, ...marks)))), expected);
  }
});

test('a paragraph that would be a lettered list to Pandoc is written as a paragraph', () => {
  for (const [typed, expected] of [
    ['a. x', 'a\\. x'],
    ['i. x', 'i\\. x'],
    ['p. 5', 'p\\. 5'],
    ['a) x', 'a\\) x'],
    ['A) x', 'A\\) x'],
    ['A.  x', 'A\\.  x'],
    ['(a) x', '\\(a) x'],
    ['(1) x', '\\(1) x'],
    ['iv.', 'iv\\.'],
    ['A. Smith', 'A. Smith'],
    ['#. x', '#. x'],
    ['ab. x', 'ab. x'],
    ['(see) x', '(see) x'],
  ]) {
    assert.equal(written('z\n', 0, (v) => paragraph(v, t(v, typed))), `${expected}\n`);
  }
});

test('a list directly after another of its kind takes another marker', () => {
  const ol = (order, text) => (v) => list(v, 'ordered_list', order, text);
  const ul = (text) => (v) => list(v, 'bullet_list', null, text);
  const all = (...blocks) => (v) => blocks.map((block) => block(v));
  for (const [source, from, blocks, expected] of [
    ['1. a\n', 'end', all(ol(5, 'b')), '1. a\n\n5) b\n'],
    ['1) a\n', 'end', all(ol(5, 'b')), '1) a\n\n5. b\n'],
    ['1. a\n', 'end', all(ol(5, 'b'), ol(9, 'c')), '1. a\n\n5) b\n\n9. c\n'],
    ['* a\n', 'end', all(ul('b')), '* a\n\n- b\n'],
    ['- a\n', 'end', all(ul('b')), '- a\n\n* b\n'],
  ]) {
    assert.equal(written(source, from, blocks), expected);
  }
  // above a list that keeps its text, and edited below one
  const h = open('1. a\n');
  h.view.dispatch(h.view.state.tr.insert(0, ol(5, 'b')(h.view)));
  assert.equal(h.text(), '5) b\n\n1. a\n');
  h.destroy();
  const edited = type('1. a\n\n1) b\n', 'b', 1, 'x');
  assert.equal(edited.text(), '1. a\n\n1) bx\n');
  edited.destroy();
});

test('two kept lists that a removed block leaves together stay two', () => {
  const h = open('1. a\n\nmid\n\n1. b\n');
  const { doc } = h.view.state;
  const from = doc.child(0).nodeSize;
  h.view.dispatch(h.view.state.tr.delete(from, from + doc.child(1).nodeSize).setMeta('addToHistory', true));
  assert.equal(parseFwmd(h.text()).doc.childCount, h.view.state.doc.childCount, h.text());
  h.destroy();
});

test('two kept lists that a removed block leaves together are written with two markers', () => {
  const prev = parseFwmd('1. a\n\nmid\n\n1. b\n');
  const { doc } = prev;
  const without = doc.type.create(null, [doc.child(0), doc.child(2)]);
  assert.equal(serializeFwmd(without, prev).markdown, '1. a\n\n1) b\n');
});

test('a kept list separated from another by a link definition stays byte-for-byte intact and keeps inner definitions', () => {
  for (const source of [
    'see [link][x]\n\n1. a\n\n[d]: /u\n\nmid\n\n1. b\n\n   [x]: /url\n',
    '1. a\n\n[d]: /u\n\nmid\n\n1.   b\n',
    '- a\n\n[d]: /u\n\nmid\n\n-   b\n',
  ]) {
    const prev = parseFwmd(source);
    const { doc } = prev;
    const mid = doc.content.content.findIndex((n) => n.textContent === 'mid');
    const without = doc.type.create(null, doc.content.content.filter((_, i) => i !== mid));
    const { markdown, rewritten } = serializeFwmd(without, prev);
    assert.equal(markdown, source.replace('mid\n\n', ''));
    assert.deepEqual(rewritten, []);
  }
});

test('a colliding kept list rewritten with another marker keeps its inner link definitions', () => {
  for (const [source, expected, expectRewritten] of [
    ['- a\n\nmid\n\n- b\n\n  [x]: /url\n', '- a\n\n* b\n\n[x]: /url\n', 1],
    ['1. a\n\nmid\n\n1. b\n\n   [x]: /url\n', '1. a\n\n1) b\n\n[x]: /url\n', 1],
    ['see [link][x]\n\n- a\n\nmid\n\n- b\n  - c\n\n  [x]: /url\n', 'see [link][x]\n\n- a\n\n* b\n\n  - c\n\n[x]: /url\n', 0],
  ]) {
    const prev = parseFwmd(source);
    const { doc } = prev;
    const mid = doc.content.content.findIndex((n) => n.textContent === 'mid');
    const without = doc.type.create(null, doc.content.content.filter((_, i) => i !== mid));
    const { markdown, rewritten } = serializeFwmd(without, prev);
    assert.equal(markdown, expected);
    assert.equal(rewritten.length, expectRewritten);
    assert.ok('X' in parseFwmd(markdown).references, markdown);
  }
});

test('a list made between lists with the two markers leaves the one above and marks the one below anew', () => {
  const prev = parseFwmd('1. a\n\nmid\n\n1) c\n');
  const { doc } = prev;
  const { ordered_list: list, list_item: item } = fwmdSchema.nodes;
  const made = list.create({ order: 5 }, item.create(null, doc.child(1)));
  const { markdown, rewritten } = serializeFwmd(doc.type.create(null, [doc.child(0), made, doc.child(2)]), prev);
  assert.equal(markdown, '1. a\n\n5) mid\n\n1. c\n');
  assert.deepEqual(rewritten, []);
});

test('bold or struck text that starts or ends with punctuation takes no space from an emoji beside it', () => {
  for (const [source, mark] of [
    ['ok\u{1F600}-y end\n', 'strong'],
    ['ok\u{1F468}\u200D\u{1F469}-y end\n', 'em'],
    ['ok\u{1F1EB}\u{1F1F7}-y end\n', 'strike'],
  ]) {
    const prev = parseFwmd(source);
    const from = 1 + source.indexOf('-y');
    const doc = prev.doc.type.create(null, prev.doc.child(0));
    const marked = new Transform(doc).addMark(from, from + 2, fwmdSchema.mark(mark)).doc;
    const delimiter = { strong: '**', em: '*', strike: '~~' }[mark];
    const { markdown, rewritten } = serializeFwmd(marked, prev);
    assert.equal(markdown, source.replace('-y', `${delimiter}-y${delimiter}`));
    assert.deepEqual(rewritten, []);
  }
  const prev = parseFwmd('y-\u{1F600}ok\n');
  const { markdown } = serializeFwmd(new Transform(prev.doc).addMark(1, 3, fwmdSchema.mark('strong')).doc, prev);
  assert.equal(markdown, '**y-**\u{1F600}ok\n');
});

test('a rewritten block keeps the attributes of a code span before another, and a class that starts with a dot', () => {
  for (const [source, written] of [
    ['`c`{.v}`d` end\n', '`c`{.v}`d` endZ\n'],
    ['`c`{.v}`d`{.a} end\n', '`c`{.v}`d`{.a} endZ\n'],
    ['::: .x\na end\n:::\n', '::: {class=".x"}\n\na endZ\n\n:::\n'],
  ]) {
    const prev = parseFwmd(source);
    let end;
    prev.doc.descendants((node, pos) => {
      if (node.isText) end = pos + node.nodeSize;
    });
    const { markdown } = serializeFwmd(new Transform(prev.doc).insert(end, fwmdSchema.text('Z')).doc, prev);
    assert.equal(markdown, written);
  }
});
