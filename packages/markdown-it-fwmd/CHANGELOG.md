# Changelog: markdown-it-fwmd

All notable changes to this package. 0.2.0 is on npm; later entries ship with the repository releases.

## Unreleased

- `markdown-it-fwmd/runs` exports `findCuts(text, at)`: the places where a piece may start, also inside long lists, tables and runs of indented or attribute-line paragraphs, so an edit there does not mean reading all of it again (#137). `readBlock`, `readDefinitions` and `advanceDivs` take the cut's `inside`. `canCutBefore` answers as before.
- A tag with a private-use script (Qaaa to Qabx) gets no direction and no default font, in both readers, not those of the language's usual script (#72).
- A code span after a `[` is read as code also when a later backtick is never closed, as in Pandoc: in a link or span label, and in plain text after a `[`. In a span label it could also be read twice (#107).
- `[d]{lang=fr}` is a tagged span, not a link, also when `d` is a link label, as in Pandoc; `![d]{lang=fr}` is a `!` and a span (#134).
- The text of `markdown-it-fwmd/runs` changes in three places. A code span of the first kind above gives no run: before, its backticks and content were prose, sometimes twice. `![d]{lang=fr}` with a link label `d` gives `!` and `d`: before, nothing. In `[[d]{lang=fr}](u)` with a link label `d`, the outer link is read, so only `d` is text: before, `[` and `](u)` were too.
- A quoted attribute value is read whole, as Pandoc reads it, also when it holds `}`, `*`, `_`, `<` or a backtick; an extension attribute on a code span is written as `data-<name>` (#52).
- `check()` reports `fwmd.attr.bad-value` for a quoted value that breaks R-L0-1, on the same line and columns as `filters/fwmd.lua` (#52).
- `filters/fwmd.lua` counts a morpheme token of only `-` or `=`, such as `--`, as one morpheme, as this package does (R-L2-4, #115).
- A gloss fence written as ```` ```gloss ````, without braces, is a gloss, as in Pandoc: it showed as plain code and was not checked (#104).
- `markdown-it-fwmd/runs` exports `canCutBefore(line, lineAt)`: whether a piece may start at a line, asked with only the lines near it (#99). Cases for it are in `fixtures/cut-points.json`.
- `advanceDivs` no longer gives a div the attributes of a `{...}` line when a link or footnote definition stands between them: `readBlock` for the whole file does not.
- `[text]{` that no `}` closes keeps its brackets, as in Pandoc, also when nothing after it in the file has a `}` (#107).
- Footnotes are read as Pandoc reads them: `[^a]` and `[^a]: ...` show as numbered notes at the end of the page. Before, a one-word note turned the reference into a link and its word disappeared (#74). `^[...]` is still text. A definition may be indented with a tab, and composed and decomposed letters in a label match.
- `markdown-it-fwmd/runs` gives each note's text, with its language and position, also a note nothing refers to, and also with FWMD off. `readDefinitions` returns footnote labels too (starting with `^`): pass them all to `readBlock`.
- `check()` checks a note each time it is referenced, as `filters/fwmd.lua` does, and not one that nothing refers to.
- Spec: R-L0-5 to R-L0-8, R-L1-26 and R-L1-27 on footnotes.
- Spec (R-L0-1): an attribute value may be written in double quotes, such as `{custom-style="Emphasized Text"}`; a quoted value that breaks the rule is `fwmd.attr.bad-value`. `filters/fwmd.lua` check mode reports it; this package's `check()` does not report it yet, and its renderer does not read every quoted value yet (#52).
- Spec (R-L1-18 to R-L1-25): what a `{lang=fr}` line above a block means, as Pandoc reads it. Attributes at the end of a paragraph, list item, table cell or caption mark no block. New fixtures `*-block-attrs*` (#73).
- A `{lang=fr}` line now means what Pandoc reads, in the renderer, `check()` and `markdown-it-fwmd/runs`. What changes for existing files: a line under a list or table no longer marks it (put the line above); attributes at the end of a paragraph, list item, table cell or caption no longer mark it (write `[text]{lang=fr}`); and `word{lang=fr}` marks that word only. A line above a block now marks a paragraph, list, table, quote, rule, gloss or div, also across blank lines (#73).
- `{...}` in the middle of a sentence, such as `{given=Shinzo}`, is now read as attributes, as in Pandoc, and no longer shows. To show it, write it as code (`` `{given=Shinzo}` ``) or as `\{given=Shinzo}`.
- Ids, classes and keys take only the names Pandoc takes (ids and classes: letters, marks and digits of any script, `_` and `-`, and `.` and `:` in ids; keys: ASCII). Anything else, such as `{{x}}`, `{..}` or `{1=2}`, stays text. On headings and other blocks, `onclick` is now written as `data-onclick`, and `href=` no longer replaces a link's address.
- `markdown-it-attrs` is no longer a dependency: this package reads `{...}` itself. An attribute block that runs over two lines is not read (Pandoc reads it).
- `markdown-it-fwmd/runs`: a piece may now be cut anywhere the old rules allowed except between a `{...}` line and the block it marks; the rules about later `{...}` lines are gone.
- Tokens: a line of attributes is a `fwmd_attr_line` token (its pairs in `meta.pairs`), and a link reference definition leaves a `fwmd_refdef` token. Both render as nothing. With `fwmdSyntax` alone, blocks do not carry the attributes of the lines above them.
- `filters/fwmd.lua` no longer drops the attributes on a line above a paragraph, list, quote, picture or rule, or on a word; it resolves `.v`, `.a`, direction and font on them. A gloss fence keeps its `lang` (it was written as `data-lang`) and its other classes (#73).
- `filters/fwmd.lua` now reads a gloss fence's own `lang`, `dir`, `style` and classes as Pandoc reads them.
- Braces after a space in ordinary text, such as `{.v}`, now count as attributes in `filters/fwmd.lua`, and check mode can report them.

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
