/** No character of a text is taken for another: the private-use ones, which minority-script fonts use, above all. */
import assert from 'node:assert/strict';
import test from 'node:test';

import MarkdownIt from 'markdown-it';
import { Transform } from 'prosemirror-transform';

import fwmd, { check } from 'markdown-it-fwmd';
import { readBlock, readContext } from 'markdown-it-fwmd/runs';

import { fwmdSchema as S, serializeFwmd } from '../dist/core.js';
import { docToAlt } from '../dist/nodeviews/image-nodeview.js';
import { parse } from './_meaning.mjs';

const md = new MarkdownIt({ html: true }).use(fwmd);

/** U+E000 to U+F8FF in four strings, each with a `{` of its own; and U+0000, which is read as U+FFFD. */
const PRIVATE = Array.from({ length: 0xf900 - 0xe000 }, (_, i) => String.fromCharCode(0xe000 + i)).join('');
const STRINGS = [0, 1600, 3200, 4800].map((at) => PRIVATE.slice(at, at + 1600)).concat('a\0b');

const PLACES = {
  text: (s) => `${s} \\{ and [x]{ y\n`,
  caption: (s) => `![${s} \\{](a.png)\n`,
  link: (s) => `[${s}](u) end\n`,
  heading: (s) => `# ${s}\n`,
  cell: (s) => `| ${s} | b |\n| --- | --- |\n`,
  gloss: (s) => '```gloss\n\\tx ' + s + '\n\\ge g\n```\n',
};

const read = (source) => readBlock(source, { context: readContext(source), offset: 0 });

/** `source`, edited: `Z` typed after the string, or in the caption, or a tier added to the gloss. */
function edited(source, shown) {
  const prev = parse(source);
  let edit;
  prev.doc.descendants((node, pos) => {
    if (edit) return false;
    const doc = new Transform(prev.doc);
    if (node.isText && node.text.includes(shown)) edit = doc.insert(pos + node.nodeSize, S.text('Z', node.marks)).doc;
    else if (node.type.name === 'image') {
      const caption = S.topNodeType.create(null, parse(node.attrs.alt).doc.firstChild);
      const typed = new Transform(caption).insert(caption.content.size - 1, S.text('Z')).doc;
      edit = doc.setNodeMarkup(pos, null, { ...node.attrs, alt: docToAlt(typed) }).doc;
    } else if (node.type.name === 'gloss_block') {
      edit = doc.setNodeMarkup(pos, null, { ...node.attrs, raw: `${node.attrs.raw}\n\\ft Z` }).doc;
    }
    return true;
  });
  assert.ok(edit, source);
  return serializeFwmd(edit, prev).markdown;
}

for (const [place, source] of Object.entries(PLACES)) {
  test(`private-use characters and U+0000 are kept in a ${place}`, () => {
    for (const string of STRINGS) {
      const text = source(string);
      const shown = string.replace('\0', '\uFFFD');
      const html = md.render(text);
      assert.ok(html.includes(shown), 'render');
      assert.ok(!html.includes('\0'), 'no U+0000 rendered');
      assert.doesNotMatch(JSON.stringify(check(text)), /\\u0000/, 'check');

      const { runs } = read(text);
      const all = runs.map((r) => r.text).join('');
      if (place !== 'caption') assert.ok(all.includes(shown), 'readBlock');
      assert.ok(!all.includes('\0'), 'no U+0000 in a run');
      for (const run of runs) {
        for (const [at, from, length, size] of run.map) {
          if (from >= 0 && length === size) assert.equal(text.slice(from, from + size).replace(/\0/g, '\uFFFD'), run.text.slice(at, at + length));
        }
      }

      const prev = parse(text);
      assert.equal(serializeFwmd(prev.doc, prev).markdown, text, 'unchanged save');
      const saved = edited(text, shown);
      assert.ok(saved.includes(shown), 'edit');
      assert.ok(saved.includes('Z') && !saved.includes('\0'));
      // the `{`s of the line are still braces
      if (place === 'text') assert.ok(md.render(saved).includes('{ and [x]{ y'), saved);
      if (place === 'caption') assert.ok(saved.includes(`${shown} \\{Z](`), saved);
    }
  });
}

test('an escaped brace in a text is not the same character as U+E000', () => {
  assert.equal(md.render('a\uE000b {\n'), '<p>a\uE000b {</p>\n');
});
