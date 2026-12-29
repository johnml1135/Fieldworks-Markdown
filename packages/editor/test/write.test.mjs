/**
 * write.ts, prosemirror-markdown with the FieldWorks additions, writes what reads back as the same document. Each case
 * here is one the old writer or prosemirror-markdown's defaults got wrong.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { fwmdSchema as S, serializeBlock } from '../dist/core.js';
import { parse, seen } from './_meaning.mjs';

const writeAll = (doc, references) => doc.content.content.map((node) => serializeBlock(node, references)).filter(Boolean).join('\n\n');

/** `source` with every block written afresh. */
const written = (source) => {
  const { doc, references } = parse(source);
  return writeAll(doc, references);
};

/** Parsed, written and read by a viewer, `source` shows the same. */
function same(source) {
  const out = written(source);
  assert.equal(seen(out + '\n'), seen(source + '\n'), JSON.stringify(out));
  return out;
}

const p = (...content) => S.node('paragraph', null, content);
const item = (...blocks) => S.node('list_item', null, blocks);
const list = (...items) => S.node('bullet_list', null, items);

test('cells beyond the header stay on their row', () => {
  for (const source of ['| a | b |\n|---|---|\n| 1 | 2 | extra |\n| 3 | 4 |', '> a | b\n> ---|---\n> 1 | 2 | x \\| y | **z**']) {
    const out = written(source);
    assert.match(out, /\| (extra|x \\\| y \| \*\*z\*\*) \|/);
    assert.equal(written(out), out);
  }
});

test('a backslash in an attribute value is not doubled, except on a fence line, which reads it as an escape', () => {
  assert.equal(same('[b]{custom-style="C:\\styles"}'), '[b]{custom-style="C:\\styles"}');
  assert.match(same('```{k="a\\\\.b"}\nx\n```'), /k="a\\\\\.b"/);
});

test('a div keeps a class that ends in :::, and lines of ::: inside it close nothing', () => {
  same('::: note:::\ntext\n:::');
  same('::: {lang=ar}\n\n```\n:::\n```\n\n:::\n\nafter');
  same('::: {lang=ar}\n\n-   a\n\n    \\:::\n\n:::\n\nafter');
  same('::: {lang=ar}\n\n    :::\n\n:::\n\nafter');
});

test('a bracket without its partner in a picture caption is escaped', () => {
  const image = (alt) => serializeBlock(p(S.node('image', { src: 'a.png', alt })));
  assert.equal(image('a ] b [ c'), '![a \\] b \\[ c](a.png)');
  assert.equal(image('[x](y) \\] z'), '![[x](y) \\] z](a.png)');
});

test('breaks and spaces at the edges of a block are not written', () => {
  const br = S.node('hard_break');
  assert.equal(serializeBlock(p(br, S.text(' a '), br)), 'a');
  assert.equal(serializeBlock(S.node('heading', { level: 2 }, [S.text('a'), br, S.text('b #')])), '## a b \\#');
});

test('an empty nested item stays in its list, and a tight list stays tight', () => {
  for (const nested of [list(item(p())), list(item(p()), item(p(S.text('c'))))]) {
    const doc = S.node('doc', null, [list(item(p(S.text('a')), nested), item(p(S.text('b'))))]);
    const out = writeAll(doc);
    const read = parse(out).doc;
    assert.equal(read.childCount, 1, JSON.stringify(out));
    assert.equal(read.firstChild.childCount, 2, JSON.stringify(out));
  }
  // An empty item cannot start a list on the line after text: only there does a blank line part the two.
  same('- a\n  ```\n  code\n  ```\n- b\n  > quote\n- c\n  # head\n- d\n  - e');
});

test('task boxes and alerts stay as GitHub reads them', () => {
  assert.equal(written('- [ ] todo\n- [x] done'), '- [ ] todo\n- [x] done');
  assert.equal(written('> [!NOTE]\n> Take care.'), '> [!NOTE]\n> Take care.');
});

test('typed punctuation is read as typed', () => {
  const texts = ['[a](b)', '[a]: b', 'x <b> &amp; y', 'a {.x} b', '![a]', '~~a~~ __b__', '::: x', '1. a', '# a', '- a', '> a', '---', '===', 'a[^1]'];
  for (const text of texts) {
    const out = serializeBlock(p(S.text(text)));
    assert.equal(parse(out).doc.textContent, text, out);
    assert.equal(parse(out).doc.firstChild.type.name, 'paragraph', out);
  }
});

test('a span whose text a definition names is not read as that link', () => {
  const span = p(S.text('d', [S.mark('ws', { lang: 'fr' })]));
  const out = serializeBlock(span, parse('[d]: /u').references);
  assert.match(seen(`${out}\n\n[d]: /u`), /<p><span[^>]*>d<\/span><\/p>/, out);
});

test('a line that would draw a table is escaped where a list or quote indents it', () => {
  for (const delimiter of ['--- | ---', '|---|', ':-:', '-|']) {
    const paragraph = p(S.text('a | b'), S.node('hard_break'), S.text(delimiter));
    for (const doc of [paragraph, list(item(paragraph)), S.node('blockquote', null, [paragraph])]) {
      const out = serializeBlock(doc);
      let tables = 0;
      parse(out).doc.descendants((node) => void (tables += node.type.name === 'table'));
      assert.equal(tables, 0, JSON.stringify(out));
      assert.equal(parse(out).doc.textContent, `a | b${delimiter}`, JSON.stringify(out));
    }
  }
});

test('a backslash in an attribute value is read as it is on a div, a heading and a line of its own', () => {
  for (const source of ['::: {k="C:\\.x"}\ntext\n:::', '# a {k="C:\\.x"}', '{k="C:\\.x"}\ntext', '[a]{k="C:\\.x"}']) {
    const out = same(source);
    assert.ok(out.includes('k="C:\\.x"'), out);
  }
  // A code fence reads the backslash as an escape, so there it is written doubled.
  const code = same('```{k="C:\\\\.x"}\ny\n```');
  assert.ok(code.includes('k="C:\\\\.x"'), code);
});

test('a single-line document uses the host line ending until its text has one (#260)', async () => {
  const { LineIndex, parseFwmd } = await import('../dist/core.js');
  assert.equal(LineIndex.fromOriginal('hello', '\r\n').eol, '\r\n');
  assert.equal(LineIndex.fromOriginal('', '\r\n').eol, '\r\n');
  assert.equal(LineIndex.fromOriginal('hello\nworld', '\r\n').eol, '\n');
  assert.equal(LineIndex.fromOriginal('hello\r\nworld', '\n').eol, '\r\n');
  const crlf = parseFwmd('hello', undefined, { eol: '\r\n' });
  assert.equal(crlf.ok && crlf.eol, '\r\n');
  const lf = parseFwmd('hello\nworld', undefined, { eol: '\r\n' });
  assert.equal(lf.ok && lf.eol, '\n');
});
