# FieldWorks Linguistic Markdown (FWMD): owner decisions, 2026-12-14

Repo: github.com/johnml1135/Fieldworks-Linguistic-Markdown (empty at start).

## Core ADR (the reason this exists)
Linguistic analysis written in Markdown as a first-class citizen: text in any mix of languages, each with its own writing system (BCP 47 tag; font, direction, Keyman keyboard), plus interlinear glossed examples. Files must render, edit, and copy/paste everywhere. The first customer is AI writing grammar guides and analysis for the Motif CLI. Files must be checkable by a parser and renderable anywhere: Motif, VS Code (Vern), Paratext 10 Studio, GitHub, journals.

## Decisions
1. Authority: FieldWorks' data model, then Motif. Pandoc defines syntax; FieldWorks and Motif define meaning.
2. Dialect: Pandoc `commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists-task_lists-implicit_header_references`.
   On: attributes, bracketed_spans, fenced_divs, pipe_tables, yaml_metadata_block, footnotes, raw_html, raw_attribute, superscript, subscript, strikeout.
   Evidence: scratchpad/cmx-eval/REPORT.md and matrix.md.
3. Portable subset rules:
   - bare attribute values only (no quotes, escapes, spaces); no space before `{` (values: replaced by decision 35)
   - blank line before and after every `:::`
   - no line blocks, table captions, definition lists, or implicit figures
   - no reliance on smart punctuation or on spaces at span edges
   - table language goes on a wrapping div, plus spans inside cells
4. Language: `[x]{lang=<BCP 47>}` and `::: {lang=.. dir=..}`.
   - `.v` = the default vernacular, `.a` = the default analysis language (both from front matter).
   - `ws=` from Motif's old profile is renamed `lang=`, with no alias (owner no-legacy rule).
5. Writing-system resolution, per property (name, font, direction, keyboard), first match wins:
   (1) front matter `writing-systems:`, which WINS (owner) → (2) project LDML (`writing-systems-dir:` or the Motif/FieldWorks project) → (3) SIL langtags.json (script/region → direction) → (4) script defaults (direction from the Unicode script; font by script; no keyboard).
   - The checker reports a difference between front matter and project LDML as info only; front matter still wins.
   - AI authors write only `lang=`; Motif's export fills in the front matter.
   - Field names follow LDML / SIL WritingSystemDefinition terms.
   Front matter keys: `fwmd: 1`, `vernacular:`, `analysis:`, `writing-systems: {tag: {name, font, keyboard, direction}}`, `writing-systems-dir:`.
6. Interlinear: option A, a fenced code block with class `gloss`, an optional `#id`, and Toolbox/Scription-style tier markers, each with a BCP 47 suffix:
   ````
   ```{.gloss #ex-palit}
   \tx-seh  ndapalita
   \mb-seh  nda-  pa-   lit  -a
   \ge-en   1SG-  PST-  buy  -FV
   \ft-en   'I bought (it).'
   ```
   ````
   - Tiers map to FlexText items (word txt, morph txt, gls, phrase ft).
   - Alignment check uses Leipzig rule 2: morpheme and gloss counts match, by hyphens and spaces.
   - Numbering: the filter numbers examples; references are plain links `[(1)](#ex-palit)` that the renderer renumbers.
   - Sub-examples: open question, propose a design.
   - Inspiration: pandoc-ling (layouts), Scription (per-tier tags), Toolbox markers.
7. Converter: Pandoc (native binary, or pandoc-wasm in the browser) plus OUR ONE Lua filter. Upstream PRs for Pandoc writer gaps:
   - LaTeX drops tags it doesn't know;
   - ODT and Typst keep only the primary subtag;
   - JATS and ODT drop `dir`.
8. Checker: the same Lua filter in check mode, run with `-f commonmark_x+sourcepos`; it gives line-numbered errors for AI authors. (Superseded by 25: there are now two checkers.)
9. Ownership:
   - Motif owns FieldWorks rich text ↔ Markdown (already written, Markdig + its extension), and Markdown ↔ FieldWorks HTML.
   - Vern owns the editor GUI and keyboard switching; Paratext 10 Studio gets Vern's editor as an extension.
   - FieldWorks back-mapping comes later.
