/** An edited block keeps what its source meant where the editor shows two meanings alike. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { Transform } from 'prosemirror-transform';

import { fwmdSchema as S, serializeFwmd } from '../dist/core.js';
import { open } from './_operate.mjs';
import { parse, seen } from './_meaning.mjs';

/** `source` after typing `Z` before the last character of its first block. */
function typed(source) {
  const prev = parse(source);
  const first = prev.doc.firstChild;
  const at = first.content.size;
  const block = first.replace(at - 1, at - 1, first.type.create(null, S.text('Z')).slice(0, 1));
  return serializeFwmd(prev.doc.copy(prev.doc.content.replaceChild(0, block)), prev);
}

test('escaped ^ and ~ stay escaped, and bare ones stay bare', () => {
  for (const [source, written] of [
    ['a\\^b\\^ end\n', 'a\\^b\\^ enZd\n'],
    ['H\\~2\\~O end\n', 'H\\~2\\~O enZd\n'],
    ['x^2^ and H~2~O, a\\^b\\^ end\n', 'x^2^ and H~2~O, a\\^b\\^ enZd\n'],
    ['**a\\^b\\^** [c\\~d\\~]{lang=fr} end\n', '**a\\^b\\^** [c\\~d\\~]{lang=fr} enZd\n'],
  ]) {
    assert.equal(typed(source).markdown, written);
  }
  const prev = parse('| a\\^b\\^ | cd |\n| --- | --- |\n');
  let at;
  prev.doc.descendants((node, pos) => {
    if (node.text === 'cd') at = pos + 1;
  });
  const doc = new Transform(prev.doc).insert(at, S.text('Z')).doc;
  assert.equal(serializeFwmd(doc, prev).markdown, '| a\\^b\\^ | cZd |\n| --- | --- |\n');
});

test('emphasis beside a word that ends in a combining mark or joiner adds no space', () => {
  for (const [word, mark] of [
    ['\u0BA4\u0BAE\u0BBF\u0BB4\u0BCD', 'strong'],
    ['\u0915\u093F', 'strong'],
    ['cafe\u0301', 'em'],
    ['ab\u200C', 'strong'],
  ]) {
    const source = `${word}(x) y\n`;
    const prev = parse(source);
    const from = 1 + word.length;
    const doc = new Transform(prev.doc).addMark(from, from + 3, S.mark(mark)).doc;
    const { markdown, rewritten } = serializeFwmd(doc, prev);
    assert.deepEqual(rewritten, [], markdown);
    assert.equal(parse(markdown).doc.textContent, `${word}(x) y`, markdown);
    assert.match(seen(markdown), new RegExp(`<${mark}>\\(x\\)</${mark}>`));
  }
});

test('an edited setext heading with a break tells the host that the break is gone', () => {
  const source = 'Title\\\ntwo\n---\n';
  // a plain edit spliced into the source keeps the break; in the editor, typing takes the break out
  assert.deepEqual(typed(source).rewritten, []);
  assert.equal(typed(source).markdown, 'Title\\\ntwZo\n---\n');
  const told = [];
  const h = open(source, { onRewrite: (block) => told.push(block) });
  try {
    h.view.dispatch(h.view.state.tr.insertText('Z', 2));
    assert.equal(h.text(), '## TZitle two\n');
    assert.deepEqual(told.map((r) => [r.type, r.line]), [['heading', 1]]);
    h.view.dispatch(h.view.state.tr.insertText('Z', 2));
    assert.equal(told.length, 1);
  } finally {
    h.destroy();
  }
});

test('an address or title holding what reads as an entity keeps it', () => {
  for (const source of [
    '[x](a&amp;copy;) end\n',
    '[x](a "b &amp;copy; c") end\n',
    '![x](a&amp;#38;.png) end\n',
  ]) {
    const { markdown } = typed(source);
    assert.equal(seen(markdown.replace('Z', '')), seen(source), markdown);
  }
});

test('text with an escaped ^ or ~ made code is one code span, without the backslashes', () => {
  const h = open('H\\~2\\~O and a\\^b\\^ end\n');
  try {
    const { state } = h.view;
    h.view.dispatch(state.tr.addMark(1, state.doc.child(0).nodeSize - 1, state.schema.marks.code.create()));
    assert.equal(h.text(), '`H~2~O and a^b^ end`\n');
  } finally {
    h.destroy();
  }
});

test('an escaped brace before blocks opens, and reads the same once its line is edited', () => {
  // The reader looped where the blocks end the text; ` end` is the plain case beside it.
  for (const source of ['a \\{.v}{.v}', 'a \\{lang=ta}{lang=ta}'].flatMap((t) => [`${t}\n`, `${t} end\n`])) {
    const prev = parse(source);
    assert.equal(serializeFwmd(prev.doc, prev).text, source);
    const { markdown } = typed(source);
    assert.equal(seen(markdown.replace('Z', '')), seen(source), markdown);
  }
});

test('an edited line keeps the escape of a brace that would open a block with what is written after it', () => {
  for (const source of [
    '[w]\\{lang=ta}{k=v} end\n',
    '# a \\{lang=ta}{lang=ta}\n',
    'a \\{.v **}** end\n',
    '*a \\{lang=ta*}{.v} end\n',
    '| [w]\\{lang=ta}{k=v} end |\n| --- |\n',
    '- a \\{lang=ta}{lang=ta} end\n',
    'a \\{k="**x**"} end\n',
    // the brace right after an emphasis: no space may come between them
    'a \\*_:]_{-y){a end\n',
  ]) {
    const prev = parse(source);
    let at;
    prev.doc.descendants((node, pos) => {
      if (at === undefined && node.isText) at = pos + 1;
    });
    const { markdown } = serializeFwmd(new Transform(prev.doc).insert(at, S.text('Z', prev.doc.resolve(at).marks())).doc, prev);
    assert.equal(seen(markdown.replace('Z', '')), seen(source), markdown);
  }
});
