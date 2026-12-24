import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFwmd, serializeFwmd, fwmdSchema as s } from '../dist/core.js';

const blocks = {
  paragraph: () => s.node('paragraph', null, s.text('after')),
  gloss: () => parseFwmd('::: {.gloss}\nbot\nman\n:::\n').doc.child(0),
  'language section': () => s.node('fenced_div', { lang: 'seh', fence: ':::' }, s.node('paragraph', null, s.text('after'))),
};
const sources = {
  top: '::: a\nkeep   *this*\n',
  nested: ':::: a\n::: b\nkeep   *this*\n',
  'same fences': '::: a\n::: b\nkeep   *this*\n',
  'open code fence': '::: a\n```\nkeep   *this*\n',
  'open comment': '::: a\nkeep   *this*\n\n<!--\n',
  quote: '> ::: a\n> keep   *this*\n',
  list: '- ::: a\n  keep   *this*\n',
  'div ending in list div': '::: a\n- ::: b\n  keep\n',
  'div ending in nested list div': '::: a\n- outer\n  - ::: b\n    keep\n',
};

const insert = (doc, at, node) => doc.copy(doc.content.cut(0, at).addToEnd(node).append(doc.content.cut(at)));

for (const [where, src] of Object.entries(sources)) {
  for (const [what, make] of Object.entries(blocks)) {
    test(`a ${what} added after an unclosed div (${where}) stays outside it`, () => {
      const parsed = parseFwmd(src);
      const added = make();
      const doc = insert(parsed.doc, parsed.doc.content.size, added);
      const saved = serializeFwmd(doc, parsed);
      const again = parseFwmd(saved.markdown).doc;
      assert.equal(again.childCount, doc.childCount, saved.markdown);
      assert.equal(again.lastChild.type.name, added.type.name, saved.markdown);
      assert.equal(again.lastChild.textContent, added.textContent, saved.markdown);
      assert.ok(saved.markdown.startsWith(src.trimEnd()), saved.markdown); // the author's text is untouched
      // the host applies blockChanges, not `markdown`
      let host = src;
      for (const c of [...saved.blockChanges].reverse()) host = host.slice(0, c.from) + c.insert + host.slice(c.to);
      assert.equal(host, saved.markdown);
      assert.equal(serializeFwmd(saved.doc, saved).markdown, saved.markdown);
    });
  }

  test(`an unclosed div with nothing after it stays as written (${where})`, () => {
    const parsed = parseFwmd(src);
    assert.equal(serializeFwmd(parsed.doc, parsed).markdown, src);
    const before = insert(parsed.doc, 0, blocks.paragraph());
    assert.equal(serializeFwmd(before, parsed).markdown, `after\n\n${src}`);
  });
}
