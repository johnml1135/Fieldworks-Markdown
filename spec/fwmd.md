# FWMD specification (draft 0.1)

FieldWorks Markdown (FWMD) is Pandoc Markdown plus a few rules for language, writing systems and glossed examples. Pandoc defines the syntax; FieldWorks and Motif define the meaning. Rules are tagged `R-<level>-<n>`; each names the fixtures in `fixtures/` that exercise it. Diagnostic codes are `fwmd.*` and are produced by both checkers: `filters/fwmd.lua` in check mode (Pandoc, Motif CLI) and `check()` in `markdown-it-fwmd` (editors).

Words MUST, SHOULD and MAY are used in the usual way.

## L0. Plain Markdown

**Dialect.** Read with Pandoc format string

```
commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists-task_lists-implicit_header_references
```

Extensions on: attributes, bracketed_spans, fenced_divs, pipe_tables, yaml_metadata_block, footnotes, raw_html, raw_attribute, superscript, subscript, strikeout.

**Portable subset.** To read the same in Pandoc, markdown-it and other parsers, an FWMD file:

- R-L0-1: writes attribute values as follows, with no space before `{`. (`l1-span-lang`, `l1-attr-value-span`, `l1-attr-value-heading`, `l1-attr-value-link`, `l1-attr-value-code-span`, `l1-attr-value-fence`, `l1-attr-value-above`, `l1-attr-value-punctuation`, `l1-attr-values-table`, `l2-gloss-attr-values`, `l1-check-bad-value`, `l2-check-gloss-bad-value`)
  - An attribute value is bare or in double quotes.
  - A bare value holds only ASCII letters, digits and `- _ . : # /`. Any other value is written in double quotes on one line: `{custom-style="Emphasized Text"}`.
  - A quoted value has no escapes: it is not empty and does not hold `"`, `\`, a tab or other control character, or a character reference such as `&amp;`. An `&` that starts no reference is fine (`"R&D"`, `"a &nope; b"`).
  - In a table cell `|` is written `\|`: `[x]{custom-style="a\|b"}`.
  - On a gloss fence it does not hold a backtick.
  - Single quotes do not quote a value.
  - A quoted value that breaks these rules is the error `fwmd.attr.bad-value`. Where Pandoc refuses the block it stays as text; where Pandoc reads it, HTML keeps what Pandoc read.
  - A bare value with other characters, such as `width=50%`, still works and is not reported; write it in quotes.
- R-L0-2: puts a blank line before and after every `:::` line. (`l1-div-lang-rtl`)
- R-L0-3: uses no line blocks, table captions, definition lists or implicit figures, and does not rely on smart punctuation or on spaces at span edges. (`l0-plain`)
- R-L0-4: puts table language on a wrapping div, plus spans inside cells. (`l1-table-lang`)

R-L0-1 to R-L0-3 are rules for authors. The only diagnostic for them is `fwmd.attr.bad-value` (a quoted or single-quoted value, R-L0-1); a bare value with other characters and a space before `{` are not detected. R-L0-4 is checked only by the render fixture.

A file that uses none of the rest of this spec is L0 and reads as ordinary Markdown. Unknown viewers show FWMD constructs as literal text.

**Footnotes.** Read as Pandoc 3.14 reads them.

- R-L0-5: `[^label]: text` defines a footnote and `[^label]` refers to it. A label has no line break and no unescaped bracket, and is not only spaces; letter case, spaces at its ends and the length of a run of spaces do not count, and composed and decomposed letters are the same. There are no inline notes: `^[...]` is text. (`l0-footnotes`, `l0-footnotes-refs`)
- R-L0-6: A definition starts a line, indented three spaces at most, also inside a quote, list, div or another note, and may interrupt a paragraph. The note is the text after the colon and the following lines indented four columns (a tab goes to the next multiple of four, also before a definition and after its colon), with any blank lines between them; a line that continues its last paragraph needs no indent. So a note can hold several paragraphs, lists, code, divs and glosses, or nothing. The definition shows nothing where it is written: a quote or list that held only it stays, empty. (`l0-footnotes`)
- R-L0-7: References are numbered in order and the notes are listed at the end of the document. Each reference writes its note again with a new number, so a note used twice appears twice. A note no reference uses is not shown, the first of two definitions of a label wins, and a reference with no definition is text. In a note, a reference to the same note is text and a reference to another note shows nothing. A renderer may let further references share the first copy once the copies are far longer than the document. (`l0-footnotes-refs`)
- R-L0-8: A reference works in headings, table cells, emphasis, links and spans, not in code, and `\[^a]` is text. `![^a]` is `!` and a reference. (`l0-footnotes-refs`)

## L1. Language and writing systems

**Front matter.** YAML at the top of the file. The recommended file name extension is `.fw.md`: it ends in `.md`, so every Markdown tool opens it. The front matter `fwmd: 1` is the real marker; a file name is never required (R-L1-13).

| Key | Meaning |
|---|---|
| `fwmd: 1` | Format version. Any other value is `fwmd.version.unsupported`. |
| `vernacular:` | BCP 47 tag that `.v` stands for. |
| `analysis:` | BCP 47 tag that `.a` stands for. |
| `writing-systems:` | Map from tag to `{name, font, keyboard, direction}`; `direction` is `ltr` or `rtl`; `keyboard` is `keyman:<id>` or `system:<layout>` (R-L1-16). Names follow LDML / WritingSystemDefinition. Keys are matched case-insensitively. |
| `writing-systems-dir:` | Directory of LDML files (resolution step 2). Not yet implemented. |

Unmarked text is in no declared language. The front matter is written by Motif's export; an AI author writes only `lang=`.

The key names above (`writing-systems`, `direction`, LDML-style) are fixed by owner decision (2026-12-14). Motif follows them (sillsdev/motif#1598), not the other way round.

**Spans and divs.** `[text]{lang=seh}` and `::: {lang=ar dir=rtl}`. `lang` is a BCP 47 tag; `dir` is `ltr` or `rtl`. Nothing may follow the attributes or the name on an opening line: `::: {lang=fr} :::` and `::: note :::` are text, as in Pandoc (`l1-div-trailing-colons`). A `:::` line closes the innermost open div whose fence is no longer than it, and any div still open inside that one, even from inside a fenced code block or an HTML block; a line shorter than every open fence is text. A `:::` div with no closing line runs to the end of the container that holds it (the enclosing div, block quote, list item or the file), as in Pandoc.

- R-L1-1: `lang` on a span, div or link is kept in the output, with `dir` and the resolved font. (`l1-span-lang`, `l1-div-lang-rtl`, `l1-fm-font`, `l1-link-lang`, `l3-link-object-lang`)
- R-L1-2: A tag is a language of 2-3 letters or `x`, followed by subtags of 1-8 letters or digits. Anything else is `fwmd.lang.invalid-tag`. (`l1-check-bad-tag`)
- R-L1-3: `.v` and `.a` on a span, div or link mean the front matter's `vernacular` and `analysis`; the class is replaced by `lang`. (`l1-v-a-defaults`, `l1-link-lang`, `l3-link-object-lang`)
- R-L1-4: `.v` without `vernacular` is `fwmd.lang.no-vernacular`; `.a` without `analysis` is `fwmd.lang.no-analysis`. The element is left unchanged. (`l1-check-no-vernacular`)
- R-L1-5: `.v` or `.a` together with `lang=`, or `.v` with `.a`, is `fwmd.lang.duplicate`. (`l1-check-duplicate-lang`)
- R-L1-6: If `writing-systems` exists and a tag has no entry (R-L1-29, R-L1-30) and names neither the vernacular's nor the analysis' writing system (R-L1-29), the checker warns `fwmd.ws.undeclared`; the message names the entries for the same language (for `qaa` to `qtz`, `mis`, `mul` and `und`, the first subtag after `x` names the language). The same test applies to the tag of a gloss tier (R-L2-11). (`l1-check-undeclared-ws`, `l2-check-gloss-undeclared-ws`)
- R-L1-12: Extension attributes and keys. An attribute FWMD does not define (for example Motif's `bold=on`, `custom-style=`, `field=`, `p6=..`) and a front matter key it does not define (for example `record:`) are preserved verbatim by any tool that rewrites a file. Rendering ignores them, except that Pandoc may honour `custom-style` for DOCX, and neither checker ever reports them. In HTML both implementations write an extension attribute as `data-<name>`, on spans, divs, links and gloss fences alike. Their meaning belongs to the tool that wrote them; Motif's are defined in Motif's own spec. (`l1-extension-attributes`)
- R-L1-13: A file name never decides whether a file is FWMD. `.fw.md` is recommended, any name works, and a checker does not look at the name.
- R-L1-14: An attribute block is read only when it is well formed: each item is `#id`, `.class` or `key=value` with a non-empty value. Otherwise the text stays literal and no diagnostic is given by either checker, as in Pandoc (`[d]{lang=q q}`, `[e]{x=}`, `[f]{.v lang}`). A refused quoted value is different: `[e]{x=""}` is `fwmd.attr.bad-value` (R-L0-1). (`l1-malformed-attributes`)
- R-L1-16: A `keyboard:` value is `keyman:<id>`, where `<id>` is a Keyman keyboard id of one or more of `a-z`, `0-9` and `_`, or `system:<layout>`, where `<layout>` is an operating-system keyboard layout name or id, kept opaque and not empty. Any other value is the warning `fwmd.ws.bad-keyboard`, given on the line of the `keyboard:` key (front matter has no column). `resolveWritingSystem` returns the value as written in `keyboard` and, when it is valid, the parsed `keyboardRef: {kind: 'keyman' | 'system', id}`. Rendering ignores the keyboard. (`l1-check-bad-keyboard`)
- R-L1-17: A tag with no explicit script subtag gets the likely script of its language and region (resolution step 3), and with it the direction and font of that script: `ta` resolves to Taml, `ltr` and a Tamil font; `ar` to `rtl`; `seh` to Latn and the Latn font; `pa` to Guru but `pa-PK` to Arab and `rtl`. The region is looked up with the language first and the language alone second; a script written in the tag always decides. An unknown or private-use tag resolves to the tag only. (`l1-likely-script`, `l1-likely-script-region`)
- R-L1-11: BCP 47 tags are compared case-insensitively: against front matter keys, `vernacular`, `analysis`, and each other. The tag is written to the output as the author wrote it. (`l1-case-insensitive-tag`)
- `ws=` from earlier Motif drafts is not accepted and has no alias.

**Attributes for a whole block.** A line that holds only an attribute block, above a block, gives that block its attributes:

```
{lang=fr}
Bonjour le monde.

{lang=fr}
- un
- deux
```

The rules are what Pandoc 3.14 reads. In HTML output `filters/fwmd.lua` keeps everything Pandoc reads this way. In LaTeX a block that gets a font switch keeps its id and language for Pandoc's writer too. (`l1-block-attrs-latex`, `test_latex_keeps_block_id_and_language`) The filter resolves `.v`, `.a`, direction and font on it, as on a span or div (on a gloss fence too; on a heading, table or code block the attributes are kept as written).

- R-L1-18: A line holding only an attribute block, where a block may start, gives it to the next block, even across blank lines. Two blocks on that line count only with nothing between them (`{#a}{lang=fr}`; `{#a} {lang=fr}` marks nothing). Keep nothing but blank lines between the line and its block: after a link reference or footnote definition followed by a blank line the attributes are lost, and an HTML comment or HTML block takes them itself. A link reference definition on the line directly above the attribute line loses them too. Directly under an HTML block other than a comment, the line is part of that block and marks nothing. (`l1-block-attrs-above`, `l1-block-attrs-two-lines`, `l1-block-attrs-refdef`, `l1-block-attrs-roles`, `l1-block-attrs-gloss`)
- R-L1-26: A note takes no language from the text around its reference, nor from a div, quote or block around its definition. Inside it, `lang=`, `.v`, `.a`, attribute lines and gloss fences work as elsewhere. Attributes on a reference, `[^a]{lang=fr}`, mark the reference, not the note's text. (`l1-footnote-lang`)
- R-L1-27: An attribute line above a definition marks nothing, also without a blank line. A line in a note marks a block of the note. The last line of a note has no block in the note, so it marks the block that follows the definition: put no attribute line there. (`l1-footnote-lang`, `l1-block-attrs-refdef`)
- R-L1-19: The line cannot interrupt a paragraph: directly under paragraph text, in the same quote or list item, it is part of that paragraph and marks no block. A line indented less than the list item, or without the quote's `>`, ends the list or quote and marks the block after it. (`l1-block-attrs-between`, `l1-block-attrs-between-items`)
- R-L1-20: It never applies to the block above. When no block follows it inside its div, quote or list item, it goes to what comes after: the next block after the div or quote, or after the list for its last item. When another item of a list comes next, every block of that item gets it, so an id is then repeated. At the end of the file it does nothing. (`l1-block-attrs-below`, `l1-block-attrs-container-end`)
- R-L1-21: Such lines with nothing between them add up: classes are all kept, a later value of a key wins, but the first id wins. A heading's or fence's own attributes count as the last line, so they win over the line above, except for the id. A blank line between two attribute lines drops the earlier one: only the lines that touch each other just before the block count. (`l1-block-attrs-two-lines`, `l1-block-attrs-own-wins`) One `{...}`, or a run of them, is read the same way wherever it stands, a span or a div included: of two values of a key the later wins, and of two ids the first.
- R-L1-22: A heading takes attributes at the end of its line after a space, and a code, gloss or div fence on its opening line. `::: note {lang=fr}` is not a div. (`l1-block-attrs-heading-end`, `l1-block-attrs-fence-line`, `l1-block-attrs-div-name`)
- R-L1-23: Attributes that directly follow a span, link, picture, code span or emphasis belong to it. After plain text they belong only to the letters and digits, or the one punctuation mark, just before them: `ndi-na-pit-a{lang=seh}` marks only the last `a`, `ng'ombe{lang=sw}` only `ombe`, and `word.{lang=fr}` only the full stop. Write `[ndi-na-pit-a]{lang=seh}`. (`l1-block-attrs-end-nospace`)
- R-L1-28: `[text]` directly followed by an attribute block is a span, also when `text` is a link label: with `[d]: /u`, `[d]{lang=fr}` is a tagged `d`, not a link. `[d][]{lang=fr}`, `[d][e]{lang=fr}` with a label `e`, and `[d](u){lang=fr}` are links. `![d]{lang=fr}` is a `!` and a span, not a picture. (`l1-span-label`, `l1-check-span-label`)
- R-L1-24: Attributes at the end of a paragraph, list item, table cell or caption, after a space, mark no block (Pandoc puts them on the space). Use `[text]{lang=fr}`. (`l1-block-attrs-end-space`)
- R-L1-25: A list item and a table cell take no attributes of their own; a whole list or table takes a line above it. (A line at the end of one item marks the blocks of the next, R-L1-20.) `{...} text` on one line marks nothing and the braces are dropped. (`l1-block-attrs-above`, `l1-block-attrs-line-then-text`)

**Matching a tag to an entry.** The text always keeps its own tag: a match is for display and typing only, and a tool that stores the text must not treat it as the matched entry. `markdown-it-fwmd` exports the match as `matchWritingSystem(tag, ids)`, and a host that supplies entries of its own uses it.

- R-L1-29: An entry applies in full (name, font, direction, keyboard) to a tag that is the same, ignoring case, or differs only by the script its language and region imply (resolution step 3): `ta-Taml` and `ta`, `ta-Taml-IN` and `ta-IN`. The implied scripts are FWMD's table, which is larger than the one in SIL.WritingSystems, so FieldWorks tells some of these apart (`swh-Latn` and `swh`). (`l1-ws-implied-script`)
- R-L1-30: Otherwise an entry with the same language, script and remaining subtags (variants, extensions, private use) but another region, or a region on only one side, gives its font, direction and keyboard, never its name: `ta-IN` and `ta`. If several fit, the one with no region is used; if that does not leave exactly one, nothing is borrowed. The checker reports the info `fwmd.ws.region-ignored`. (`l1-check-ws-region`)
- R-L1-31: Nothing else matches: another script (`ar-Latn` and `ar`, `pa-PK` and `pa`), a variant or private-use subtag (`seh-fonipa`, `seh-x-dialect` or `seh-Zxxx-x-audio` and `seh`; `qaa-x-kal` and `qaa-x-foo`). The script of a tag is the written one, else the likely one; a language with none matches only when both tags write the same script or neither writes one. A tag that starts with `x-` matches only itself. (`l1-check-ws-no-match`)

**Writing-system resolution.** For each of name, font, direction and keyboard, the first match wins: (1) front matter `writing-systems:`; (2) project LDML; (3) the likely script of the language and region from SIL langtags.json and Unicode's likely subtags, which then gives direction and font; (4) script defaults. A `dir` written on the element beats all of these. In steps 1 and 2 the entry is the one the tag matches (R-L1-29 to R-L1-31); an entry for the same writing system, from a host too, beats one matched across a region, and front matter beats the host otherwise.

**Implemented: steps 1, 3 and 4.** Step 2 (LDML) is specified here but not implemented in either implementation; nothing reads `writing-systems-dir:`. Step 4 covers direction and font; it has no keyboard (a keyboard comes from front matter only, R-L1-16).

Step 3 is a table from language, and language with region, to script, generated at build time from SIL langtags.json (release 26503.1554, data version 1.4 of 2026-11-06; MIT licence, Copyright (c) 2019-2025 SIL International; with Unicode CLDR 48.0 likely subtags for regions; generator `tools/gen-likely-script.mjs`; generated tables `packages/markdown-it-fwmd/src/likely-script.ts` and `filters/fwmd-likely-script.lua`). It covers about 7,700 languages, minority languages included. The script of a tag is its explicit script subtag (`ar-Latn` is Latn) or, when there is none, the likely script of its language and region subtags (`az-IR` Arab, `sr-ME` Latn, `zh-TW` Hant), or else of its language subtag (`ta` Taml, `ar` Arab, `seh` Latn, `sme` Latn, `zh` Hans, `ja` Jpan). The region is the two letters or three digits directly after the language. The table holds a region only where langtags and Unicode's likely subtags give the same script and it differs from the language's; any other region keeps the language's script. "The language's script" here is the one langtags gives, as in the table. Codes that name one language share its region entries, including three-letter and macrolanguage codes that langtags never writes with that region, such as `pan-PK` and `cmn-TW` (64 of the 124 region keys). The codes of a language are the tag and `tags` aliases without a hyphen of a langtags entry, plus its `iso639_3` when its `tag` has no hyphen; sets that share a code are combined. A langtags tag or alias `ll-RG` whose entry's script differs from the script of `ll` gives that script to `code-RG` for each code of `ll` that has the same script as `ll`, and the key is written only when the likely subtags of `code-RG` itself, after CLDR's language aliases, give that script too (`tools/gen-likely-script.mjs`). The generated table is data: a reader in another language can copy it, hyphenated keys included, instead of regenerating it, keeping the licence notices in `packages/markdown-it-fwmd/THIRD-PARTY-LICENSES.md`. Writing the script in the tag (`sr-Latn-RU`) always decides. A private-use tag (`x-...`), a script in the private-use range Qaaa-Qabx (`l1-private-script`), and a language langtags does not list have no script, hence no direction and no default font. Special script codes (Zxxx, Zyyy, Zzzz) are not scripts and are not in the table.

Known limitation: only step 2 (project LDML) is unimplemented. A tag that steps 1, 3 and 4 do not cover gets no font and no `dir` from FWMD.

**Script defaults (step 4).** Direction is `rtl` for Arab, Hebr, Syrc, Thaa, Nkoo, Adlm, Rohg, Mand and Samr, and `ltr` for every other script. The font is an SIL font where one exists for the script, otherwise the Noto family name (Noto Sans where there is no Noto Serif). The variant `fonipa` gives Doulos SIL and beats the script font. Fixtures: `l1-font-by-script`, `l1-likely-script`.

| Script | Direction | Default font |
|---|---|---|
| Latn, Cyrl | ltr | Charis SIL |
| Grek | ltr | Gentium Plus |
| Arab | rtl | Scheherazade New |
| Hebr | rtl | Ezra SIL |
| Ethi | ltr | Abyssinica SIL |
| Deva | ltr | Annapurna SIL |
| Mymr | ltr | Padauk |
| Khmr | ltr | Mondulkiri |
| Taml, Telu, Knda, Mlym | ltr | Noto Serif Tamil, Telugu, Kannada, Malayalam |
| Beng, Gujr, Guru, Sinh | ltr | Noto Serif Bengali, Gujarati, Gurmukhi, Sinhala |
| Orya | ltr | Noto Sans Oriya |
| Thai, Laoo, Tibt | ltr | Noto Serif Thai, Lao, Tibetan |
| Hans, Hant, Jpan, Kore | ltr | Noto Serif CJK SC, TC, JP, KR |
| Armn, Geor | ltr | Noto Serif Armenian, Georgian |
| other rtl scripts (Syrc, Thaa, Nkoo, Adlm, Rohg, Mand, Samr) | rtl | none |
| any other script | ltr | none |

The variant `fonipa` (IPA) gives the font Doulos SIL, and the direction ltr when no script is known. It beats the script's font.

- R-L1-7: Front matter wins over defaults, per property: a front matter entry with only `direction` still gets the script's font. (`l1-resolution-front-matter-wins`, `l1-fm-font`)
- R-L1-8: `dir` is written whenever the direction is known, both `ltr` and `rtl`: from front matter, else from the script table (step 4). It is not written when the direction is unknown. (`l1-rtl-script-default`, `l1-font-by-script`)
- R-L1-9: An explicit `dir=` on the element wins. (`l1-explicit-dir-wins`)
- R-L1-10: The font is written as `style="font-family: 'Name'"` in HTML. In LaTeX, a tag with a font, or one babel does not know, gets a switch `{\fwmdswitch{tag} ...}` that the filter defines with fontspec; the filter also emits `\usepackage{fontspec}`, and `\usepackage{gb4e}` when there is an example, through `header-includes`. The LaTeX output needs xelatex or lualatex and is **not compiled** by the test suite or by the authors of this draft (no TeX in the environment); only its text is checked. (`l1-fm-font`, `test_latex_smoke`, `test_latex_group_and_script_fonts`)
- A difference between front matter and LDML is reported as info, never an error; with step 2 unimplemented, that info is never emitted.

## L2. Glossed examples

A fenced code block with class `gloss` and an optional `#id`. A fence whose first word is `gloss`, as in ```` ```gloss ````, has that class, as in Pandoc: `{.gloss}` is not needed. A tool that rewrites a file keeps the form that was written. (`l2-gloss-bare-fence`) Each line is a tier: a backslash, a two-letter marker, optionally `-` and a BCP 47 tag, whitespace, then the text.

````
```{.gloss #ex-palit}
\tx-seh  ndapalita
\mb-seh  nda-  pa-   lit  -a
\ge-en   1SG-  PST-  buy  -FV
\ft-en   'I bought (it).'
```
````

Tier line: `^\\([A-Za-z]{2})(-<tag>)?[ \t]+(.*)$`, where `<tag>` is any run of non-space characters. The marker is any two letters; only the seventeen below are tiers, and any other two-letter marker is `fwmd.gloss.unknown-tier`.

**Tiers and FlexText.** Each tier maps to a FlexText interlinear item or FieldWorks model field.

| Marker | Tier | FlexText / FieldWorks item | Level | Default language | Count | Shown |
|---|---|---|---|---|---|---|
| `tx` | word text | `txt` on a word | word | vernacular | once, required | yes |
| `mb` | morph text | `txt` on a morph | morpheme | vernacular | once; with `ge` | yes |
| `lc` | lexical entry | `cf` (headword) | morpheme | vernacular | once; with `mb` | yes |
| `ge` | morph gloss | `gls` | morpheme | analysis | once; with `mb` | yes |
| `ps` | part of speech | `pos` | morpheme | analysis | once; with `mb` | yes |
| `wg` | word gloss | `WfiGloss.Form` | word | analysis | once | yes |
| `wc` | word category | `WfiAnalysis.Category` | word | analysis | once | yes |
| `wt` | word free translation | word-level free translation | word | analysis | once | yes |
| `ap` | approval | evaluation status | word | none (no language text) | once | only where not `approved` or `*` |
| `wa` | analysis ID | `WfiAnalysis` GUID | word | none (no language text) | once | no |
| `am` | allomorph ID | `WfiMorphBundle.Morph` GUID | morpheme | none (no language text) | once; with `mb` | no |
| `ms` | MSA ID | `WfiMorphBundle.Msa` GUID | morpheme | none (no language text) | once; with `mb` | no |
| `sn` | sense | `WfiMorphBundle.Sense` GUID | morpheme | none (no language text) | once; with `mb` | no |
| `wq` | word translation metadata | opaque `\wt` metadata | word | none (no language text) | once; with `wt` | no |
| `lt` | literal translation | `lit` | phrase | analysis | repeatable, per tag | yes |
| `ft` | free translation | `ft` | phrase | analysis | repeatable, per tag | yes |
| `nt` | note | `note` | phrase | analysis | repeatable, per tag | yes |

A tier with no language suffix takes the default for its type (R-L2-3): the front matter's `vernacular` for `tx`, `mb` and `lc`; its `analysis` for `ge`, `ps`, `wg`, `wc`, `wt`, `ft`, `lt` and `nt`. `ap`, `wa`, `am`, `ms`, `sn` and `wq` hold no language text and take no suffix.

- R-L2-1: `tx` is required; `tx`, `mb`, `lc`, `ge`, `ps`, `wg`, `wc`, `wt`, `ap`, `wa`, `am`, `ms`, `sn`, `wq` appear at most once; `ft`, `lt`, `nt` may repeat with different tags. Blank lines are ignored. (`l2-gloss-basic`, `l2-gloss-no-morphemes`, `l2-gloss-tiers`, `l2-gloss-full-rows`, `l2-gloss-wt-wq`)
- R-L2-2: A line that does not start with a marker is `fwmd.gloss.bad-line`; an unknown marker is `fwmd.gloss.unknown-tier`; a repeated tier (the same marker, and for `ft`/`lt`/`nt` the same effective tag compared case-insensitively, so an untagged `\ft` that defaults to `en` and `\ft-en` are a repeat) is `fwmd.gloss.duplicate-tier`; no `tx` is `fwmd.gloss.missing-tx`; `mb` without `ge` (or the reverse), `ps`, `lc`, `am`, `ms` or `sn` without `mb`, or `wq` without `wt`, is `fwmd.gloss.missing-tier`; a `wa`, `am`, `ms` or `sn` token that is not a GUID or `*` is `fwmd.gloss.bad-guid` (R-L2-12, R-L2-14); an `ap` token that is not `approved`, `unapproved`, `parser`, `none` or `*` is `fwmd.gloss.bad-approval` (R-L2-14); a language suffix on `ap`, `wa`, `am`, `ms`, `sn` or `wq` is `fwmd.gloss.bad-line`. All are errors and make the gloss invalid (R-L2-5). (`l2-check-gloss-bad-line`, `l2-check-gloss-unknown-tier`, `l2-check-gloss-duplicate-tier`, `l2-check-gloss-duplicate-default-tag`, `l2-check-gloss-missing-tx`, `l2-check-gloss-missing-tier`, `l2-check-gloss-ps-no-mb`, `l2-check-gloss-sn-no-mb`, `l2-check-gloss-sn-bad-guid`, `l2-check-gloss-sn-duplicate`, `l2-check-gloss-lc-no-mb`, `l2-check-gloss-am-bad-guid`, `l2-check-gloss-ms-bad-guid`, `l2-check-gloss-wa-bad-guid`, `l2-check-gloss-ap-bad-value`, `l2-check-gloss-ap-suffix`, `l2-check-gloss-wq-no-wt`, `l2-check-gloss-wq-suffix`)
- R-L2-3: A language tier without a tag takes the default language for its type. This is an error, `fwmd.gloss.missing-lang`, only when the front matter has no such default (no `vernacular` for `tx`/`mb`/`lc`, no `analysis` for `ge`/`ps`/`wg`/`wc`/`wt`/`ft`/`lt`/`nt`); that tier is then rendered with no `lang`. Non-language tiers (`ap`, `wa`, `am`, `ms`, `sn`, `wq`) have no default language and never raise `fwmd.gloss.missing-lang`. (`l2-gloss-default-lang`, `l2-check-gloss-no-default`)
- R-L2-4: Alignment (Leipzig rule 2). Split `mb` and `ge` on whitespace. A token ending in `-` or `=`, or followed by a token starting with one, joins the same word; inside a token `-` and `=` separate morphemes, so `nda-pa-lit-a` and `nda- pa- lit -a` mean the same. A token of only `-` or `=`, such as `--`, is one morpheme (`l2-gloss-separator-token`). The number of words in `tx`, `mb` and `ge` must be equal, and each word's morpheme counts in `mb` and `ge` must match. `ps` is morpheme-level and splits like `ge`: its words and each word's morpheme count must match `mb` (the Toolbox and FLEx Lex. Gram. Info convention). Otherwise `fwmd.gloss.misaligned`, reported on the offending line. `lc`, `am`, `ms` and `sn` are morpheme-level flat lists (not split on `-` or `=`): `lc` headwords carry their own affix marks and hyphens, and GUIDs contain hyphens, so each is counted as whitespace-separated tokens matching the total number of morphemes in `mb` across all words in order (`fwmd.gloss.misaligned` otherwise). `wg`, `wc`, `wt`, `ap`, `wa` and `wq` are word-level flat lists split on whitespace only, whose token count must match `tx` (`fwmd.gloss.misaligned` otherwise); they do not require `mb` (except `wq`, which requires `wt`). (`l2-gloss-multiword`, `l2-check-gloss-misaligned`, `l2-check-gloss-ps-misaligned`, `l2-check-gloss-sn-misaligned`, `l2-check-gloss-lc-misaligned`, `l2-check-gloss-wg-misaligned`, `l2-check-gloss-wa-misaligned`, `l2-check-gloss-wt-misaligned`, `l2-check-gloss-wq-misaligned`)
- R-L2-5: A structurally invalid gloss renders as `<pre class="gloss-invalid">` with its text exactly as written, line breaks included; in output that is not HTML it is a code block holding that text, with the same `id` where the format can carry one (plain text cannot). In LaTeX it is an escaped monospace `flushleft` block with `\phantomsection\label{id}` when it has an id and per-line `\fwmdswitch` font switches instead of `verbatim`, so non-Latin scripts get their fonts and `\end{verbatim}` in the source never breaks compilation. (`l2-check-gloss-misaligned`, `test_export_keeps_invalid_gloss`)
- R-L2-6: Rendering: each gloss is wrapped in `<div class="gloss">` holding visible rows in file order; contiguous aligned word/morpheme rows (`tx`, `mb`, `lc`, `ge`, `ps`, `wg`, `wc`, `wt`, `ap`) render inside `<table class="gloss">` with one column per morpheme, where `tx`, `wg`, `wc`, `wt` and `ap` cells span their word's morphemes (`mb`, `lc`, `ge` and `ps` have one cell per morpheme); phrase-level rows (`ft`, `lt`, `nt`) render outside the table as `<p class="ft|lt|nt">` inside `<div class="gloss">` so long notes and translations never stretch morpheme columns; every language cell or paragraph has the tier's `lang`, `dir` and font. Right-to-left tiers are marked `dir="rtl"`. In HTML, `ap` carries no language attributes, blanks cells holding `approved` or `*`, and is omitted entirely when every cell is `approved` or `*`; when a word's `\ap` value is `*` (punctuation), any cell of that word holding `*` in `mb`, `lc`, `ge`, `ps`, `wg`, `wc` or `wt` renders blank. Non-HTML exports (`plain`, `docx`, `latex`) print visible rows verbatim (still omitting all-approved/all-`*` `ap`) so word positions remain legible on unaligned lines. Hidden metadata and ID tiers (`wa`, `am`, `ms`, `sn`, `wq`) render no row (HTML) and no line (LaTeX and other output), and are not emitted as runs for spell checking; in HTML their non-`*` values are placed on the cells as `data-analysis` (`tx`), `data-allomorph` (`mb`), `data-msa` (`mb`), `data-sense` (`mb`) and `data-wt-meta` (`wt`). (`l2-gloss-sn`, `l2-gloss-full-rows`, `l2-gloss-wt-wq`, `l2-gloss-basic`, `l2-gloss-rtl`, `l2-gloss-fm-font`, `l2-gloss-long-note`)
- R-L2-7: Numbering. Every valid gloss block outside a group, in document order, is numbered from 1 and shown as `(n)`. An invalid gloss (R-L2-5) takes no number and nothing refers to it; the next valid example takes the next number. An `id` is unique across glosses and example groups (`fwmd.gloss.duplicate-id`, `l2-check-duplicate-id`). (`l2-check-gloss-invalid-no-number`)
- R-L2-8: A link `[(n)](#id)` to a gloss or group id has its text replaced by the current number (`(2)`, or `(2b)` for a member); the written text is free. A link whose text looks like `(2)` or `(2b)` to an unknown id is `fwmd.ref.unknown`. (`l2-gloss-two-examples-ref`, `l2-check-ref-unknown`, `l2-example-group`)
- R-L2-9: LaTeX output is a gb4e `exe` environment with `\gll` and `\trans`; `\mb` and `\ge` are kept adjacent inside `\gll` (any tier written between them, such as `\lc`, is emitted after `\ge`), `lc`, `wg`, `wc`, `wt` and visible `ap` print verbatim as plain lines without consecutive `\\`, and hidden tiers (`wa`, `am`, `ms`, `sn`, `wq`) and all-approved `ap` rows are omitted; references become `\ref{id}`; the filter adds `\usepackage{gb4e}` through `header-includes` (see R-L1-10 for the compile status). (`test_latex_smoke`, `test_latex_full_rows`, `test_latex_wt_wq`)
- R-L2-10: Sub-examples (normative). A div with class `example` groups gloss fences: `::: {.example #ex-group}`. The group takes the number `n`; its valid gloss members, which are its direct children, are lettered `a`, `b`, ... in order (`aa` after `z`). A member keeps its own optional `id`, and a bare member without `id` is allowed. `[(2b)](#ex-b)` is renumbered to the letter form, and a link to the group id gives `(2)`. An invalid member takes no letter, and a group with no valid member takes no number. A group with no gloss child is `fwmd.example.empty`. Other content in the group is kept as it is. HTML: a `div.example#id` holding `span.example-number` `(n)`, then one `div.example-member` per member holding `span.example-letter` `a.` and `div.gloss`. LaTeX: `exe`, `\ex`, an `xlist` of `\ex` members. (`l2-example-group`, `l2-check-example-empty`, `l2-check-example-invalid-member`)
- R-L2-11: The language tag of a gloss tier is checked like any other. A tier tag that is not BCP 47 is `fwmd.lang.invalid-tag` (error) and the tier is rendered with no `lang` attribute, and no default is substituted. A well-formed tag not declared under `writing-systems` is `fwmd.ws.undeclared` (warning). (`l2-check-gloss-bad-tier-tag`, `l2-check-gloss-undeclared-ws`)
- R-L2-12: The `sn` tier carries the lexicon sense a morpheme's gloss was picked from (FieldWorks `WfiMorphBundle.Sense`). `sn` may appear anywhere among the tiers (before or after `mb`), and a second `sn` is `fwmd.gloss.duplicate-tier`. Each token is a full GUID, exactly `8-4-4-4-12` hex digits with no braces, either case, and the case is kept as written; it names a `LexSense`, or `*` for a morpheme with no sense (a typed gloss). `sn` takes no language suffix, because it holds no language text; `\sn-en` is `fwmd.gloss.bad-line`, and `sn` has no default language, so it never raises `fwmd.gloss.missing-lang`. A token that is neither a GUID nor `*` is `fwmd.gloss.bad-guid` (error, on the token), and each bad token gets its own diagnostic. An empty `\sn` line against `n > 0` morphemes is `fwmd.gloss.misaligned` (0 tokens, `n` morphemes). The tokens count morphemes flat across all words of `mb`, in order. The tier is optional. It renders no visible row or line, and its non-`*` GUIDs are emitted as `data-sense` on the corresponding `<tr class="mb">` cells in HTML. Importers such as FieldWorks may use it to set the morph bundle's sense. An unknown tier marker other than the defined ones stays `fwmd.gloss.unknown-tier`. (`l2-gloss-sn`, `l2-gloss-sn-star`, `l2-check-gloss-sn-bad-guid`, `l2-check-gloss-sn-suffix`, `l2-gloss-sn-multiword`)
- R-L2-13: Words of one gloss (a rule for writers; Leipzig rule 4). A tool that writes one picked form, or one gloss or category a person typed, writes it as one word of `tx`, or one morpheme of `mb`, `ge` or `ps`, because white space separates words, and `-` and `=` separate morphemes (R-L2-4). The words of one value are joined with a period: `some people` is written `some.people`, `mother-in-law` is `mother.in.law` and `a=b` is `a.b`. No period is added next to a `.`, `,`, `;`, `:`, `/`, `-` or `=` that stands there already (`prob. yes` is `prob.yes`, `run, flee` is `run,flee`). White space here includes line breaks and every Unicode space. In `tx`, `-` and `=` are ordinary characters and stay (`mother-in-law`). A `-` or `=` at the edge of a morpheme stays (`-FV`, `1SG-`), except at the edge of a word that has a neighbouring word on that side, where it would join the two words and is left out. An empty value is written `?`, and so is one for `mb`, `ge` or `ps` that holds only `-` and `=`; in `tx` a `-` or `=` standing alone is a word and stays. A person's text for `mb` is different: there a `-` or `=` between two pieces divides the morpheme, as it does in the file (`ny-umba` is the two morphemes `ny-` and `umba`), and a writer gives each new morpheme `?` in `ge` and `ps` and, after the edit, `*` in `sn` to every piece. Readers need no new rule: a period is an ordinary character. (`l2-gloss-word-period`)
- R-L2-14: Full interlinear rows (`lc`, `wg`, `wc`, `ap`, `wa`, `am`, `ms`; ADR 0004, #266). All seven rows are optional; a block without them means what it did before. `?` means a value is expected and none is known; `*` means none applies (for example punctuation) or no ID. Punctuation is its own `tx` word with `*` in the other rows; in HTML tables, when a word's `\ap` is `*`, `*` cells in `mb`, `lc`, `ge`, `ps`, `wg`, `wc` and `wt` render blank (non-`*` values such as `?` stay visible), while non-HTML exports print visible rows verbatim. `ap` holds one lowercase token per word of `tx`: `approved` (default user agent approves), `parser` (not human-approved; parser agent approves or parser supplied it), `unapproved` (stored, neither of the above), `none` (no analysis) or `*` (punctuation). Any other token is `fwmd.gloss.bad-approval` (error, on the token). Without an `ap` row a block claims nothing about approval; writers that know approval always write `ap`. `wa` (per word, `WfiAnalysis`), `am` (per morpheme, `WfiMorphBundle.Morph`) and `ms` (per morpheme, `WfiMorphBundle.Msa`) follow the same GUID/`*`, no-suffix and flat-count rules as `sn` (R-L2-12). In HTML, non-`*` IDs are exposed as `data-analysis` on `<tr class="tx">` cells and `data-allomorph`, `data-msa` and `data-sense` on `<tr class="mb">` cells; hidden ID rows render no row or line in any format and are skipped by `runs`. `lc`, `wg`, `wc`, `ap`, `wa`, `am` and `ms` each appear at most once (repeating `wg`, `wc`, `ge` or `ps` by language may be added later). Recommended writer order is `tx mb lc ge ps wg wc wt ap ft lt nt wa am ms sn wq`, keeping ID and metadata rows last; readers display visible rows in file order. An ID is a claim about the text beside it: a consumer with the project checks that the analysis' wordform matches `tx` (ignoring case) and the allomorph matches `mb` before using it, and otherwise treats it as `*`. (`l2-gloss-full-rows`, `l2-gloss-ap-hidden`, `l2-gloss-ap-punctuation`, `l2-gloss-lc-hyphens`, `l2-check-gloss-ap-bad-value`, `l2-check-gloss-ap-suffix`, `l2-check-gloss-wa-bad-guid`, `l2-check-gloss-wa-suffix`, `l2-check-gloss-am-bad-guid`, `l2-check-gloss-ms-bad-guid`, `l2-check-gloss-lc-no-mb`, `l2-check-gloss-am-no-mb`, `l2-check-gloss-ms-no-mb`, `l2-check-gloss-lc-misaligned`, `l2-check-gloss-wg-misaligned`, `l2-check-gloss-wa-misaligned`)
- R-L2-15: Word-level free translations (`wt`, `wq`; ADR 0004, `PanGloss#1853`). Both rows are optional. `wt` is a visible word-level tier with default language `analysis`, optional `-<bcp47>` suffix, at most once per block, and one whitespace-separated token per `tx` word (`fwmd.gloss.misaligned` otherwise). Tokens may contain `|`-joined readings, `.`-joined spaces (R-L2-13), `?`, or `*`. In HTML, `<tr class="wt">` spans each word's morphemes with the tier's `lang`, `dir` and font; when a word's `\ap` is `*`, a `*` cell in `\wt` renders blank. In non-HTML exports (`plain`, `docx`, `latex`), `\wt` prints verbatim as a plain line (in LaTeX gb4e, after `\ge`; in broken-gloss LaTeX fallback, with an analysis-language `\fwmdswitch{<tag>}`). Spell-check `runs` emits `wt` with its effective `lang`. `wq` is an optional hidden word-level metadata tier with no language text and no language suffix (`\wq-en` is `fwmd.gloss.bad-line`; never raises `fwmd.gloss.missing-lang`), appearing at most once, requiring `wt` (`fwmd.gloss.missing-tier` without `wt`), and having one opaque non-whitespace token per `tx` word (`fwmd.gloss.misaligned` otherwise; `*` means no metadata). Its internal micro-syntax is not validated. `wq` renders no row in HTML, no line in LaTeX/plain/docx, and is skipped by `runs`; non-`*` `wq` tokens are placed as `data-wt-meta` on the corresponding `<tr class="wt">` `<td>` cells in HTML (omitted when `*`). (`l2-gloss-wt-wq`, `l2-check-gloss-wq-no-wt`, `l2-check-gloss-wq-suffix`, `l2-check-gloss-wt-misaligned`, `l2-check-gloss-wq-misaligned`)
- R-L2-16: Acceptability / grammaticality judgement (`judgement=...`; ADR 0004, #294). An optional fence attribute `judgement` keeps an example-level acceptability mark separate from `\tx` text (for example `judgement="*"`, `judgement="?"`, `judgement="??"`, `judgement="#"`). Any non-empty value with no whitespace is accepted; an empty or whitespace-containing value is the error `fwmd.gloss.bad-judgement` and is ignored during rendering (the gloss still renders without `data-judgement` or a mark). The attribute does **not** claim *who* judged the form: it may mean "refused by a formal grammar" or "unacceptable to a speaker". Existing files that write a literal `*` in `\tx` without `judgement` remain valid; when both a valid `judgement` attribute is set and the first `\tx` word starts with `*`, `?` or `#`, the checker emits the warning `fwmd.gloss.duplicate-judgement` on that first `\tx` word (the gloss still renders). In HTML, a valid judgement is placed as `data-judgement` (HTML-escaped) on `<div class="gloss">` (not on the outer `.example` or `.example-member` wrapper) and rendered as `<span class="gloss-judgement">` before `<table class="gloss">`; the default stylesheet aligns it beside the first row in a separate grid column so morpheme columns never shift. In LaTeX (`gb4e`), a valid judgement is emitted as `\ex[<escaped>]{<body>}` (wrapping `\label{...}` and the example body in braces, with `#` escaped as `\#`). In plain and DOCX exports, it is prefixed directly before the first visible line of the gloss. In `runs`, examples whose valid `judgement` contains `*` skip vernacular tiers (`tx`, `mb`, `lc`) so ungrammatical forms stay out of word lists and spell checking, while analysis-language tiers (`ge`, `ps`, `wg`, `wc`, `wt`, `ft`, `lt`, `nt`) are still emitted. Inline spans with judgements are deferred. (`l2-gloss-judgement`, `l2-check-gloss-duplicate-judgement`, `l2-check-gloss-bad-judgement`)


## L3. FieldWorks references

Ported from Motif's FieldWorks Markdown spec (`textediting/docs/formats/fieldworks-markdown.md`), which stays the authority. Every reference to a FieldWorks object is a Markdown link to the object's project path with `guid=`. The GUID is the identity; the path is a hint refreshed on write.

```
See [palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}.
```

- R-L3-1: Top folders are `lexicon`, `texts`, `grammar`, `notebook`, `lists`, `reversals`, `objects` and `files`. A homograph number is in parentheses (`palit(2)`); siblings with one name get eight GUID digits. (`l3-link-path`, `l3-link-path-forms`)
- R-L3-2: `/objects/<guid>` addresses any object by identity. `.name` says the link text follows the target's name. A glossed example elsewhere is a link to a text segment with class `.example` and `guid=`. (`l3-link-object-alias`)
- R-L3-3: A `guid=` value on a link or a picture, and the tail of an `/objects/` path, must be a GUID, else `fwmd.link.bad-guid`. (`l3-check-bad-guid`, `l3-check-bad-guid-objects`, `l3-check-bad-guid-picture`)
- R-L3-4: In HTML, attributes that are not HTML5 are written with a `data-` prefix (`guid` becomes `data-guid`), as Pandoc does. (`l3-link-path`)
- R-L3-5: A picture is an image link to its file path, `![caption](pictures/hut.jpg)`. The GUID is present for a picture FieldWorks already has, `{guid=...}`, and absent for a new one: a picture with no GUID is a new picture and is valid FWMD. Readers and any canonical or serialised form keep its path, caption and attributes; FieldWorks gives it a GUID when the Guide goes back into FieldWorks. (`l3-picture-guid`, `l3-picture-new`)
- Not specified here: the five link forms (root path, file-relative, `silfw://`, `motif://`, alias), stored `url=`, tools, fragments, and queries. They stay in Motif's spec until a second consumer needs them.

## Check mode

This section is the single source of the check rules, codes and severities. There are two checkers and both must produce the same code, severity and line for every fixture's `expected-errors.json`, and the same `column` and `endColumn` wherever the fixture gives them; message text is not compared.

- Pandoc: `pandoc -f <dialect>+sourcepos -L filters/fwmd.lua -M fwmd-check=true -t native -o /dev/null file.md` writes one JSON object per line to stderr, `{"severity","code","line","column"?,"endColumn"?,"message"}`, sorted by line, and exits 1 if any has severity `error`.
- Editors: `check(src, options?)` in `markdown-it-fwmd` returns `{code, severity, message, line, endLine?, column?, endColumn?}[]` in the same order. `node dist/cli.js --check file.md` prints the same JSON lines as the filter and exits 1 on an error.

Severities: `error`, `warning`, `info`. Lines are 1-based lines of the file, front matter included. `endLine` is optional and given only where exact.

**Attribute lines.** A diagnostic about an attribute on a line above a block (R-L1-18) is on that line, not on the block's. (`l1-check-block-attrs`)

**Refused values (`fwmd.attr.bad-value`).** Check mode starts from what Pandoc parsed. (`l1-check-bad-value`, `l1-check-bad-value-nested`, `l1-check-not-a-block`)

- On every element Pandoc gave attributes, a value made only of the bare characters is fine. Any other is compared with what is written: an empty value, a `\`, a `"`, a tab or other control character, a character reference, an escape or a line break is the error; a bare value is never reported; so is a backtick on a gloss fence.
- Pandoc composes what it reads (NFC), so a value is compared with the composed form of what is written. (`l1-check-attr-value-nfd`)
- In text Pandoc left as text, a value in single quotes or holding a `"` is reported when its block is otherwise well formed and stands directly after `]`, emphasis, a code span, a link or a picture, or at the start or end of a paragraph, table cell or heading (at the end, not after a letter or `(`). Code, link targets and titles, reference definitions and raw HTML are not text.
- Not reported: other blocks Pandoc left as text, among them a `:::` or fence line, an unescaped `|` that splits a table cell, a line break on a heading or fence, and a block longer than 500 bytes.
- Without a file (standard input) there is no source to compare with: only an empty value, a `\`, a `"`, a control character or a backtick on a gloss fence is found, on elements alone and without a column. Pandoc has already turned tabs into spaces.

**Footnotes.** A note is checked where it is referenced, so what it holds is reported once for each reference, at its place in the definition; a gloss with an `#id` in a note used twice is a `fwmd.gloss.duplicate-id`. A note that no reference uses is not checked. Examples in a note are numbered where it is referenced. (`l1-check-footnotes`)

**Columns (R-CK-1).** The token-level codes carry `column` and `endColumn`: `fwmd.attr.bad-value`, `fwmd.lang.invalid-tag`, `fwmd.lang.no-vernacular`, `fwmd.lang.no-analysis`, `fwmd.lang.duplicate`, `fwmd.ws.undeclared`, `fwmd.ws.region-ignored`, every `fwmd.gloss.*` code, `fwmd.ref.unknown` and `fwmd.link.bad-guid`. No other code has a column: `fwmd.version.unsupported`, `fwmd.ws.bad-keyboard` (front matter) and `fwmd.example.empty` are line-only.

- Both are 1-based and count UTF-16 code units of the file's line, so they map straight to a VS Code range, `(line - 1, column - 1)` to `(line - 1, endColumn - 1)`. A tab is one unit. `endColumn` is the column just after the last unit of the token. Both count the line as written, also when it is not NFC (FieldWorks stores decomposed text). Pandoc composes its input and counts the composed line, so `fwmd.lua` matches the two forms; where a place has no exact counterpart (inside marks that composing reorders, or inside a character that composes to several) the diagnostic has no column. (`l1-check-columns-nfd`, `l2-check-columns-nfd`, `l1-check-attr-value-nfd-columns`) `line` is the line the token is on, which for a span or link that runs over several lines is the line of the offending token, not of the `[`.
- What the range covers: for `fwmd.attr.bad-value`, the value as written from its opening quote to just after its closing quote (after a `"` inside it, to the last `"` of the block), on the line of the opening quote; a value that cannot be placed in the source (a line break inside it, for one) has the element's line and no column; for `fwmd.lang.invalid-tag`, `fwmd.ws.undeclared` and `fwmd.ws.region-ignored`, the value of `lang=` (without quotes), or the `.v` or `.a` token when the tag comes from the front matter default, or the tag after `-` in a gloss tier marker; for `fwmd.lang.no-vernacular` and `fwmd.lang.no-analysis`, the `.v` or `.a` token; for `fwmd.lang.duplicate`, the whole attribute block `{...}`; for `fwmd.link.bad-guid`, the value of `guid=` or the text after `/objects/`; for `fwmd.ref.unknown`, the target `#id` of the link; for `fwmd.gloss.duplicate-id`, the `#id` token of the opening line.
- Gloss codes point at a token of a tier line: `fwmd.gloss.bad-line` at its first word; `fwmd.gloss.bad-guid` at the offending token of the `\wa`, `\am`, `\ms` or `\sn` line; `fwmd.gloss.bad-approval` at the offending token of the `\ap` line; `fwmd.gloss.bad-judgement` at the value of `judgement=` (between quotes when non-empty, or including the quotes when empty); `fwmd.gloss.duplicate-judgement` at the first word of the `\tx` line; `fwmd.gloss.unknown-tier` and `fwmd.gloss.missing-lang` at the marker (`\xx`); `fwmd.gloss.duplicate-tier`, `fwmd.gloss.missing-tier` and `fwmd.gloss.misaligned` at the marker with its suffix (`\ge-en`) of the offending tier line; `fwmd.gloss.missing-tx` at the opening fence (the backticks to the end of the line). A tier line inside a block quote or list item is found after its prefix.
- How the token is found: both checkers read the file's own lines. Pandoc gives the position of each span, div, link and code block (`+sourcepos`) and `fwmd.lua` reads the attribute block that ends the span, or follows the link. markdown-it tokens have no offsets, so `markdown-it-fwmd` matches by order: the k-th span of a paragraph is the k-th well-formed `[...]{...}` in its source lines (brackets nest, code spans and escapes are skipped), and the k-th link is the k-th `[...](...)`. If the same text occurs twice on a line, the order of occurrence decides, which is the order of the `[`; nested spans are ordered by their opening bracket. A block that cannot be found (reference-style links, for example) leaves the diagnostic without a column, and a line-only diagnostic is still correct. `fwmd.lua` has no columns when the input is not a file (standard input). (`l1-check-columns-order`, `l1-check-columns-text`, `l1-check-columns-containers`, `l3-check-columns-links`, and the `expected-errors.json` of every other check fixture of these codes)

| Code | Severity | Fixture |
|---|---|---|
| `fwmd.version.unsupported` | error | `l1-check-version-unsupported` |
| `fwmd.attr.bad-value` | error | `l1-check-bad-value`, `l1-check-bad-value-nested`, `l2-check-gloss-bad-value` |
| `fwmd.lang.invalid-tag` | error | `l1-check-bad-tag`, `l1-check-block-attrs`, `l1-check-attr-value-columns`, `l1-check-footnotes`, `l2-check-gloss-bad-tier-tag` |
| `fwmd.lang.no-vernacular` | error | `l1-check-no-vernacular` |
| `fwmd.lang.no-analysis` | error | `l1-check-no-analysis` |
| `fwmd.lang.duplicate` | error | `l1-check-duplicate-lang` |
| `fwmd.ws.undeclared` | warning | `l1-check-undeclared-ws`, `l2-check-gloss-undeclared-ws` |
| `fwmd.ws.bad-keyboard` | warning | `l1-check-bad-keyboard` |
| `fwmd.ws.region-ignored` | info | `l1-check-ws-region` |
| `fwmd.gloss.bad-line` | error | `l2-check-gloss-bad-line`, `l2-check-gloss-sn-suffix`, `l2-check-gloss-ap-suffix`, `l2-check-gloss-wa-suffix`, `l2-check-gloss-wq-suffix` |
| `fwmd.gloss.unknown-tier` | error | `l2-check-gloss-unknown-tier` |
| `fwmd.gloss.duplicate-tier` | error | `l2-check-gloss-duplicate-tier`, `l2-check-gloss-duplicate-default-tag`, `l2-check-gloss-sn-duplicate` |
| `fwmd.gloss.missing-tx` | error | `l2-check-gloss-missing-tx` |
| `fwmd.gloss.missing-tier` | error | `l2-check-gloss-missing-tier`, `l2-check-gloss-ps-no-mb`, `l2-check-gloss-sn-no-mb`, `l2-check-gloss-lc-no-mb`, `l2-check-gloss-am-no-mb`, `l2-check-gloss-ms-no-mb`, `l2-check-gloss-wq-no-wt` |
| `fwmd.gloss.missing-lang` | error | `l2-check-gloss-no-default` |
| `fwmd.gloss.misaligned` | error | `l2-check-gloss-misaligned`, `l2-check-gloss-ps-misaligned`, `l2-check-gloss-sn-misaligned`, `l2-check-gloss-lc-misaligned`, `l2-check-gloss-wg-misaligned`, `l2-check-gloss-wa-misaligned`, `l2-check-gloss-wt-misaligned`, `l2-check-gloss-wq-misaligned` |
| `fwmd.gloss.bad-guid` | error | `l2-check-gloss-sn-bad-guid`, `l2-check-gloss-wa-bad-guid`, `l2-check-gloss-am-bad-guid`, `l2-check-gloss-ms-bad-guid` |
| `fwmd.gloss.bad-approval` | error | `l2-check-gloss-ap-bad-value` |
| `fwmd.gloss.bad-judgement` | error | `l2-check-gloss-bad-judgement` |
| `fwmd.gloss.duplicate-judgement` | warning | `l2-check-gloss-duplicate-judgement` |
| `fwmd.gloss.duplicate-id` | error | `l2-check-duplicate-id` |
| `fwmd.example.empty` | error | `l2-check-example-empty` |
| `fwmd.ref.unknown` | error | `l2-check-ref-unknown` |
| `fwmd.link.bad-guid` | error | `l3-check-bad-guid`, `l3-check-bad-guid-objects`, `l3-check-bad-guid-picture` |

`fwmd.ws.region-ignored` is the one code with severity `info`. Both implementations check, so "both implementations" in this spec means render and check.

## Conformance

A processor at level Ln passes every fixture of levels L0..Ln. `fixtures/status.yaml` lists each fixture against each implementation as `pass`, `xfail` or `untested`. Fixture ids start with their level; ids containing `-check-` have `expected-errors.json`.
