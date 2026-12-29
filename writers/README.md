# Shared Writer Fixtures (`writers/`)

This directory holds one small, invented FieldWorks/LCM `7000072` language project (`project.fwdata`) and its expected canonical FWMD output (`*.fw.md`). It is the shared reference suite for FWMD writers—PanGloss (Rust), Motif (.NET/LCM), and any future writer—so all of them agree on the exact bytes emitted for interlinear gloss blocks and Grammar Guide links.

All forms, analyses, glosses, and GUIDs are invented (deterministic lowercase UUIDv5 values) using private-use BCP 47 tags (`qaa-x-tst`, `qaa-Arab-x-tst`, `qaa-Cyrl-x-tst`) plus English (`en`) and French (`fr`). No real project data is included.

## Canonical form

Every `*.fw.md` file in this directory conforms to:

- **Line endings:** LF only (`writers/** text eol=lf` in `.gitattributes`).
- **Unicode normalization:** NFC.
- **Gloss row order (ADR 0004 / `spec/fwmd.md` R-L2-14):**
  `\tx`, `\mb`, `\lc`, `\ge`, `\ps`, `\wg`, `\wc`, `\ap`, free tiers (`\ft`, `\lt`, `\nt`), then ID rows (`\wa`, `\am`, `\ms`, `\sn`) last.
- **Alignment and padding:** Visible tiers are padded to match `serializeGlossTiers` in `@fwmd/editor` (widths counted in UTF-16 code units; `\wg`, `\wc`, and `\ap` contribute to word width). Prefixes are padded to the widest prefix plus two spaces.
- **ID rows:** `\wa`, `\am`, `\ms`, and `\sn` are unpadded and single-spaced, with `*` for absent IDs or punctuation.
- **Segment identity:** Each gloss fence carries `guid=<Segment guid>`.
- **Empty / missing tokens:** `?` means a value is expected and unknown; `*` means not applicable (e.g. punctuation) or no ID.

## Case inventory

| File | Project `Text` | What it covers |
|---|---|---|
| `01-approved-basic.fw.md` | `01 Approved Basic` | Approved words, trailing punctuation, `\tx \mb \lc \ge \ps \wg \wc \ap \ft \wa \am \ms \sn`, fence `guid=` |
| `02-approvals-and-unanalysed.fw.md` | `02 Approvals and Unanalysed` | `approved` (default user agent `9303883a-...`), `unapproved` (no evaluation), `parser` (M3Parser agent `1257a971-...` only), `none` (unanalysed word), and a segment with no analysed words |
| `03-punctuation-and-phrases.fw.md` | `03 Punctuation and Phrases` | Edge and internal punctuation (`"`, `,`, `-`, `—`, `.`), multi-word phrase (`kwa.sabi`), capitalized baseline word (`Talo`), and the same wordform (`wata`) with two different analyses |
| `04-missing-fields.fw.md` | `04 Missing Fields` | Missing `\wg` and `\wc` (`?`), morph bundle with missing allomorph/MSA/sense (`*`/`?`), morph bundle with missing sense only, and a segment with no translation |
| `05-morphology-and-variants.fw.md` | `05 Morphology and Variants` | Null affix (`-∅`), homograph numbers (`kala1`, `kala2`), dialectal variant entry (`nena.dial.var.of`), irregularly inflected past variant (`gali.pst.var.of`, `go.PST`, `InflType` set), infix (`s -um- ulat`), proclitic and enclitic (`ma= bu =ka`), and derivational circumfix (`ka- som -an`) |
| `06-translations-notes-paragraphs.fw.md` | `06 Translations Notes and Paragraphs` | Two translation languages (`\ft-en`, `\ft-fr`), literal translation (`\lt-en`), notes (`\nt-en`), and two `StTxtPara` paragraphs across three segments |
| `07-scripts-rtl.fw.md` | `07 RTL Arabic Script`, `07 Cyrillic Script` | Right-to-left Arabic script (`qaa-Arab-x-tst`, `RightToLeft="True"`) and Cyrillic second script (`qaa-Cyrl-x-tst`) |
| `08-guide-links.fw.md` | (Grammar Guide prose) | L3 links to a `WfiAnalysis` (`/objects/<guid>`), a `LexSense` (`/lexicon/talo{.name guid=<guid>}`), a text `Segment` (`/texts/01-approved-basic{.example guid=<guid>}`), and one intentionally missing object (`00000000-0000-4000-8000-00000000dead`) |

## How `project.fwdata` maps to `*.fw.md`

- `project.fwdata` keeps the `7000072` root version and stock lists (`CmAgent` with stock `CmAgentEvaluation` records from `NewLangProj.fwdata`, `CmAnnotationDefn`, `CmPossibilityList`, `MoMorphType`, `LexEntryType`, `LexEntryInflType`, `LangProject`, `LexDb`, `PhPhonData`, `MoMorphData`, `FsFeatureSystem`, `RnResearchNbk`).
- Each `Text` owns an `StText`, which owns one or more `StTxtPara` paragraphs, which own `Segment` records.
- `Segment.Analyses` references `WfiGloss` (when present), `WfiAnalysis` (when no `WfiGloss` exists, as in `04-missing-fields.fw.md`), `WfiWordform` (when unanalysed), or `PunctuationForm` (for punctuation tokens).
- `WfiAnalysis.Evaluations` references stock `CmAgentEvaluation` GUIDs:
  - `8caa11bb-cac4-4836-a081-1666245106b9` (default user approves) → `\ap` `approved`
  - `fe84db44-36f3-4d77-b7bd-4b0f5e6200f1` (M3Parser approves, no human evaluation) → `\ap` `parser`
  - no evaluation → `\ap` `unapproved`
  - no `WfiAnalysis` → `\ap` `none`
  - `PunctuationForm` → `\ap` `*`
- `\wa` holds the `WfiAnalysis` GUID, `\am` holds `WfiMorphBundle.Morph`, `\ms` holds `WfiMorphBundle.Msa`, and `\sn` holds `WfiMorphBundle.Sense`.

## Validation

Run the full test suite (which includes `packages/editor/test/writers.test.mjs`):

```bash
npm test
```

Or run just the `writers/` validator:

```bash
npm test -- packages/editor/test/writers.test.mjs
```

The validator checks:

1. `writers/project.fwdata` is well-formed XML with `version="7000072"`, unique `<rt>` GUIDs, and no dangling `ownerguid` or `objsur` references.
2. Every `writers/*.fw.md` is LF-only and NFC-normalized.
3. Every `writers/*.fw.md` passes `markdown-it-fwmd/check` with zero errors and zero warnings.
4. Every `{.gloss}` block in `writers/*.fw.md` round-trips byte-for-byte through `parseGlossTiers` + `serializeGlossTiers` from `@fwmd/editor`.
5. Every GUID in fence `guid=`, `\wa`, `\am`, `\ms`, `\sn`, and L3 links resolves to an `<rt>` of the expected LCM class in `writers/project.fwdata` (with an explicit allowlist containing only the single intentional missing-object GUID in `08-guide-links.fw.md`).
