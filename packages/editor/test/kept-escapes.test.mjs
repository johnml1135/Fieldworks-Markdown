/** An edited block keeps what its source meant where the editor shows two meanings alike. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { Transform } from 'prosemirror-transform';

import { fwmdSchema as S, serializeFwmd } from '../dist/core.js';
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
