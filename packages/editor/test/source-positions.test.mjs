import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';

import { decodeHTMLStrict } from 'entities';
import { EditorState } from 'prosemirror-state';

import { fwmdSchema, getBlockRuns, serializeFwmd } from '../dist/core.js';
import { parse } from './_fwmd-html.mjs';

const SEEDS = Number(process.env.FWMD_FUZZ_SEEDS ?? 200);

/** Whether this stretch of source is a way of writing the character. */
function writes(source, char) {
  if (source === char || source === `\\${char}`) return true;
  if (source.startsWith('&')) return decodeHTMLStrict(source).includes(char);
  if (char === '\n') return source === '\r\n';
  // A line ending, with the next line's markers and indentation, reads as a space. What a list or footnote leaves of a tab
  // it uses in part reads as spaces too.
  return char === ' ' && (source === '\t' || /^ *(?:\\|)?\r?\n[ \t>]*$/.test(source));
}

/** Every character of every textblock maps to source that writes it, in order. */
function check(source, label = '') {
  const { doc, sourceMap } = parse(source);
  let characters = 0;
  let done = 0;
  let previous = 0;
  doc.descendants((node, pos) => {
    if (node.type.name === 'front_matter') return false;
    if (!node.isText) return true;
    for (let i = 0; i < node.text.length; i++) {
      const code = node.text.charCodeAt(i);
      const from = sourceMap.pmToMd(pos + i, 1);
      const to = sourceMap.pmToMd(pos + i + 1, -1);
      const written = source.slice(from, to);
      assert.ok(
        writes(written, node.text[i]),
        `${label}character ${JSON.stringify(node.text[i])} maps to ${JSON.stringify(written)} at ${from} in ${JSON.stringify(source)}`,
      );
      // The two units of one reference (an astral character, say) share its source.
      const shared = from === previous && to === done;
      const secondHalf = code >= 0xdc00 && code <= 0xdfff;
      assert.ok(shared || secondHalf || from >= done, `${label}positions go back at ${from} in ${JSON.stringify(source)}`);
      previous = from;
      done = to;
      characters++;
    }
    return true;
  });
  return characters;
}

test('named, numeric and astral character references', () => {
  check('&eacute;cat sat');
  check('a&#x1F600;b &#128512; &Alpha;&beta;&frac12; &NotEqualTilde; &ThickSpace; &#0; &#xD800; &nosuch; &amp;amp;');
});

test('inline code across a line leaves every later mark in place', () => {
  check('see `foo(a,\nb)` then **these** words');
  check('> see `foo(a,\n> b)` then **these** words');
  check('- see `foo(a,\n     b)` then *these* words');
  check('x `\nfoo\n` y **z**');
  check('| `a\\|b` then |\n| --- |');
  check('> a <span\n> data-x="1">tag</span> then these');
  const { doc, sourceMap } = parse('see `foo(a,\nb)` then **these** words');
  let at = -1;
  doc.descendants((n, p) => {
    if (n.isText && n.text === 'these') at = p;
  });
  assert.equal(sourceMap.pmToMd(at), 'see `foo(a,\nb)` then **'.length);
});

test('a line break in inline code and half of an emoji do not map to nothing or inside a reference', () => {
  const broken = parse('`a\nb`').sourceMap;
  assert.deepEqual(broken.pmRangeToMd(2, 3), { from: 2, to: 3 });
  const source = 'a&#x1F600;b';
  const emoji = parse(source).sourceMap;
  for (const [from, to] of [[2, 3], [3, 4], [2, 4]]) {
    const range = emoji.pmRangeToMd(from, to);
    assert.equal(source.slice(range.from, range.to), '&#x1F600;');
  }
});

test('a span in a link, with a picture or the braces of bold after it, leaves later text in place (#135)', () => {
  check('**[[one]{.a}](u){#i .k}**{p=q} two three');
  check('[[one]{foo=bar}](u)![pic](p) two');
  check('~~[[one]{.a}](u){.k}~~ **![pic](p){dir=rtl} two**{.b} three');
  check('one [[[two]{.a}](u){.k}]{lang=ar} three {.a}');
  check('[one][r]{.a} <http://x.y>{.b} two\n\n[r]: /u');
});

