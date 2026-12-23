/**
 * What a saved file means, whatever its style: shared by meaning.test.mjs and, for Pandoc, by
 * conformance/test_writer_meaning.py, which runs this file to get its before and after texts.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

import { decodeHTML } from 'entities';
import { EditorState } from 'prosemirror-state';

import { fwmdSchema, parseFwmd, serializeFwmd, serializeBlock } from '../dist/core.js';
import { html } from './_fwmd-html.mjs';
import { repoMarkdown } from './_random.mjs';

/** The writer under test. A second writer is run through these tests by changing this one function. */
export const write = (doc, prev) => serializeFwmd(doc, prev).markdown;

export function parse(source) {
  const parsed = parseFwmd(source);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed;
}

/** `source` with every block written by the writer: new nodes, and no earlier text to copy from. */
export const rewrite = (source) => {
  const { doc, references } = parse(source);
  // Footnote definitions are blocks and are written; link definitions are not, so links come out direct.
  const notes = Object.fromEntries(Object.entries(references).filter(([label]) => label.startsWith('\n^')));
  return `${doc.content.content.map((node) => serializeBlock(node, notes)).filter(Boolean).join('\n\n')}\n`;
};

export const TYPED = 'Zqxj';

/** Where to type in each textblock: the position, the top-level block it is in, and a name that survives edits elsewhere. */
export function places(doc) {
  const found = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock || !node.textContent.trim() || !node.firstChild.isText) return true;
    let at = pos + 1 + Math.ceil(node.firstChild.nodeSize / 2);
    if (node.type.name === 'note_def') {
      // A footnote definition holds its source: type in its first word, not in the label or a code fence.
      const word = /\]:[ \t]*\p{L}/u.exec(node.textContent);
      if (!word) return false;
      at = pos + 1 + word.index + word[0].length;
    }
    found.push({ at, top: doc.resolve(pos).index(0), name: node.textContent.slice(0, 40) });
    return false;
  });
  return found;
}

export const typeAt = (doc, ...at) => {
  const tr = EditorState.create({ doc }).tr;
  for (const pos of at.sort((a, b) => b - a)) tr.insertText(TYPED, pos);
  return tr.doc;
};

/** markdown-it-fwmd's HTML as a reader sees it: attributes kept, white space outside `<pre>` folded. */
export const seen = (source) =>
  html(source)
    .split(/(<pre[\s\S]*?<\/pre>)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\s+/g, ' ').replace(/ ?<br[^>]*> ?/g, '<br>')))
    .join('');

const words = (text) => {
  const count = new Map();
  for (const [word] of decodeHTML(text).normalize('NFC').matchAll(/[\p{L}\p{N}\p{M}]+/gu)) count.set(word, (count.get(word) ?? 0) + 1);
  return count;
};

/** The words `before` has more of than `after`. */
export function wordsGone(before, after) {
  const now = words(after);
  return [...words(before)].filter(([word, n]) => (now.get(word) ?? 0) < n).map(([word]) => word);
}

/** Task boxes and alerts as GitHub reads them: plain text to our renderers, which would not miss an escape. */
export const gitHubMarks = (text) => [...text.matchAll(/^[ \t>]*(?:(?:[-+*]|\d+\.) \[[ xX]\] |> ?\[!\w+\])/gm)].length;