10. Conformance levels: L0 plain CommonMark readable; L1 language spans and divs + writing systems; L2 gloss/interlinear + example numbering; L3 FieldWorks references (`/objects/<guid>`, `/lexicon/..`, `/texts/..`) and queries.
11. MyST is the long game: a MEP for `lang`/`dir` and Pandoc-style attributes. Progress is tracked as mystmd's pass rate on the shared fixtures.
12. Minimal plugins (owner): only TWO pieces of rendering code that FWMD owns:
    - `fwmd.lua`, one Pandoc Lua filter that renders and checks;
    - `markdown-it-fwmd`, one markdown-it plugin (TypeScript) on top of the existing markdown-it-attrs + markdown-it-bracketed-spans. (markdown-it-attrs was later replaced by `src/attrs.ts`, issue #73.)
    Everything else must argue for its existence. Python is used only for the test runner.
    Dropped: Rust core, mystmd plugins, executable plugins, Pandoc JSON filters, pandoc-ling as a dependency, a separate fenced-divs plugin (markdown-it-fwmd parses `:::{...}` itself, or we PR upstream).
13. One set of test cases (data) runs against every implementation through a pytest runner. Pandoc `commonmark_x` is the syntax reference; expected FWMD semantics come from FieldWorks/Motif.

## Evidence files (scratchpad /tmp/claude-1000/s/602434382540/scratchpad/)
fwmd-local-survey.md, myst-ecosystem.md, myst-ecosystem-2.md, myst-spike/REPORT.md, mystmd-lsp-assess/REPORT.md, myst-plugins-survey.md, pandoc-eval/REPORT.md, parsers-igt-survey.md, cmx-eval/REPORT.md + matrix.md, pt10-names.md, prior-ling-md.md

## Owner decisions, round 2 (2026-12-14)

These change or settle items above. Spec rules and fixtures are named so each can be found.

14. Tiers: `tx`, `mb`, `ge`, `ps`, `lt`, `ft`, `nt`, mapped to FlexText as word `txt`, morph `txt`, `gls`, `pos`, `lit`, phrase `ft`, `note`. Table in spec L2 and ADR 0004; fixture `l2-gloss-tiers`. (Settles the `lt`/`nt` question; adds `ps`.)
15. A tier with no language suffix takes the default for its type: `tx` and `mb` the vernacular, `ge`, `ps`, `lt`, `ft`, `nt` the analysis language. Error (`fwmd.gloss.missing-lang`) only when the front matter has no such default. Spec R-L2-3; fixtures `l2-gloss-default-lang`, `l2-check-gloss-no-default`. (Replaces "missing tag is an error".)
16. `dir` is always written when the direction is known, `ltr` and `rtl`. Spec R-L1-8; fixtures `l1-rtl-script-default`, `l1-font-by-script`. (Replaces "only rtl, or stated in front matter"; amends decision 5.)
17. The front matter key names (`writing-systems`, `direction`, LDML-style) stay. Motif follows (sillsdev/motif#1598). Motif issues #1597-#1600 are in `tracking/upstream.md`.
18. Sub-examples (`.example` div, lettered members) are accepted and normative, implemented in both implementations. Spec R-L2-10; fixtures `l2-example-group`, `l2-check-example-empty`, `l2-check-example-invalid-member`. (Settles the open question in decision 6.)
19. Licence: not chosen yet. (Superseded by 20.)

## Owner decisions, round 3 (2026-12-14)

20. Licence is MIT, copyright holder John Lambert, 2026. `LICENSE` added; `package.json` says `"license": "MIT"` and is no longer `private`; README says so. (Supersedes 19.)
21. The fonts for Hebr, Ethi and Deva (Ezra SIL, Abyssinica SIL, Annapurna SIL) are accepted.
22. A tag outside the built-in script table gets no font and no `dir` until resolution steps 2 and 3 exist. Accepted as a known limitation; stated in the spec (L1, step 4).
23. `ps` is morpheme-level, aligned to `\mb` morphemes like `\ge` (Toolbox and FLEx Lex. Gram. Info convention), not word-level. It needs `mb` (`fwmd.gloss.missing-tier` otherwise). Spec table and R-L2-2/4/6, ADR 0004, both implementations; fixtures `l2-gloss-tiers`, `l2-check-gloss-ps-misaligned`, `l2-check-gloss-ps-no-mb`, expected outputs hand-edited, not blessed. (Amends 14.)
24. An untagged tier and an explicitly tagged tier with the same effective tag (`\ft` defaulting to `en`, plus `\ft-en`) is `fwmd.gloss.duplicate-tier`. Spec R-L2-2; fixture `l2-check-gloss-duplicate-default-tag`. (Round-2 review P3.)

## Owner decisions, round 4 (2026-12-14)

25. One set of check rules, codes, severities and test cases, owned by FWMD (the spec's check section and the fixtures' `expected-errors.json`), and two checkers: `fwmd.lua` in check mode for Pandoc and the Motif CLI, and `markdown-it-fwmd` for editors (Vern, VS Code, Paratext 10). Both emit the same diagnostic codes and severities and are tested against the same fixtures. `markdown-it-fwmd` exports `check(src, options?)` and `resolveWritingSystem(tag, frontMatter)`, and its CLI has `--check`. (Supersedes 8; amends 12, which no longer says the plugin only renders.)
26. Extension attributes and keys: attributes and front matter keys FWMD does not define (Motif's `bold=on`, `custom-style=`, `field=`, `p6=..`, `record:`) are preserved verbatim by tools that rewrite a file, ignored when rendering (HTML writes `data-<name>`; Pandoc may honour `custom-style` for DOCX) and never reported by either checker. Spec R-L1-12; fixture `l1-extension-attributes`.
27. File name: `.fw.md` is recommended (it ends in `.md`, so every Markdown tool opens it). The front matter `fwmd: 1` is the real marker; a file name is never required. Spec R-L1-13.
28. Malformed attribute blocks (`[d]{lang=q q}`, `{x=}`, a bare key) are not attributes: both implementations leave the text literal and report nothing, as Pandoc does. Spec R-L1-14; fixture `l1-malformed-attributes`. Extension attributes on gloss fences are written as `data-*` too (R-L1-12).

## Owner decisions, round 5 (2026-12-14, Vern's markdown-it-fwmd 0.1.0 review)

Vern tested `markdown-it-fwmd` 0.1.0 and asked for four changes; each is decided here. Spec rules, fixtures and ADRs are named so each can be found.

29. Token-level diagnostics carry `column` and `endColumn`: 1-based, UTF-16 code units, `endColumn` just past the token, pointing at the offending attribute value or tier token. The codes with a column are `fwmd.lang.*`, `fwmd.ws.undeclared`, `fwmd.gloss.*`, `fwmd.ref.unknown` and `fwmd.link.bad-guid`; front matter and version rules stay line-only. Both checkers read the source lines (Lua from `+sourcepos` positions, TypeScript by matching tokens to source text by order of occurrence, documented in the spec). The runner compares `column` and `endColumn` when `expected-errors.json` gives them. Spec "Check mode", R-CK-1; fixtures `l1-check-columns-*`, `l3-check-columns-links` and all check fixtures of these codes; ADR 0006. (Amends 25.)
30. Writing-system resolution step 3 is implemented, as the likely script of the language. The table is generated at build time from SIL langtags.json (MIT, Copyright (c) 2019-2025 SIL International; CLDR was not needed), release 26503.1554, by `tools/gen-likely-script.mjs` into `packages/markdown-it-fwmd/src/likely-script.ts` and `filters/fwmd-likely-script.lua`. The font-by-script table now also has Taml, Telu, Knda, Mlym, Beng, Gujr, Guru, Orya, Sinh, Mymr, Khmr, Thai, Laoo, Tibt, Hans, Hant, Jpan, Kore, Armn, Geor and Grek: an SIL font where one exists (Padauk, Mondulkiri, Gentium Plus), otherwise Noto. Only step 2 (project LDML) remains unimplemented. Spec L1 "Writing-system resolution", R-L1-17; fixtures `l1-likely-script`, `l1-font-by-script`; ADR 0005. The expected HTML of every fixture that uses `seh` or `en` gained `dir="ltr"` and the Latn font, by decision 16. (Supersedes 22; amends 21.)
31. The front matter `keyboard:` value is `keyman:<id>` (a Keyman keyboard id, `[a-z0-9_]+`) or `system:<layout>` (an operating-system layout name or id, opaque). Anything else is the warning `fwmd.ws.bad-keyboard` on the line of the key. `resolveWritingSystem` returns `keyboard` as written and `keyboardRef: {kind, id}` when it is valid. Spec R-L1-16; fixture `l1-check-bad-keyboard`. The fixtures that said `Sena Keyboard` now say `keyman:sena`.
32. `markdown-it-fwmd` 0.2.0 ships ESM and CommonJS (`dist/esm`, `dist/cjs`) behind an `exports` map for `.`, `./ws` and `./check`, with types. `./ws` (`resolveWritingSystem`, `parseFrontMatter`) imports no markdown-it: a bundle of it is 1,392 B before the langtags table. `sideEffects: false`; `markdown-it` is a peer dependency and `@types/markdown-it` a dependency. The `fwmd-html` CLI renders with `html: false`; `--html` turns raw HTML on (no fixture needs it). The README tells consumers to use `html: false`.

## Owner decisions, 2026-12-15

33. A picture with no GUID is a new picture: valid FWMD, and readers and the canonical form keep its path, caption and attributes. FieldWorks assigns the GUID when the Guide goes back into FieldWorks. Spec R-L3-5; fixtures `l3-picture-guid`, `l3-picture-new`; issue #1.

34. Issue #2, the `\sn` sense tier: an optional gloss tier `\sn` holds one sense GUID per morpheme of `\mb`, or `*` for a morpheme with no sense (a typed gloss). It is a flat token list, takes no language suffix, and misalignment or a bad GUID are errors (R-L2-12). Renderers do not display it (no HTML row, no LaTeX line); importers such as FieldWorks may use it to set `WfiMorphBundle.Sense`. Unknown tiers stay errors. In the editor, a hand edit of a morpheme's `\mb` or `\ge` sets its `\sn` token to `*`, because a kept GUID would claim a sense the text no longer shows; editing `\ps` or `\ft` leaves it alone.

## Owner decisions, 2026-12-22

35. Attribute values may be written in double quotes, because FieldWorks style names hold spaces (`[x]{custom-style="Emphasized Text"}`, issue #52). This replaces the "bare attribute values only" rule of 2026-12-14 (decision 3). "An attribute value is bare or in double quotes. A bare value holds only ASCII letters, digits and `- _ . : # /`. Any other value is written in double quotes on one line. A quoted value has no escapes: it is not empty and does not hold `"`, `\`, a tab or other control character, or a character reference such as `&amp;`. In a table cell `|` is written `\|`. On a gloss fence it does not hold a backtick. Single quotes do not quote a value. A quoted value that breaks these rules leaves the block as literal text and is the error `fwmd.attr.bad-value`. No space before `{`." In the spec: where Pandoc refuses the block it stays as text; where Pandoc reads it, HTML keeps what Pandoc read, and only check mode reports it. A bare value with other characters, such as `width=50%`, still works and is not reported. An empty `custom-style=""` is an error. Spec R-L0-1; fixtures `l1-attr-value-span`, `l1-attr-value-heading`, `l1-attr-value-link`, `l1-attr-value-code-span`, `l1-attr-value-fence`, `l1-attr-value-above`, `l1-attr-value-punctuation`, `l1-attr-values-table`, `l2-gloss-attr-values`, `l1-check-bad-value`, `l1-check-bad-value-nested`, `l1-check-not-a-block`, `l2-check-gloss-bad-value`.

## Owner decisions, 2026-12-23

36. An edited block is written in ProseMirror's own Markdown style; only its meaning is kept, not the author's line breaks and markers. Blocks nobody edits keep their bytes. The editor adds only what is specific to FieldWorks to ProseMirror. ADR 0007, implementation notes.

37. The editor should look and feel like Google Docs, with writing systems. The selection bubble and `Alt+/` fit that best. The toolbar and the `/` menu stay too until writers have used the editor; an option may show more or less. ADR 0008.

## Owner decisions, 2026-12-28

38. Rows for full interlinear texts (#266): `\lc` lexical entry, `\wg` word gloss, `\wc` word category, `\ap` approval, and the hidden ID rows `\wa` analysis, `\am` allomorph and `\ms` MSA. Readers label only the words that are not approved. An edit clears the IDs it makes stale. `parser` covers only approvals that the project stores. Word and morpheme glosses have one language at first. ADR 0004.