test('lines behind the prefixes of containers, and braces after a picture that are text', () => {
  check('- ```\n  one\n\n  two\n  ```\n\n  after\n');
  check('1. > ~~~\n   > one\n   > ~~~\n   > after\n');
  check('- ```\n  ```\n\n  after\n\n- ```\n\n  ```\n  then\n');
  check('> ```\n> nothing closes\n\n```\nnext\n```\n');
  check('::: note\n> ```\n> nothing closes\n\n```\nnext\n```\n:::\n');
  check('- > ```\n  > nothing closes\n\n  ```\n  next\n  ```\n');
  check('::: note\n> ```\n\n```\nnext\n```\n:::\n');
  check('::: note\n> ```\n\n> ```\n> next\n> ```\n:::\n');
  check('::: note\n- ```\n\n```\nnext\n```\n:::\n');
  check('> ```\n>\n> ```\n> then\n');
  check('-     indented\n      code\n\n  after\n');
  check('- item\n\n\t\tcode after tabs\n\nafter\n');
  check('- item[^a]\n\n\t[^a]: in a list,  \n\tand on   \n\nafter\n');
  check('- ```\r\n  one\r\n  two\r\n  ```\r\n');
  check("![i](i.png){field=''} {p6=x} after\n\n![i](i.png){.a} {not one} after\n");
});

const root = join(import.meta.dirname, '../../..');

