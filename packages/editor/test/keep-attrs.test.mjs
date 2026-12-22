import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { Transform } from 'prosemirror-transform';
import { fwmdSchema, serializeFwmd } from '../dist/core.js';
import { editEveryBlock, html, parse } from './_fwmd-html.mjs';

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);

const FM = '---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n';

const FORMS = [
  'lang=ar',
  '.v',
  '.a',
  'dir=rtl',
  'lang=ar dir=rtl',
  'guid=aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  '#anchor',
  '.k1 .k2',
  'foo=bar',
  'data-x="a b"',
  'custom-style="My Style" p6=..',
  '#anchor .k1 lang=seh dir=ltr bold=on field=x',
];

// Every construct the plugin reads attributes on; `@` marks where the block goes.
const CONSTRUCTS = {
  span: '[kit]@ here',
  strong: '**kit**@ here',
  em: '*kit*@ here',
  strikethrough: '~~kit~~@ here',
  'inline code': '`kit`@ here',
  link: '[kit](u)@ here',
  autolink: '<http://example.org>@ here',
  picture: '![kit](p.jpg)@ here',
  'nested in span': '[**kit**@]{.outer} here',
  'span in bold': '**[kit]@** here',
  'bold in italic': '*one **two**@ three*',
  'code in bold': '**`kit`**@ here',
  'picture in link': '[![a](p.jpg)@](u) here',
  paragraph: 'Para one @',
  'paragraph ending in code': 'Para `one` @',
  'paragraph ending in bold': 'Para **one** @',
  heading: '## Head @',
  'setext heading': 'Head @\n====',
  'tight item': '- one @\n- two',
  'loose item': '- one @\n\n- two',
  'ordered item': '3. one @\n4. two',
  'second paragraph of item': '- one\n\n  two @',
  'bullet list': '- one\n- two\n\n@',
  'ordered list': '1. one\n2. two\n\n@',
  'nested list': '- a\n  - b\n\n  @',
  'quoted paragraph': '> quote @',
  'quoted list': '> - one\n> - two\n>\n> @',
  table: '| h | g |\n| --- | --- |\n| c | d |\n\n@',
  'header cell': '| h @ | g |\n| --- | --- |\n| c | d |',
  'body cell': '| h | g |\n| --- | --- |\n| c @ | d |',
  'aligned cell': '| h | g |\n| :--- | ---: |\n| c @ | d |',
  div: '::: @\n\nx\n\n:::',
  'gloss fence': '``` {.gloss @}\n\\tx a\n\\ge b\n```',
  'code fence': '``` {@}\nx = 1\n```',
  'code fence with info': '```js {@}\nx\n```',
  'horizontal rule': '--- @\n\nafter',
};

const BRACELESS = new Set(['gloss fence', 'code fence', 'code fence with info']);

describe('editing a block keeps every attribute, on every construct', () => {
  for (const [name, template] of Object.entries(CONSTRUCTS)) {
    test(name, () => {
      for (const form of FORMS) {
        const source = `${FM}${template.replace('@', BRACELESS.has(name) ? form : `{${form}}`)}\n`;
        const out = editEveryBlock(source);
        assert.equal(html(out).replaceAll('Z', ''), html(source), `${form}: ${JSON.stringify(out.slice(FM.length))}`);
      }
    });
  }
});

// mulberry32: a run is repeated by its seed.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WRAPPERS = [
  ['span', (s) => `[${s}]`, true],
  ['strong', (s) => `**${s}**`],
  ['em', (s) => `*${s}*`],
  ['strike', (s) => `~~${s}~~`],
  ['link', (s) => `[${s}](u)`],
];

function generate(seed) {
  const rnd = random(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const attrs = () => `{${pick(FORMS)}}`;
  let word = 0;
  const words = () => `w${++word}`;
  const inline = (depth, used) => {
    const roll = rnd();
    if (depth > 2 || roll < 0.25) return words();
    if (roll < 0.32) return `\`${words()}\`${rnd() < 0.7 ? attrs() : ''}`;
    if (roll < 0.37) return `![${words()}](p.jpg)${rnd() < 0.7 ? attrs() : ''}`;
    // Markdown has no link in a link, and one delimiter directly in itself changes its meaning.
    const [name, wrap, bare] = pick(WRAPPERS.filter(([n]) => n === 'span' || !used.has(n)));
    // Nor do two spans with the same attributes, one in the other, say more than one does.
    const form = pick(FORMS.filter((x) => !used.has(x)));
    const next = new Set([...used, name, form]);
    const inner = [words(), inline(depth + 1, next), words()].slice(rnd() < 0.5 ? 0 : 1, rnd() < 0.5 ? 3 : 2).join(' ');
    return wrap(inner) + (bare || rnd() < 0.7 ? `{${form}}` : '');
  };
  const line = () => [words(), inline(0, new Set()), inline(0, new Set()), words()].join(' ');
  const tail = () => (rnd() < 0.6 ? ` ${attrs()}` : '');
  const block = () =>
    pick([
      () => line() + tail(),
      () => `## ${line()}${tail()}`,
      () => `- ${line()}${tail()}\n- ${line()}${tail()}${rnd() < 0.5 ? `\n\n${attrs()}` : ''}`,
      () => `> ${line()}${tail()}`,
      () => `| ${line()}${tail()} | ${words()} |\n| --- | --- |\n| ${line()}${tail()} | ${words()} |`,
      () => `::: ${attrs()}\n\n${line()}${tail()}\n\n:::`,
    ])();
  return FM + [block(), block(), block()].join('\n\n') + '\n';
}

test('seeded random nesting keeps every attribute through an edit of every block', () => {
  for (let seed = 1; seed <= 3 * SEEDS; seed++) {
    const source = generate(seed);
    const out = editEveryBlock(source);
    assert.equal(
      html(out).replaceAll('Z', ''),
      html(source),
      `seed ${seed}\n${source.slice(FM.length)}--- became ---\n${out.slice(FM.length)}`,
    );
  }
});

test('typing in one block leaves every other block as it was written', () => {
  for (let seed = 1; seed <= 0.3 * SEEDS; seed++) {
    const source = generate(seed);
    const parsed = parse(source);
    const ends = [];
    parsed.doc.descendants((node, pos) => {
      if (node.isTextblock && node.content.size > 0) ends.push(pos + node.nodeSize - 1);
    });
    for (const end of ends) {
      const doc = new Transform(parsed.doc).insert(end, fwmdSchema.text('Z')).doc;
      const out = serializeFwmd(doc, parsed).markdown;
      assert.equal(html(out).replaceAll('Z', ''), html(source), `seed ${seed}\n${out.slice(FM.length)}`);
    }
  }
});

test('positions after attributed constructs still point at their text', () => {
  for (let seed = 1; seed <= 0.5 * SEEDS; seed++) {
    const source = generate(seed);
    const parsed = parse(source);
    parsed.doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (const m of node.text.matchAll(/w\d+/g)) {
        const at = parsed.sourceMap.pmToMd(pos + m.index);
        assert.equal(source.slice(at, at + m[0].length), m[0], `seed ${seed}\n${source.slice(FM.length)}`);
      }
    });
  }
});
