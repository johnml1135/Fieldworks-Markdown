# markdown-it-fwmd (`0.10.0`)

A [markdown-it](https://github.com/markdown-it/markdown-it) plugin for FieldWorks Markdown (FWMD): interlinear glosses, writing-system spans and divs, footnotes, and front matter, on top of `markdown-it-bracketed-spans`. It reads `{...}` attributes itself, as Pandoc does.

For rich editing, see [`@fwmd/editor`](https://github.com/johnml1135/Fieldworks-Markdown/tree/main/packages/editor#readme) (embeddable ProseMirror editor) and [`packages/vscode`](https://github.com/johnml1135/Fieldworks-Markdown/tree/main/packages/vscode#readme) (VS Code extension).

## Install

```sh
npm install markdown-it-fwmd markdown-it
```

`markdown-it` is a peer dependency: the plugin uses the copy your project already has. The package ships ES modules and CommonJS, with types, behind an `exports` map:

| Import | Contains | `markdown-it` needed |
|---|---|---|
| `markdown-it-fwmd` | default plugin, `fwmdSyntax`, `readMeta`, `check`, `resolveWritingSystem`, `matchWritingSystem`, `parseFrontMatter`, `canonicalizeBcp47`, `trackPositions`, `checkSegments`, `placeLines`, `alignLine`, `cellsOf`, `same`, `noteLabelEnd`, `noteKey`, `noteDefinitionRule`, `noteReferenceRule`, `keepLineEnds`, types `Ctx`, `FwmdOptions`, `FwmdEnv`, `CheckOptions`, `WsProps`, `NoteRef`, `Tracked`, `LineEntry`, `OpenItem`, `TableCellMeta`, `SpanRange` | yes |
| `markdown-it-fwmd/runs` | `readContext`, `readBlock`, `readBlockSteps`, `advanceDivs`, `readDefinitions`, `normalizeLabel`, `isGlossFenceLine`, `canCutBefore`, `canSkipFindCuts`, `findCuts`, `updateCuts`, `sourceRange` (`RunKind` includes `'lc' \| 'wg' \| 'wc'`) | yes |
| `markdown-it-fwmd/check` | `check()` (`CheckOptions` supports `ignore` and `hostWs`) | yes |
| `markdown-it-fwmd/ws` | `resolveWritingSystem`, `matchWritingSystem`, `parseFrontMatter`, `canonicalizeBcp47`, `scriptOfTag`, `WsProps` | no (a few KB: use in a webview or editor that only needs fonts and direction) |
| `markdown-it-fwmd/gloss` | `parseGloss`, `parseGlossDetailed`, `wordsOfLine`, `morphsOfToken`, `validTag` (supports `\tx`, `\mb`, `\lc`, `\ge`, `\ps`, `\wg`, `\wc`, `\ap`, `\wa`, `\am`, `\ms`, `\sn`, `\ft`, `\lt`, `\nt`) | no (standalone `{.gloss}` tier parser and alignment checker) |
| `markdown-it-fwmd/gloss.css` | Default stylesheet for rendered interlinear glosses | no |

The package is marked `"sideEffects": false`, so a bundler drops what you do not import.

## Usage

```ts
import MarkdownIt from 'markdown-it';
import fwmd, { check, parseFrontMatter, resolveWritingSystem } from 'markdown-it-fwmd';

// html: false (the default) shows raw HTML in a document as text. That alone does not make the result safe:
// `{...}` attributes still reach the HTML, so clean the HTML of an untrusted document (see Untrusted text).
const md = new MarkdownIt({ html: false }).use(fwmd);
const html = md.render(documentText);

// Diagnostics for a document: { code, severity, message, line, endLine?, column?, endColumn? }.
// Lines are 1-based and count the front matter. column and endColumn are 1-based UTF-16 units on `line`
// (endColumn is just past the token), given for the token-level rules. Same codes, severities, lines and
// columns as fwmd.lua.
const diagnostics = check(documentText);           // check(text, { ignore: ['fwmd.ws.undeclared'] }) drops codes
for (const d of diagnostics) showMarker(d.line, d.severity, d.code, d.message);

// At the cursor: the writing system of the enclosing span, div or gloss tier.
// check() does not return the front matter; parseFrontMatter() does: { frontMatter, lines }.
const { frontMatter } = parseFrontMatter(documentText);
const ws = resolveWritingSystem('seh', frontMatter);
// { tag, name?, font?, direction?, keyboard? }: switch the font, text direction and keyboard to match.
```

### Static-host options, links, gloss rows, and CSS

Pass `FwmdOptions` to `md.use(fwmd, options)` or per render on `env.fwmdOptions` (typed as `FwmdEnv`), and pass `hostWs` to `check(text, { hostWs })` so host-declared writing systems are recognized when checking `fwmd.ws.undeclared` and `fwmd.ws.region-ignored`:

```ts
import MarkdownIt from 'markdown-it';
import fwmd, { canonicalizeBcp47, check, type FwmdEnv } from 'markdown-it-fwmd';
import 'markdown-it-fwmd/gloss.css';

const md = new MarkdownIt({ html: false }).use(fwmd, {
  hostWs: { seh: { name: 'Sena', font: 'Charis SIL', direction: 'ltr' } },
  idPrefix: 'doc1-',
  rewriteLink: (href, attrs) => (href.startsWith('/') ? `/site${href}` : undefined),
  canonicalizeLang: false, // default: preserves authored case (spec R-L1-11)
});

const env: FwmdEnv = { fwmdOptions: { idPrefix: 'ch2-' } };
const html = md.render(documentText, env);
const diags = check(documentText, { hostWs: { seh: { name: 'Sena' } } });
canonicalizeBcp47('en-latn-us'); // 'en-Latn-US'
```

- **`hostWs`:** supplies writing-system properties below front matter (front matter wins per property, ADR 0005). Per-render `env.fwmd.hostWs` is also preserved when front matter is absent or partial without leaking between reused `env` objects.
- **`idPrefix`:** scopes rendered heading, gloss example, and `.example` group IDs, matching `#id` links, and footnote IDs/hrefs so multiple documents can share one page.
- **`rewriteLink(href, attrs)`:** rewrites link destinations at render time; returned values rejected by `md.validateLink()` are ignored.
- **`canonicalizeLang` / `canonicalizeBcp47(tag)`:** `canonicalizeLang` defaults to `false` to preserve authored BCP 47 case (R-L1-11); set `true` for RFC 5646 canonical case, or call `canonicalizeBcp47(tag)` directly from `markdown-it-fwmd` or `markdown-it-fwmd/ws`.
- **Links with writing systems:** links with `lang=`, `.v`, or `.a` resolve like spans in rendering, `runs`, `check()`, and `filters/fwmd.lua` (`.v`/`.a` is replaced by `lang`, with `dir` and resolved `font-family`).
- **Full-interlinear gloss rows:** in addition to `\tx`, `\mb`, `\ge`, `\ps`, `\sn`, `\ft`, `\lt`, and `\nt`, the plugin and `./gloss` parser support `\lc`, `\wg`, `\wc`, `\ap` (approval display and `*` blanking rules; invalid values report `fwmd.gloss.bad-approval`), and hidden ID rows `\wa`, `\am`, `\ms` (rendered as `data-analysis`, `data-allomorph`, `data-msa`, alongside `data-sense` for `\sn`).
- **Default stylesheet:** import `markdown-it-fwmd/gloss.css` for base interlinear gloss layout.

Footnotes (`[^a]` and `[^a]: ...`) render as Pandoc writes them; the plugin reads them itself, so do not add `markdown-it-footnote`. Use `fwmdSyntax` and `readMeta` when integrating FWMD syntax rules into a custom markdown-it pipeline or reading parsed front-matter metadata (`Ctx`) without running the full default setup. `fwmdSyntax` alone does not read footnotes.

For gloss-only parsing without `markdown-it`:

```ts
import { parseGlossDetailed } from 'markdown-it-fwmd/gloss';

const result = parseGlossDetailed(glossBody, { vernacular: 'seh', analysis: 'en' });
```

The command-line tool `fwmd-html` renders HTML on stdout with markdown-it `html: false` by default (`--html` turns raw HTML on), or runs `check()` with `--check` (JSON lines on stderr; exit `1` on any non-ignored error, `2` on usage or I/O errors):

```sh
fwmd-html [--html] [--vernacular <tag>] [--analysis <tag>] [--host-ws <json>] [--] <file.md | ->
fwmd-html --check [--with-filename] [--ignore <code>] [--vernacular <tag>] [--analysis <tag>] [--host-ws <json>] [--] <file.md | ->...
```

- Pass `-` to read UTF-8 from stdin in either render or `--check` mode.
- Pass multiple inputs (or `--with-filename`) in `--check` mode to include `"file"` on each JSON diagnostic line.
- Diagnostics emit `severity`, `code`, `line`, `endLine` (when present), `column`, `endColumn`, and `message`.
- `--ignore <code>` is repeatable and accepts comma-separated lists (for example `--ignore a,b`), suppressing matching codes from output and from the exit-`1` check.
- `--vernacular <tag>`, `--analysis <tag>`, and `--host-ws <json>` populate `hostWs` for both `check()` and rendering (properties from `--host-ws` are preserved if the same tag is also named by `--vernacular` or `--analysis`). `--vernacular` and `--analysis` only register those tags as known host writing systems (for `fwmd.ws.undeclared` / `fwmd.ws.region-ignored`); they do **not** set front-matter `vernacular:`/`analysis:` defaults and therefore do not resolve `.v`/`.a` or untagged gloss tiers. Each `--host-ws` entry accepts string `name`, `font`, `keyboard`, and `direction` (`"ltr"` or `"rtl"`).

The repository also ships a versioned conformance bundle (`conformance/bundle.json`) generated from `fixtures/` for consumers without Python or Pandoc; see [`conformance/README.md`](https://github.com/johnml1135/Fieldworks-Markdown/blob/main/conformance/README.md).

## Text runs: `markdown-it-fwmd/runs`

The text of a document as runs, each with its language, its kind and exact source positions, for a spell checker or another tool that works on the words. It reads with the plugin's own rules, so it agrees with the rendering. It needs markdown-it, and no DOM or Node.

```js
import { readContext, readBlock } from 'markdown-it-fwmd/runs';

const src = '---\nfwmd: 1\nvernacular: seh\n---\n\n[Kit]{.v}abu &amp; `code`\n';
const context = readContext(src, { fwmd: 'marker' }); // or true, or false
const { runs, diagnostics } = readBlock(src, { context, offset: 0 });
// [{ text: 'Kit', lang: 'seh', kind: 'prose', group: 34, from: 34, to: 37, map: [[0, 34, 3, 3]] },
//  { text: 'abu & ', kind: 'prose', group: 34, from: 42, to: 52, map: [[0, 42, 4, 4], [4, 46, 1, 5], [5, 51, 1, 1]] }]
```

**Runs.**

- `text` is decoded. A line break inside a paragraph is `\n`.
- `kind` is `prose` or a gloss tier: `tx`, `mb`, `lc`, `ge`, `ps`, `wg`, `wc`, `ft`, `lt`, `nt`. Each tier line is its own run; `\ap`, `\wa`, `\am`, `\ms`, and `\sn` give none. A gloss that is not valid still gives its well-formed tier lines.
- Code, HTML, pictures (alt text too), autolinks (`<http://…>`) and front matter give no text, and a word never joins across code, HTML, a picture or an autolink. A URL written without angle brackets is ordinary text.
- Link targets and attribute blocks give no text either, but do not break a word: `[a](url)b` and `*a*{.x}b` give `ab`. Nor do bold, italic, strikethrough and links.
- A footnote's text is given where it is defined, in file order, once, whether no reference uses it or several do; so is a second definition of a label, though nothing shows it. It takes no language from the text around the definition. A reference `[^a]` gives no text and no word joins across it.
- A run ends where the language, kind or group changes. Runs that follow each other with the same `group` may join into words.
- `lang` is what the renderer gives the element: a `lang=` on any element, and `.v` or `.a` on a span or div. Text between raw HTML tags keeps the Markdown language around it.

**Positions.** Offsets are UTF-16 code units in the file, a byte order mark counted. `map` is `[textIndex, sourceFrom, textLength, sourceLength]`, covering all of `text`. Where the two lengths are equal, the characters correspond one to one; where they differ (an entity, a CRLF), the whole stretch of text stands for the whole stretch of source. A `sourceFrom` of -1 (with `sourceLength` 0) means the position is not known; no position is ever guessed. `from` and `to` are the start of the first placed entry and the end of the last, or -1.

**To write the same JSON.**

- Two entries of a run merge into one when both have equal lengths and the second's source starts where the first's ends. An entity, a backslash escape and a CRLF line break keep their own entry, and so does an unplaced stretch.
- A new group starts at each paragraph, heading, table cell and gloss tier line, at each code span, inline HTML tag or comment, and picture, footnote reference and footnote, and before and after an autolink. Nothing else starts one: not links, emphasis, attribute blocks or line breaks, and not a change of language, which starts a new run in the same group.
- `group` is the `sourceFrom` of the group's first entry. If that is unplaced, it is the offset of the start of the line where the paragraph or heading starts, of the table row's line, or of the tier line.

**FWMD on or off.** `fwmd: false` reads plain Markdown, where `{...}` and `:::` are text; footnotes are read either way. The default is `true`, as the plugin reads. `'marker'` is on only for `fwmd: 1`; `context.version` is the value as written. `context['writing-systems']` is the front matter's map, so `resolveWritingSystem(tag, context)` works.

**A piece at a time.** A caller that keeps a file in pieces reads each with `readBlock(piece, { context, offset, divs, definitions, line })`, and gets the runs it would get from the whole file:

- `divs` are the `:::` divs open where the piece starts: `advanceDivs(previousPiece, { context, offset: itsOffset, divs, fence })` returns `{ divs, fence? }`, starting from no divs. `offset` 0 is the start of the file, the only place with front matter.
- `definitions` are the labels of all link reference and footnote definitions in the file (a footnote's starts with `^`): `readDefinitions(piece, { context, offset, divs, fence })` for each piece. `normalizeLabel` is the matching the reader uses; composed and decomposed footnote labels are one label, so compare labels only through it.
- `line` is the line number the piece starts on, used only in `diagnostics`. These are the findings of `check()` for the piece, without the rules that need the whole document (duplicate ids, unknown references, empty example groups). A footnote differs: its findings are given once, where it is defined, also when nothing refers to it, while `check()` gives them once for each reference.

**Where you may cut.** At the start of a line that meets all of these:

- the line before it is blank;
- it is not blank, and does not start with a space or a tab (an indented line may continue a list);
- it is not inside a fenced code block, gloss blocks included, so `advanceDivs` returned no `fence` for the text before it;
- it is not inside the front matter, or an HTML block that may hold blank lines (`<!--`, `<pre>`, `<script>`, `<style>`, `<textarea>`, `<?`, `<!`);
- it is not between the items of one list, because the whole list decides whether it is loose;
- it is not between a `{...}` line and the block it marks. That is: going back over blank lines, lone `>`, `:::` closers and link or footnote definitions (all their lines), the first other line is not a `{...}` line. A `{...}` line that ends a footnote counts too, though it is one of the definition's lines. A `{...}` line counts behind any quote, list and `[^a]:` markers, as in `> - {lang=fr}`.

Each piece given to `advanceDivs` or `readDefinitions` must likewise end where you may cut, with one exception: it may end at any line end inside a fenced code block that it then returns as `fence`, for example to pass over a long code block in steps. Pass that `fence` back with the next piece, to `advanceDivs` and to `readDefinitions`. A piece that ends anywhere else, such as inside a list or an HTML block, gives wrong divs and fences. `isGlossFenceLine(line)` says whether a fence's opening line starts a gloss, which does give text. It reads that one line, so it answers no for a bare ` ``` ` below a `{.gloss}` line, which does start a gloss.

**Asking about one line.** `canCutBefore(line, lineAt)` of `markdown-it-fwmd/runs` checks the rules above for a caller that holds a file as lines. `line` counts from 1, and `lineAt(n)` returns the text of line `n` without its line end, or `undefined` when the caller does not have it. It answers:

- `'yes'`: a piece may start at the line;
- `'no'`: it may not, or the function cannot tell, which is always safe. It also says no when it would have to look back more than 1,000 lines;
- `'need-earlier-lines'`: `lineAt` gave `undefined` for an earlier line that decides the answer. Ask again with more lines.

It assumes that the line is outside any fenced code block, HTML block and front matter, and does not look for them: `advanceDivs` returns the fence that is open, and the caller knows the other two from its own reading. [fixtures/cut-points.json](https://github.com/johnml1135/Fieldworks-Markdown/blob/main/fixtures/cut-points.json) has cases for testing your use of it.

**Cuts inside lists and tables.** The rules above say no all through a list, a table and a run of indented paragraphs. `findCuts(text, at)` parses the text and returns the places inside it where a piece may start, also there. `at` is the cut the text starts at (`{ context, offset: 0 }` for a whole file), and `text` runs to the end of the file or to any line end. Each cut is `{ offset, line, divs, inside? }`: pass it with the context to `readBlock` for the piece from that cut to the next one, and to `readDefinitions`. `inside` says which list items or which table the piece starts in. You need not keep every cut; one every few thousand characters is plenty. The first and last lines of `text` are never returned.

It offers a list item, a table body row, and any block after a blank line, outside lists, quotes and footnotes. It offers nothing inside a paragraph, a quote, a footnote, a table that is in a list or quote, or a list that holds a `{...}` line. Inside a `:::` div it also holds back after a list marker that starts no list item or an empty one, where the plugin may match a later indented `:::` differently.

After an edit, search again from just above it, until you meet one of your old cuts:

1. Start from your last cut at least two lines above the change (or the start of the file).
2. Call `findCuts` on the text from there to a little past the old cuts that follow the change, moved by the characters and lines the edit added.
3. `null` means the starting cut no longer holds: start again from the last cut before it that has no `inside`.
4. At the first cut returned that equals an old cut below the change (`offset`, `line`, `divs` and `inside`, compared with `JSON.stringify`), stop: your old cuts from there on still hold. If none does, take more text. Cuts returned past the last match count only when the text reached the end of the file.

```js
import { findCuts, readBlock } from 'markdown-it-fwmd/runs';

const start = { offset: 0, line: 1, divs: [] };
let cuts = [start, ...findCuts(src, { context, offset: 0 })];

// Line `changed` of src was edited, and `added` characters were typed in it, giving `next`.
const from = cuts.findLast((c) => c === cuts[0] || c.line <= changed - 2);
const old = cuts.filter((c) => c.line >= changed + 2).map((c) => ({ ...c, offset: c.offset + added }));
const text = next.slice(from.offset, old[2]?.offset);
const found = findCuts(text, { ...from, context }); // null: go further back (step 3)
const key = (c) => JSON.stringify([c.offset, c.line, c.divs, c.inside]);
const i = old.length ? found.findIndex((c) => key(c) === key(old[0])) : -1; // -1 before the end: take more text
const kept = i < 0 ? [] : old;
cuts = [...cuts.slice(0, cuts.indexOf(from) + 1), ...found.slice(0, i < 0 ? found.length : i), ...kept];

// Read again from `from` to the old cut that still holds.
const { runs } = readBlock(next.slice(from.offset, kept[0]?.offset), { ...from, context, definitions });
```

**Time slices & incremental cut updates.** `readBlockSteps` takes the same arguments and is a generator: it yields after finding the block structure, between paragraphs, list items and table cells, and between the passes over the whole piece, and returns what `readBlock` returns. `canSkipFindCuts` and `updateCuts` let callers skip re-running `findCuts` when a plain prose edit inside an uncuttable run cannot introduce a new cut point.

**Expected results.** Each case in [fixtures/](https://github.com/johnml1135/Fieldworks-Markdown/tree/main/fixtures) has an `expected-runs.json`: the `runs` of `readBlock` for the whole of `input.md` at offset 0, with `fwmd: true`. It is plain JSON with UTF-16 offsets, for testing another reader. `node scripts/bless-runs.mjs` rewrites them.

## Specification

The FWMD rules are in [spec/fwmd.md](https://github.com/johnml1135/Fieldworks-Markdown/blob/main/spec/fwmd.md).

## Untrusted text

With attribute syntax on, author `{...}` attributes reach the HTML even with `html: false`. Only the names Pandoc takes are read, and values are escaped, so an attribute cannot break out of its tag. A name that is not an HTML attribute is mostly written as `data-name` (`onclick` on a heading or paragraph becomes `data-onclick`), and `href=` on a link does not replace its address. This is not a safety filter: `style` and `id` reach the page as written, and inline code keeps names such as `onclick`. The plugin has no attribute allow-list option, to keep it small. A host that shows untrusted text must sanitise the rendered HTML itself, for example with an allow-list as vern's preview does. Font names from front matter or writing-system resolution are stripped of quotes, backslashes, semicolons, angle brackets, braces, ampersands and control characters, so they can only set `font-family`.

## Limitations

- `column` and `endColumn` are given for `fwmd.lang.*`, `fwmd.ws.undeclared`, `fwmd.gloss.*`, `fwmd.ref.unknown` and `fwmd.link.bad-guid`, not for front matter rules. `check()` reads positions directly from `trackPositions()`; if a token cannot be located, the diagnostic has only a line, so keep the whole-line underline as the fallback. `endLine` is given rarely.
- Resolution steps 1 (front matter), 3 (the language's likely script, from SIL langtags) and 4 (script defaults) are implemented; step 2 (project LDML) is not. `keyboard` is `keyman:<id>` or `system:<layout>`; `keyboardRef` is its parsed form.
