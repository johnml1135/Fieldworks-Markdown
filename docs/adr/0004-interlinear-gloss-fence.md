# 0004. Interlinear gloss: a fenced block with tier markers

Status: accepted (draft, 2026-12-14); revised 2026-12-14 with the owner's round-2 decisions; revised 2026-12-28 with the rows for full interlinear texts; revised 2026-12-29 with `\wt` and `\wq` word-level free translations; revised 2026-12-29 with example-level `judgement` attribute

## Context

Interlinear glossed text needs per-tier languages, morpheme-level alignment, numbering and cross-references, and must map to FlexText items (word txt, morph txt, gls, phrase ft). Plain viewers should still show readable lines.

## Decision

Option A: a fenced code block with class `gloss`, an optional `#id`, and Toolbox/Scription-style tier markers, each with a BCP 47 suffix:

````
```{.gloss #ex-palit}
\tx-seh  ndapalita
\mb-seh  nda-  pa-   lit  -a
\ge-en   1SG-  PST-  buy  -FV
\ft-en   'I bought (it).'
```
````

Tiers (owner decision, 2026-12-14) map to FlexText items:

| Marker | FlexText |
|---|---|
| `tx` | word `txt` |
| `mb` | morph `txt` |
| `ge` | `gls` |
| `ps` | morph `pos` (aligned to `mb`, like `ge`) |
| `lt` | `lit` |
| `ft` | phrase `ft` |
| `nt` | `note` |

A tier with no language suffix takes the default for its type: `tx` and `mb` the vernacular, the others the analysis language. It is an error only when the front matter has no such default.

Sub-examples (owner decision, 2026-12-14): a `::: {.example #id}` div groups gloss fences; the group has the number and its members are lettered `a`, `b`, ... Details are in spec R-L2-10.

Alignment follows Leipzig rule 2: morpheme and gloss counts match, counted by hyphens and spaces. Numbering is by the renderer; references are plain links `[(1)](#ex-palit)` that it renumbers. The block stays readable in any viewer and is one unit for an AI author to write.

## Rows for full interlinear texts

Owner decision, 2026-12-28 (#266). PanGloss writes whole FieldWorks texts as gloss blocks, so a block can also hold these rows. All are optional, and a block without them means what it did before.

| Marker | Holds | One value per | Language suffix | Shown |
|---|---|---|---|---|
| `lc` | lexical entry (headword, FlexText `cf`) | morpheme | vernacular | yes |
| `wg` | word gloss | word | analysis | yes |
| `wc` | word category | word | analysis | yes |
| `ap` | approval | word | none | only where not `approved` |
| `wa` | GUID of the analysis | word | none | no |
| `am` | GUID of the allomorph | morpheme | none | no |
| `ms` | GUID of the grammatical info (MSA) | morpheme | none | no |
| `wt` | word-level free translation | word | analysis | yes |
| `wq` | opaque word-translation metadata (requires `wt`) | word | none | no |

- `lc`, `am` and `ms` are flat lists counted like `sn`; `lc` is not split on hyphens, because a headword has its own.
- `?` means a value is expected and none is known. `*` means that none applies, or no ID/metadata. Punctuation is a word of its own, with `*` in the other rows.
- `ap` is `approved`, `unapproved`, `parser` or `none`, and `*` for punctuation. `parser` means that the project stores the parser's approval and no person's. With no `ap` row the block says nothing about approval, so a writer that knows it always writes the row.
- `wg`, `wc`, `wt`, `ge` and `ps` appear once each, in one language. Repeating them by language can be added later.
- `wt` holds one whitespace-separated token per `tx` word (`|`-joined readings, `.`-joined spaces per R-L2-13, `?`, or `*`). `wq` is an optional hidden word-level metadata row (requires `wt`, takes no language suffix, opaque non-whitespace tokens with `*` for none). Its internal micro-syntax is intentionally not validated so PanGloss can evolve codes without breaking conformance. Non-`*` `wq` tokens are exposed as `data-wt-meta` on `<tr class="wt">` cells in HTML.
- Writers put `tx mb lc ge ps wg wc wt ap ft lt nt wa am ms sn wq`, with ID and metadata rows last.
- An ID or metadata token is a claim about the text beside it, and a stale one is worse than none. When a word or morpheme changes, the editor sets the IDs that no longer hold to `*` and the approval to `unapproved`; editing a word's `tx`, `mb`, `ge`, or `wt` clears that word's `wq` to `*`. A reader that has the project checks an ID against the form before it uses it.

The IDs make a long text about three times as large as its text rows alone. They stay because a file must lead from a morpheme to its rules and Guide sections without a second file.

## Acceptability judgement (`judgement`)

Owner decision, 2026-12-29 (#294). A gloss fence may carry an optional `judgement="..."` attribute (standard symbols `*`, `?`, `??`, `#`; any non-empty non-whitespace string is accepted) to keep grammaticality / acceptability marks separate from `\tx` text. Details are in spec R-L2-16.

- `judgement` does **not** claim *who* judged the form: it may mean "refused by a formal grammar" or "unacceptable to a speaker".
- Existing files with a literal `*` inside `\tx` and no `judgement` attribute stay valid. If both a valid `judgement` attribute and a leading `*`, `?` or `#` in the first `\tx` word appear, checkers warn `fwmd.gloss.duplicate-judgement` (the gloss still renders).
- An empty or whitespace-containing `judgement` value is rejected as `fwmd.gloss.bad-judgement`.
- In HTML, `data-judgement` sits on `<div class="gloss">` and `<span class="gloss-judgement">` renders in a leading grid column so morpheme columns stay aligned. In LaTeX (`gb4e`), `\ex[<escaped>]{<body>}` is emitted (wrapping `\label{...}` and body in braces, with `#` escaped as `\#`). In `runs`, examples whose `judgement` contains `*` skip vernacular tiers (`tx`, `mb`, `lc`) while still emitting analysis-language tiers for spell checking.
- Inline spans with judgements are deferred to a later slice.

## Rejected

- Option B: a `:::{.gloss}` div with one paragraph or hard-break line per tier and `lang` spans. Inline attributes on every word cost the author tokens and make alignment checks depend on span structure. Table cells cannot carry per-tier attributes in the portable subset.
- pandoc-ling syntax (line blocks `| a`, `[@id]` references): line blocks are not in `commonmark_x`; no tier languages; no validation; crash on mismatched counts; refs broken in HTML.
- ling-md `igl` fence: positional tiers with no language tags.
- `lx` for the lexical entry: FieldWorks' own Toolbox text import reads it as the baseline text.
- One compact row with all IDs of a word: the same size, one very long line, and a second home for what `sn` holds.
- Only the analysis ID, with allomorph and MSA in a separate link list: about 40% smaller, but the file no longer stands alone.

## Consequences

- Tier languages are checkable. A missing suffix takes the type's default and is an error only without one; an invalid tag is `fwmd.lang.invalid-tag` and renders with no `lang`.
- An invalid gloss takes no example number.
- Code blocks are not parsed for inline markup; glosses cannot contain spans. Per-word `lang` is not possible inside a tier.