/** Every Markdown file of the repository. */
function documents(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return /^(node_modules|dist|\..*)$/.test(entry.name) ? [] : documents(path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

test("every character of the repository's documents maps to where it is written", () => {
  let characters = 0;
  for (const file of documents(root)) characters += check(readFileSync(file, 'utf8'), `${relative(root, file)}: `);
  assert.ok(characters > 100_000, `${characters} characters`);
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

function generate(seed) {
  const rnd = random(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const atom = () =>
    pick([
      () => pick(['cat', 'sat', 'a', 'é', 'ŋuma', '😀', 'x.y', '(a)', '"q"']),
      () => pick(['&eacute;', '&amp;', '&lt;', '&nbsp;', '&hellip;', '&Alpha;', '&copy;', '&NotEqualTilde;', '&#233;', '&#x1F600;', '&nosuch;']),
      () => pick(['\\*', '\\_', '\\[', '\\`', '\\\\', '\\&amp;', 'a & b', 'x_y']),
      () => `\`${pick(['a b', 'a\nb', 'foo(a,\nb)', 'x\n y', '&amp;', 'a\\b', '\nz\n', ' p '])}\``,
    ])();
  const inline = (depth, used) => {
    const roll = rnd();
    if (depth > 1 || roll < 0.6) return atom();
    const [name, open, close] = pick(
      [
        ['strong', '**', '**'],
        ['em', '*', '*'],
        ['strike', '~~', '~~'],
        ['span', '[', ']{lang=seh}'],
        ['link', '[', '](u){k="a } b"}'],
      ].filter(([n]) => !used.has(n)),
    );
    const next = new Set([...used, name]);
    return `${open}w ${inline(depth + 1, next)}${pick([' ', '\n'])}w${close}${rnd() < 0.3 ? '{.k}' : ''}`;
  };
  const line = () => Array.from({ length: 2 + Math.floor(rnd() * 5) }, () => inline(0, new Set())).join(pick([' ', ' ', '\n']));
  const oneLine = () => line().replace(/\n/g, ' ');
  const prefixed = (first, rest, text) => first + text.split('\n').join(`\n${rest}`);
  const block = () =>
    pick([
      line,
      () => `## ${oneLine()}`,
      () => prefixed('> ', '> ', line()),
      () => `${prefixed('- ', '  ', line())}\n${prefixed('- ', '  ', line())}`,
      () => prefixed('1. ', '   ', line()),
      () => `| ${oneLine()} | b |\n| --- | --- |\n| c | ${oneLine()} |`,
      () => `::: {lang=seh}\n\n${line()}\n\n:::`,
    ])();
  return [block(), block(), block()].join('\n\n') + '\n';
}

test('every character of generated documents maps to where it is written', () => {
  let characters = 0;
  for (let seed = 1; seed <= 5 * SEEDS; seed++) characters += check(generate(seed), `seed ${seed}: `);
  assert.ok(characters > 100 * SEEDS, `${characters} characters`);
});

// #98, seed 820: the span sorts before the link and strikethrough around it, which do not close and open again.
test('text after a span inside struck link text maps to where it is written', () => {
  const src = 'w34 [~~w36 [w38]{guid=aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa}~~{.v}](u){lang=ar dir=rtl} **![w43](p.jpg){.v}** word {foo=bar}';
  const { doc, sourceMap } = parse(src);
  let at = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text.includes('word')) at = pos + node.text.indexOf('word');
  });
  assert.equal(sourceMap.pmToMd(at), src.indexOf('word'));
  assert.equal(sourceMap.mdToPm(src.indexOf('word')), at);
});

// PR #211 P2: escaped-bracket footnote labels must survive edits in buildStandaloneBlockRuns.
test('escaped-bracket footnote label maps accurately after edit via serializeFwmd', () => {
  const src = 'Hi [^a\\]b] after\n\n[^a\\]b]: note\n';
  const parsed = parse(src);
  let afterPos = -1;
  parsed.doc.descendants((node, pos) => {
    if (node.isText && node.text.includes('after')) afterPos = pos + node.text.indexOf('after');
  });
  assert.ok(afterPos >= 0);
  const tr = EditorState.create({ doc: parsed.doc }).tr.insertText('later', afterPos, afterPos + 'after'.length);
  const ser = serializeFwmd(tr.doc, parsed);
  let laterPos = -1;
  tr.doc.descendants((node, pos) => {
    if (node.isText && node.text.includes('later')) laterPos = pos + node.text.indexOf('later');
  });
  assert.equal(ser.markdown, 'Hi [^a\\]b] later\n\n[^a\\]b]: note\n');
  assert.equal(ser.sourceMap.pmToMd(laterPos), ser.markdown.indexOf('later'));
});

// PR #211 P2: uncached getBlockRuns must preserve link/image reference definitions.
test('getBlockRuns resolves reference links and images on uncached nodes', () => {
  const cases = [
    {
      name: 'full ref link',
      src: '[click][r] after\n\n[r]: https://example.com\n',
      raw: '[click][r] after',
      expected: [
        { pmRelFrom: 1, pmRelTo: 6, mdRelFrom: 1, mdRelTo: 6 },
        { pmRelFrom: 6, pmRelTo: 12, mdRelFrom: 10, mdRelTo: 16 },
      ],
    },
    {
      name: 'collapsed ref link',
      src: '[click][] after\n\n[click]: https://example.com\n',
      raw: '[click][] after',
      expected: [
        { pmRelFrom: 1, pmRelTo: 6, mdRelFrom: 1, mdRelTo: 6 },
        { pmRelFrom: 6, pmRelTo: 12, mdRelFrom: 9, mdRelTo: 15 },
      ],
    },
    {
      name: 'shortcut ref link',
      src: '[click] after\n\n[click]: https://example.com\n',
      raw: '[click] after',
      expected: [
        { pmRelFrom: 1, pmRelTo: 6, mdRelFrom: 1, mdRelTo: 6 },
        { pmRelFrom: 6, pmRelTo: 12, mdRelFrom: 7, mdRelTo: 13 },
      ],
    },
    {
      name: 'formatted full ref link',
      src: '[*click*][r] after\n\n[r]: https://example.com\n',
      raw: '[*click*][r] after',
      expected: [
        { pmRelFrom: 1, pmRelTo: 6, mdRelFrom: 2, mdRelTo: 7 },
        { pmRelFrom: 6, pmRelTo: 12, mdRelFrom: 12, mdRelTo: 18 },
      ],
    },
    {
      name: 'ref image',
      src: '![alt][img] after\n\n[img]: https://example.com/a.png\n',
      raw: '![alt][img] after',
      expected: [
        { pmRelFrom: 1, pmRelTo: 2, mdRelFrom: 0, mdRelTo: 11 },
        { pmRelFrom: 2, pmRelTo: 8, mdRelFrom: 11, mdRelTo: 17 },
      ],
    },
    {
      name: 'code span with ref-like syntax does not mask literal',
      src: '`[click][r]` [click][r] after\n\n[r]: https://example.com\n',
      raw: '`[click][r]` [click][r] after',
      expected: [
        { pmRelFrom: 1, pmRelTo: 11, mdRelFrom: 1, mdRelTo: 11 },
        { pmRelFrom: 11, pmRelTo: 12, mdRelFrom: 12, mdRelTo: 13 },
        { pmRelFrom: 12, pmRelTo: 17, mdRelFrom: 14, mdRelTo: 19 },
        { pmRelFrom: 17, pmRelTo: 23, mdRelFrom: 23, mdRelTo: 29 },
      ],
    },
  ];
  for (const { name, src, raw, expected } of cases) {
    const parsed = parse(src);
    const cachedRuns = getBlockRuns(parsed.doc.firstChild, raw);
    const freshNode = fwmdSchema.nodeFromJSON(parsed.doc.firstChild.toJSON());
    const runs = getBlockRuns(freshNode, raw);
    for (const run of runs) {
      assert.ok(run.pmRelTo <= freshNode.nodeSize, `${name}: pmRelTo ${run.pmRelTo} > nodeSize ${freshNode.nodeSize}`);
    }
    assert.deepEqual(runs, cachedRuns, `${name} (matches cached)`);
    assert.deepEqual(runs, expected, name);
  }
});