/** Inputs for what the fixtures and our docs may not hold: the attributes a reader sees, and the authors' styles. */
export const EXTRA = Object.entries({
  attributes:
    '---\nfwmd: 1\nvernacular: seh\n---\n\n## Title {#t .big}\n\n[مرحبا]{lang=ar dir=rtl} and [palit](/lexicon/palit(2) "T"){.name guid=7d2c9a10}.\n\n' +
    '::: {lang=ar dir=rtl #d .note}\n\nمرحبا\n\n:::\n\n```{.gloss #ex}\n\\tx-seh  ndapalita\n\\mb-seh  nda- pa-\n\\ge-en   1SG- PST-\n\\ft-en   \'I bought.\'\n```\n\n' +
    '![A *hut*](pictures/hut.jpg){.wide width=50%}\n\n{lang=fr #p}\n\n| a |\n|---|\n| [b]{.v} |\n\n```{.python #c}\nx =  1\n\n\n```\n',
  styles:
    'intro\n\n[d]: http://a.org/a "T"\n\nsee [the docs][d] and [d] now <http://e.org/a_b> [x](./தமிழ்.md) [y](http://a.org/b\\(c)\n\n' +
    'an _em_ and __strong__ word, x **see `code` now** y, *a `b` c*, x &amp;copy; y &copy;\n\nalpha beta\ngamma delta\nline one\\\ntwo\n\n' +
    'Sub title\n---\n\n## Closed ##\n\n3) three\n4) four\n\n- a\n  - b\n  - c\n- d\n\n> quoted line\nlazy continuation\n\n' +
    '| A    |    B |\n|:-----|-----:|\n| one  |    2 |\n\n- [ ] todo item\n- [x] done item\n\n> [!NOTE]\n> Take care.\n',
  'kept escapes':
    'a\\^b\\^ and H\\~2\\~O, but x^2^ and H~2~O\n\n[x](a&amp;copy; "b &amp;copy; c") ![y](a&amp;#38;.png "d &amp;amp; e")\n',
}).map(([name, text]) => ({ name, text }));

/** What renders to nothing: a source, and the text of it that must stay in the file exactly once. */
export const UNSEEN = {
  comment: ['one\n\n<!-- kept block -->\n\ntwo <!-- kept inline --> three\n\nfour\n', '<!-- kept block -->', '<!-- kept inline -->'],
  'link definitions': ['[a]: /top\n\none [d] two\n\n[d]: /used "T"\n[b]: /unused\n\nthree\n', '[a]: /top', '[d]: /used "T"', '[b]: /unused'],
  'unused footnote': ['one\n\n[^no]: never referred to\n\ntwo[^1]\n\n[^1]: referred to\n', '[^no]: never referred to', '[^1]: referred to'],
  'front matter': ['---\nfwmd: 1\nkept: yes\n---\n\none\n\ntwo\n', '---\nfwmd: 1\nkept: yes\n---'],
  'raw LaTeX': ['one\n\n```{=latex}\n\\newpage\n```\n\ntwo `\\LaTeX`{=latex} three\n', '```{=latex}\n\\newpage\n```', '`\\LaTeX`{=latex}'],
  'cells beyond the header': ['| a | b |\n|---|---|\n| 1 | 2 | extra |\n| 3 | 4 |\n\nafter\n', 'extra'],
  'attributes nothing applies': ['one {lang=xa} two\n\nthree\n\n{lang=xb}\n', '{lang=xa}', '{lang=xb}'],
  'task boxes': ['- [ ] todo item\n- [x] done item\n\nafter\n', '- [ ] ', '- [x] '],
  alert: ['> [!NOTE]\n> Take care.\n\nafter\n', '> [!NOTE]'],
};

export function corpus() {
  return [...repoMarkdown(), ...EXTRA, ...Object.entries(UNSEEN).map(([name, [text]]) => ({ name, text }))];
}

/** Today's writer's faults, by check: the only place they are listed. */
export const KNOWN = JSON.parse(fs.readFileSync(new URL('meaning-known-faults.json', import.meta.url), 'utf8'));

/** For Pandoc: each document before, with every block written, and after typing in every textblock. */
function pairs() {
  return corpus().flatMap(({ name, text }) => {
    const parsed = parse(text);
    const typed = write(typeAt(parsed.doc, ...places(parsed.doc).map((p) => p.at)), parsed);
    return [
      { check: 'pandocRewrite', name, before: text, after: rewrite(text) },
      { check: 'pandocTyped', name, before: text, after: typed },
    ];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.stdout.write(JSON.stringify(pairs()));
