# Changelog: markdown-it-fwmd

All notable changes to this package. 0.2.0 is on npm; later entries ship with the repository releases.

## [0.12.0] - 2026-12-29

**Added**

- Added optional `judgement="..."` attribute on `{.gloss}` blocks (e.g. `*`, `?`, `??`, `#`) across `filters/fwmd.lua`, `markdown-it-fwmd`, `gloss.css`, `runs`, and the spec (`conformance/bundle.json` updated to 177 fixtures). Emits `fwmd.gloss.bad-judgement` (error on empty/whitespace values) and `fwmd.gloss.duplicate-judgement` (warning when `\tx` also starts with `*`, `?`, or `#`), renders `data-judgement` and `<span class="gloss-judgement">` in a 2-column CSS grid, exports `\ex[<escaped>]{...}` in LaTeX and a prefix in plain/DOCX output, and skips vernacular runs when `judgement` contains `*`. (#294, #300)
- Added `font-files:` support in front matter (`path`, `regular`, `bold`, `italic`, `bold-italic`; exported `FontFiles` type and `WsProps.fontFiles` / `ResolvedWs.fontFiles`) with `\`→`/` path normalization and metachar sanitization, Pandoc Lua + `markdown-it-fwmd` parity including nested YAML inline flow maps, `\glll` 3-line alignment with `\ps` across source orders, compact `gb4e` spacing with `\trans` trailing `\\` before `\nt`, inline `Code` writing-system font switching with TeX ligature breaking, and a CI XeLaTeX/TinyTeX compile test. (#296, #301)

**Changed**

- Gloss phrase rows (`\ft`, `\lt`, `\nt`) now render as `<p class="ft|lt|nt">` elements outside `<table class="gloss">` inside `<div class="gloss">` so long notes and translations never inflate morpheme columns (`filters/fwmd.lua`, `markdown-it-fwmd`, `gloss.css`, spec R-L2-6/R-L2-10). (#295, #299)

**Fixed**

- LaTeX example references now emit `(\ref{id})` instead of bare `\ref{id}`, matching HTML output `(1)` / `(2b)`. (#303, #304)

## [0.11.0] - 2026-12-29

**Added**

- Added `\wt` (visible word-level free translation, `<tr class="wt">`, `\ap *` blanking, LaTeX gb4e + broken-gloss fallback) and optional hidden `\wq` (no-lang metadata, requires `\wt`, opaque tokens, `data-wt-meta` on `<tr class="wt">`, skipped by `runs`). (#292, #293)
- Added `writers/` cross-tool interlinear fixtures (#266 Slice 3, #289) and updated `conformance/bundle.json` (173 fixtures).

**Fixed**

- Fixed broken-gloss LaTeX export (#271, #290): replaced `\begin{verbatim}` with escaped monospace `flushleft` + per-line `\fwmdswitch` so non-Latin/IPA glyphs compile cleanly in XeLaTeX without missing characters or undefined `Shaded` environments.

## 0.10.0 - 2026-12-29

**Added**

- Enhanced `fwmd-html` CLI: emits `endLine` on multi-line diagnostics, reads stdin (`-`) in both render and `--check` modes, supports multi-file batch `--check` (adding `"file"` when multiple inputs or `--with-filename` are given), repeatable/comma-separated `--ignore <code>`, host writing-system flags (`--vernacular`, `--analysis`, `--host-ws` — validated `name`/`font`/`keyboard`/`direction` strings; `--vernacular`/`--analysis` register tags in `hostWs` only and do not set front-matter defaults for `.v`/`.a` or gloss tiers), and `--` option terminator, exiting `2` on usage or I/O errors while keeping single-file invocations backwards-compatible. (#286)
- Added versioned `conformance/bundle.json` (in the repository) generated and verified from `fixtures/` via `scripts/build-conformance-bundle.mjs` for consumers without Python or Pandoc. (#286)
- Optional `FwmdOptions` on `fwmd` (and per-render `env.fwmdOptions`, `FwmdEnv` type): `hostWs`, `idPrefix` (scopes heading, gloss example, and `.example` group IDs, matching `#id` links, and footnote IDs/hrefs), `rewriteLink(href, attrs)` (validated with `md.validateLink()`), and `canonicalizeLang` (defaults to `false`, preserving authored case per R-L1-11).
- `canonicalizeBcp47(tag)` exported from `markdown-it-fwmd` and `markdown-it-fwmd/ws` (plus `WsProps` type re-export).
- `CheckOptions.hostWs` so `check()` recognizes host-declared writing systems when checking `fwmd.ws.undeclared` and `fwmd.ws.region-ignored`.
- Default interlinear stylesheet exported as `markdown-it-fwmd/gloss.css`.
- Support for the seven full-interlinear gloss rows (`\lc`, `\wg`, `\wc`, `\ap`, `\wa`, `\am`, `\ms`), hidden `data-*` ID attributes (`data-analysis`, `data-allomorph`, `data-msa`, `data-sense`) in HTML, `\ap` approval display and `*` blanking rules, and `fwmd.gloss.bad-approval` diagnostic. Widens `RunKind` (`'lc' | 'wg' | 'wc'`), `Gloss` (optional `lcmorphs`, `wgwords`, `wcwords`, `apwords`, `wawords`, `ammorphs`, `msmorphs`), and `GlossFailReason` (`'bad-approval'`). (part of #266)
- `noteDefinitionRule`, `noteReferenceRule`, `keepLineEnds` and the `NoteRef` type: the footnote rules, for a reader that keeps a definition's source. (#248)

**Fixed**

- Links with `lang=`, `.v`, or `.a` are now resolved like spans in `markdown-it-fwmd`, `runs`, `check()`, and `filters/fwmd.lua`: `.v`/`.a` is replaced by `lang`, with `dir` and resolved `font-family`. (#256)
- `env.fwmd.hostWs` is preserved when front matter is absent or partial (front matter still wins per property, ADR 0005), without leaking front matter between reused `env` objects.

## [0.9.0] - 2026-12-29

**Added**

- `scriptOfTag(tag)` from `markdown-it-fwmd/ws` gives the script of a language tag: the one written in it, else the likely script of its language and region. (#241)
- `sourceRange(run, from, to)` from `markdown-it-fwmd/runs` gives the place in the file of a word found in a run, and says whether a suggestion can simply be typed over it without losing formatting. (#237)

**Fixed**

- `filters/fwmd.lua` (in the repository) no longer drops an example that has an error from plain, docx or LaTeX output: it is written as a code block holding its source. Plain and docx output no longer show the `\sn` IDs. (#267)

## [0.8.1] - 2026-12-25

**Changed**

- `updateCuts` accepts `prevCuts: readonly Cut[] | null` and delegates `null` directly to `findCuts`. (#227)

**Fixed**

- A lone Type 7 HTML open or close tag line after a GFM table terminates the table and starts an HTML block, matching Pandoc 3.14. (part of #200, #227)

## [0.8.0] - 2026-12-25

**Added**

- Exported `trackPositions`, `checkSegments`, `placeLines`, `alignLine`, `cellsOf`, `same`, `noteLabelEnd`, and `noteKey` (plus types `Tracked`, `LineEntry`, `OpenItem`, `TableCellMeta`, and `SpanRange`) from the root entry. `trackPositions` records exact source bounds for links, images, autolinks, inline code, raw HTML, bracketed spans, line breaks, footnote references, attached `{...}` attribute blocks, list-item columns, and table-cell row metadata. `check()` reads link, image, and span columns directly from these positions. (part of #208, #211, #214)
- Exported `canSkipFindCuts` and `updateCuts` from `markdown-it-fwmd/runs` so callers can fast-skip uncuttable runs on plain prose edits. (#218, #219)

**Changed**

- Position tracking in `runs` is skipped when not needed, and deeply nested divs with many indented `:::` lines inside code fences parse about 4× faster than in 0.7.0. (part of #200, #220)
- All existing exports from `./runs`, `./check`, `./ws`, and `./gloss` used by Vern remain unchanged.

**Fixed**

- A `:::` closing line indented less than an open div inside a list item (or outside its quote) now stays text instead of closing the outer div, matching Pandoc. (part of #200, #205)
- With `html: false`, a `:::` opener inside a commented-out quote or list line after an earlier HTML block no longer opens a div. (part of #200, #205)
- A picture's `alt` text keeps escaped characters and character references: `![a \* &amp;](x.png)` was rendered as `a  `. (#178, #203)
- Escaped footnote labels and link references in standalone block runs now parse accurately. (#214)

## 0.7.0 - 2026-12-24

**Changes to how files are read**

- A damaged file with many unclosed links, such as `[a](` written over and over in one paragraph, no longer makes the check take a very long time. (#188)
- A `:::` closing line no longer ends the wrong div after a list whose last item was left with an open code fence, so the text after it keeps its language. The same holds for other short, less indented lines after a div in a list item, which now go on with its paragraph. (#155)
- An indented `:::` opening line below a list, such as one with an empty item, no longer makes the next `:::` end the div around it too. (#144)
- Where HTML is turned off, a `:::` line inside a commented-out part of a later div no longer opens a div. (#155)

## 0.6.1 - 2026-12-23

- Text with an escaped brace before a `{...}` block, such as `a \{.v}{.v}`, no longer hangs the reader or uses up its memory. (#172)
- Text right after a `{...}` block, as in `[w]{.a}x.b}`, is no longer missing from what is rendered. (#172)
- A letter that your font keeps at the Private Use Area code U+E000 stays that letter. It was shown as `{`. (#173)

## 0.6.0 - 2026-12-23

**Changes to how files are read**

- A div with two ids, `::: {#a #b}`, takes the first, as Pandoc does; it took the last (#154).
- A `writing-systems` entry also applies to a tag that differs from its key only by the implied script (`ta-Taml` and `ta`). For the same language and script in another region (`ta-IN` and `ta`) it gives its font, direction and keyboard, not its name, and `check()` reports the info `fwmd.ws.region-ignored`. For `qaa` to `qtz`, `mis`, `mul` and `und`, the first subtag after `x` names the language. `filters/fwmd.lua` does the same (#59).

**New**

- `matchWritingSystem(tag, ids)` is exported: the matched id and why, or the near misses (#59).
- A `{...}` with nothing before it to mark, which shows nowhere, is a hidden `fwmd_dropped` token holding it in `meta.raw`, so an editor can write it back (#154).

## 0.5.0 - 2026-12-23

**Changes to how files are read**

- A `{lang=fr}` line now means what Pandoc reads, in the renderer, `check()` and `runs`: it marks the block below it, also across blank lines. A line under a list or table no longer marks it, and attributes at the end of a paragraph, list item, table cell or caption mark no block; write `[text]{lang=fr}` (#73).
- `{...}` in the middle of a sentence is read as attributes and no longer shows. Write it as code or as `\{...}` to show it. Only the names Pandoc takes count as ids, classes and keys (#73).
- Footnotes are read as Pandoc reads them, with numbered notes at the end; `check()` checks a note where it is referenced (#74).
- A quoted attribute value is read whole and checked (`fwmd.attr.bad-value`) (#52).
- A ```` ```gloss ```` fence without braces is a gloss (#104).
- `[d]{lang=fr}` is a tagged span also when `d` is a link label, code spans after `[` are read, and an unclosed `]{` keeps its brackets (#107, #134).
- A private-use script tag (Qaaa to Qabx) gets no direction or default font (#72).

**For readers of `markdown-it-fwmd/runs`**

- New `findCuts(text, at)` and `canCutBefore(line, lineAt)`: where a large file may be read in pieces, also inside long lists and tables (#99, #137).
- Footnote text comes as runs, and `readDefinitions` returns footnote labels too: pass them all to `readBlock`.
- A `{...}` line is a `fwmd_attr_line` token and a link reference definition a `fwmd_refdef` token; both render as nothing.

**Also**

- `markdown-it-attrs` is no longer a dependency: the package reads `{...}` itself.
- `filters/fwmd.lua` (in the repository) reads attribute lines, gloss fences and braces as this package does (#73, #115).
- The spec has rules for footnotes, quoted values and attribute lines.

## 0.4.0 - 2026-12-22

- A tag whose region changes the script, such as `pa-PK`, `az-IR`, `uz-AF` or `zh-TW`, now gets the font and direction of that script, where SIL langtags and Unicode's likely subtags agree on it; writing the script in the tag (`pa-Arab`) always decides (#60).
- New entry `markdown-it-fwmd/runs`: the text of a document, or of a piece of one, as runs with language, kind and exact source positions, for spell checkers and the like. `readContext`, `readBlock`, `readBlockSteps`, `advanceDivs`, `readDefinitions`, `normalizeLabel`, `isGlossFenceLine`. Fixtures gain `expected-runs.json` (#53).
- A `:::` div with no closing line now runs to the end of its container (enclosing div, block quote, list item or file), as in Pandoc; it used to stay as text and lose its language. An opening line now also interrupts a paragraph when it has no closer (#50).
- Div boundaries follow Pandoc around code: an opening `:::` line inside a fenced or indented code block is text, a `:::` indented four or more spaces does not close a div, a closer shorter than its opener does not close it, and a div opened on a list marker line takes its own closer. A `:::` line inside a fenced code block still closes the div around it, as in Pandoc.
- A byte order mark no longer turns FWMD off. Lines and columns are counted without it, by `check()` and by `filters/fwmd.lua` (which lost keyboard warnings and first-line columns on such a file).
- A YAML comment in front matter is no longer part of the value; `#` starts one only after whitespace and outside quotes. `fwmd.lua` no longer misses keyboard warnings when front matter lines carry comments.
- An opening `:::` line inside an HTML block (a comment, `<pre>` and the rest) is text, also with `html: false`, so a commented-out div stays commented out.
- A quoted front matter value after a tag or anchor is read whole, and a list under `writing-systems:` no longer stops `fwmd.lua`.
- A very long run of backticks no longer takes seconds to read.

## 0.3.0 - 2026-12-21

- Adds the optional `\sn` sense tier to gloss fences (spec R-L2-12): one sense GUID per morpheme of `\mb`, or `*`. A wrong count is `fwmd.gloss.misaligned`, `\sn` without `\mb` is `fwmd.gloss.missing-tier`, a token that is neither GUID nor `*` is the new `fwmd.gloss.bad-guid`. Renderers do not display it (#30).
- A picture with no GUID is a new picture and is valid FWMD (spec R-L3-5); a picture with a malformed GUID reports `fwmd.*` bad-guid (#28).
- Font names can only set `font-family`: quotes, backslashes, semicolons, angle brackets, braces, ampersands and control characters are stripped. The README gains an "Untrusted text" section (#25).

## 0.2.0 (2026-12-14)

- Built as ESM and CommonJS with an exports map, a markdown-it-free `./ws` entry, and the `fwmd-html` CLI.
- `check()` and `resolveWritingSystem()`, with a `--check` CLI printing the same JSON lines as `filters/fwmd.lua`; token-level diagnostics carry `column` and `endColumn`.
- Resolves a language's likely script from SIL langtags to pick a font; checks the keyboard format `keyman:<id>` or `system:<layout>` (`fwmd.ws.bad-keyboard`).
- Gloss fences: `ps` tier is morpheme-level, aligned to `mb`; extension attributes render as `data-*` and raise no diagnostic.
- The standalone `./gloss` entry, which parses gloss blocks without markdown-it, arrived in the repository release v0.1.4 (#23).
