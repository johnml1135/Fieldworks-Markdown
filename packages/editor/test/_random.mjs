/** Seeded random documents and edits for the undo and content tests. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const root = new URL('../../../', import.meta.url).pathname;

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (list) => list[int(list.length)];
  return { next, int, pick };
}

/** The repository's own Markdown files. */
export function repoMarkdown() {
  return execFileSync('git', ['-C', root, 'ls-files', '*.md'], { encoding: 'utf8' })
    .split('\n')
    .filter((name) => name)
    .map(readRepoFile);
}

export function readRepoFile(name) {
  return { name, text: fs.readFileSync(root + name, 'utf8') };
}

const BLOCKS = [
  'alpha beta\ngamma delta',
  'an _em_ and __strong__ word',
  'an *em* and **strong** word',
  'see [the docs][d] and [d] now',
  '[d]: http://a.org/x "T"',
  '[n]: /n',
  'claim[^1] here',
  '[^1]: Ibid.',
  '- [ ] todo\n- [x] done',
  '- a\n  - b\n- c',
  '1. one\n1. two',
  'Setext\n------',
  '## Closed ##',
  '| A    |    B |\n|:-----|-----:|\n| one  |    2 |',
  '| a | b |\n|---|---|\n| 1 | 2 | 3 |',
  'x **see `code` now** y',
  '> [!NOTE]\n> Take care.',
  '> quoted\nlazy line',
  'line one\\\nline two',
  'x &amp;copy; y and &copy; [u](http://a.org/b\\(c)',
  'see [x](./தமிழ்.md) <http://e.org/a_b>',
  '```js\nx = 1\n```',
  '    indented',
  '```{.gloss}\n\\tx  mbuzi\n\\ge  goat\n```',
  'Say [mbuzi]{.v} now.',
  '::: {lang=fr}\n\nbonjour le monde\n\n:::',
  '<div>\n<p>hi</p>\n</div>',
  '---',
  '{lang=fr}\n# Titre',
  '{lang=fr}\n\nun paragraphe',
  '{.v #q}\n- un\n- deux',
  '{lang=ar}\n| c |\n|---|\n| d |',
  '{lang=de}',
  '{lang=es}\n> cite',
  '{lang=pt}\n***',
  '- item\n\n  {lang=it}\n\n- next',
  'end form {lang=fr}',
];

export function generate(r) {
  const blocks = Array.from({ length: 2 + r.int(8) }, () => r.pick(BLOCKS));
  let text = blocks.join(r.next() < 0.2 ? '\n\n\n' : '\n\n') + (r.next() < 0.7 ? '\n' : '');
  if (r.next() < 0.2) text = `---\nfwmd: 1\nvernacular: seh\n---\n\n${text}`;
  if (r.next() < 0.15) text = text.replace(/\n/g, '\r\n');
  if (r.next() < 0.1) text = '\uFEFF' + text;
  return text;
}

const WORDS = ['Zq', ' ', 'x y', '*', '_', '[ ]', '&copy;', '|', 'தமிழ்', '# ', '- '];

/** A text change somewhere in `text`, as a quick fix or an outside edit would make it. */
export function textEdit(r, text) {
  const words = [...text.matchAll(/\p{L}{3,}/gu)];
  if (words.length === 0 || r.next() < 0.1) return { from: text.length, to: text.length, insert: `\n\nadded ${r.int(1000)}\n` };
  const w = r.pick(words);
  return { from: w.index, to: w.index + w[0].length, insert: `${r.pick(['wrong', 'fixed', 'Zq'])}${r.int(100)}` };
}

export const randomWord = (r) => r.pick(WORDS);
