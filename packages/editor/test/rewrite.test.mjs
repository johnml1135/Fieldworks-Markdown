import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redo, undo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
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

test('a block that loses its own way of writing is reported once, and one undo gives its bytes back', () => {
  for (const source of ['_a_ <http://b>\n', '\uFEFF_a_ <http://b>\r\n', 'top\n\n\n_a_ <http://b>\n\n\n[d]: /u\n']) {
    const h = type(source, 'http', 1, 'x');
    assert.equal(h.rewrites.length, 1);
    const [block] = h.rewrites;
    assert.equal(block.type, 'paragraph');
    assert.equal(block.before, '_a_ <http://b>');
    assert.equal(block.after, '*a* [hxttp://b](http://b)');
    assert.equal(h.text().slice(block.from, block.to), block.after);
    assert.equal(
      describeRewrite(block),
      `The paragraph at line ${block.line} was rewritten in its standard form: "_a_ <http://b>" became "*a* [hxttp://b](http://b)". Undo brings the earlier text back.`,
    );
    assert.equal(undone(h), source);
    redo(h.view.state, h.view.dispatch);
    const written = h.text();
    h.view.dispatch(h.view.state.tr.insertText('y', at(h.view, 'hxttp', 1)));
    assert.equal(h.rewrites.length, 1, 'typing on does not report again');
    assert.notEqual(h.text(), written);
    h.destroy();
  }
});

test('text the editor does not hold and cannot keep is named in the report', () => {
  const source = '[w]{lang=sw lang=fr} <http://b>\n';
  const h = type(source, 'http', 1, 'x');
  assert.equal(h.rewrites.length, 1);
  const [block] = h.rewrites;
  assert.equal(block.removed.length, 1);
  assert.match(describeRewrite(block), /^Text removed from the paragraph at line 1: "(sw|fr)( lang)?"\. Undo/);
  assert.ok(!h.text().includes(block.removed[0]), h.text());
  assert.equal(undone(h), source);
  h.destroy();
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
      const cell = word === 'note' ? 'nQote[^1]' : `${word[0]}Q${word.slice(1)}`;
      const lines = h.text().split('\n');
      const changed = lines.filter((line, i) => line !== source.split('\n')[i]);
      assert.equal(changed.length, 1, word);
      assert.ok(h.text().includes('SECRETCELL'), word);
      if (word !== 'note') assert.ok(changed[0].includes(cell) && changed[0].includes(' | '));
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

test('a text that cannot say what is shown is reported', () => {
  const source = '**~~g~~** word\n';
  const h = open(source);
  h.view.dispatch(h.view.state.tr.delete(at(h.view, ' word'), at(h.view, ' word', 1)));
  assert.equal(h.text(), '**~~g~~**word\n');
  assert.deepEqual(h.rewrites.map((w) => w.inexact), [true]);
  assert.match(describeRewrite(h.rewrites[0]), /could not be written exactly as shown/);
  assert.equal(undone(h), source);
  h.destroy();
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
