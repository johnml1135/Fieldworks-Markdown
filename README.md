# FieldWorks Markdown (FWMD)

Name files `*.fw.md` (any filename works; `fwmd: 1` in the YAML front matter is the real marker).

FWMD is a small dialect of Pandoc Markdown for linguistic analysis: text in any mix of languages, each span or block tagged with a BCP 47 `lang` that resolves to a writing system (font, direction, keyboard), plus interlinear glossed examples that are numbered and cross-referenced. A file is ordinary Markdown first, so it renders, edits, and pastes in Motif, VS Code (Vern), Paratext 10 Studio, GitHub, and journal pipelines.

Two checkers enforce the same rule set, codes, severities, and source coordinates: `filters/fwmd.lua` for Pandoc and the Motif CLI, and `markdown-it-fwmd` for JavaScript/TypeScript editors. FieldWorks' data model gives the meaning, Motif refines it, and Pandoc defines the syntax.

````markdown
---
fwmd: 1
vernacular: seh
analysis: en
---

The Sena verb [ndapalita]{.v} means "I bought (it)".

```{.gloss #ex-palit}
\tx-seh  ndapalita
\mb-seh  nda-  pa-   lit  -a
\ge-en   1SG-  PST-  buy  -FV
\ft-en   'I bought (it).'
```

See example [(1)](#ex-palit).
````

![Rich Text Editor showing dual fonts, quiet accent-bar fenced divs, and a FLEx-style interlinear gloss](docs/images/editor-rich-light.png)

*Rich Text Editor (`@fwmd/editor` inside VS Code Light Modern): dual fonts across Tamil, Sena, and RTL Arabic, quiet accent-bar fenced divs, and a wrapping FLEx-style interlinear gloss.*

![Dark mode Rich Text Editor with Vern morphological parse hover](docs/images/editor-dark-hover.png)

*VS Code Dark Modern with a Vern morphological parse hover table over a Tamil word.*

## Writing in VS Code

The [extension](packages/vscode/README.md) edits `*.fw.md` files much as Google Docs does:

- A slim toolbar (`fwmd.controls`, default `"fewer"`) keeps the page quiet with a shared writing-system dropdown, **Insert**, **Document settings**, and **Edit Markdown**. Set `"more"` for the full `Aa` row, `V`/`A`/`Plain` buttons, and `/` slash menu.
- Keys follow Google Docs. Vernacular is `Ctrl+Alt+V`; `Ctrl+Shift+V` pastes without formatting (Windows and Linux).
- A plain click on a link opens a preview bubble (**Open**, **Edit**, **Remove**); `Alt+Enter` or `Ctrl+click` (⌘+click on macOS) opens it, and the link box edits both text and address. `Ctrl+F` finds.
- In `"fewer"` mode, footnotes number sequentially with compact previews and `{...}` attribute blocks collapse into quiet chips until selected (click-to-jump and raw-text tooltips work in both modes).
- Link and image addresses are kept as written when editing or saving. Large files above `fwmd.maxRichEditorFileSizeKB` (default `2048`) prompt to open as plain text first.
- Paste from Word or Google Docs keeps headings, lists and tables. A copied gloss arrives elsewhere as a table with words over their glosses, and footnotes copied between editor windows stay footnotes.
- The clipboard has limits: see [Links, find, copy and paste](packages/vscode/README.md#links-find-copy-and-paste).

## Packages

| Package | Version | Role |
|---|---|---|
| [`markdown-it-fwmd`](packages/markdown-it-fwmd/README.md) | `0.10.0` | markdown-it plugin, `check()`, `trackPositions()`, writing-system resolution (`hostWs`, `canonicalizeBcp47`), `./runs` (`canSkipFindCuts`, `updateCuts`), standalone `./gloss` parser (including full-interlinear rows), `./gloss.css`, and `fwmd-html` CLI |
| [`@fwmd/editor`](packages/editor/README.md) | `0.10.0` | Host-agnostic ProseMirror WYSIWYG editor (slim `fewer`/`more` controls, writing-system dropdown, link bubble & picker, owner-scoped decorations, missing-font notice, FLEx gloss grid with full-interlinear rows, `Alt+/` menu search) |
| [`johnml1135.fwmd`](packages/vscode/README.md) | `0.10.0` | VS Code extension: `*.fw.md` Rich Text Editor, Markdown preview, off-thread `fwmd.*` diagnostics, TextMate grammar, and `FwmdApi` v2 |

## Conformance levels

| Level | Adds |
|---|---|
| L0 | Plain CommonMark-readable text, portable subset |
| L1 | `lang`/`dir` spans and divs, `.v`/`.a`, writing-system resolution |
| L2 | `gloss` fences, alignment check, example numbering and references |
| L3 | FieldWorks references (`/objects/<guid>`, `/lexicon/..`, `/texts/..`) |

## Repo map

| Path | What |
|---|---|
| `spec/fwmd.md` | Normative specification by conformance level, linked to fixtures |
| `GLOSSARY.md` | Domain vocabulary for FWMD documents, writing systems, and editor concepts |
| `docs/adr/` | Architecture Decision Records (`0001`–`0010`: core, Pandoc/MyST, minimal code, gloss fence, resolution, diagnostic columns, phased VS Code extension, a document editor for writers, ProseMirror-first reuse, an outside edit wins) |
| `docs/building.md` | Building and testing: which command to run, what it costs, how the incremental build works |
| `docs/fwmd-decisions.md` | Owner design decisions behind the spec |
| `fixtures/` | Conformance cases (`input.md`, `expected.html`, optional `expected-errors.json`; `status.yaml`) |
| `filters/fwmd.lua` | Pandoc Lua filter: render and check (Pandoc, Motif CLI) |
| `packages/markdown-it-fwmd/` | TypeScript parser, renderer, `check()`, `resolveWritingSystem()`, `./gloss` parser, and `fwmd-html` CLI |
| `packages/editor/` | Embeddable ProseMirror editor (`@fwmd/editor`, `@fwmd/editor/core`, `@fwmd/editor/style.css`) |
| `packages/vscode/` | VS Code extension (`johnml1135.fwmd`) |
| `conformance/` | pytest runner over every fixture and implementation |
| `tracking/upstream.md` | Upstream issues and proposals |

## Status

Release `v0.10.0` (`markdown-it-fwmd` `0.10.0`, `@fwmd/editor` `0.10.0`, `johnml1135.fwmd` `0.10.0`; published to the Visual Studio Marketplace and npm when the v0.10.0 release is published; v0.1.4 and earlier were GitHub releases only), with Phase 1 (VS Code preview and diagnostics) and Phase 2 (embeddable WYSIWYG editor) shipped.

- **Implemented:** L0–L2, L3 links (render and GUID check), and sub-examples (`.example` groups) in both `fwmd.lua` and `markdown-it-fwmd`; writing-system resolution steps 1 (front matter), 3 (likely script from SIL `langtags`), and 4 (built-in script defaults for direction and font).
- **Not built in:** Step 2 of ADR 0005 (project LDML lookup) and FieldWorks back-mapping; supply project LDML overrides from a companion extension (such as Vern or Motif via `FwmdApi`) or host config. LaTeX output (`gb4e`, `fontspec`) is generated by `fwmd.lua` but not compiled in tests. `mystmd` cannot pass L1+ today (ADR 0002).

Releases: see [`RELEASING.md`](RELEASING.md); `publish.yaml` publishes the extension to the Marketplace and the packages to npm.

Licence: MIT, see [`LICENSE`](LICENSE).

## Run the tests

Needs Node 24+ (or 22+ for `markdown-it-fwmd` standalone), plus Pandoc 3.14 and Python 3 for the cross-implementation conformance suite. CI (`.github/workflows/ci.yml`) runs all of this on every pull request.

```sh
npm install
npm test              # builds what changed, then the unit + real-DOM suite across all 3 packages
npm run typecheck
FWMD_BENCH=1 npm test # includes the full 1 MB editor performance benchmark
npm run test:smoke    # Chromium CDP geometry check + VS Code Electron E2E smoke suite
```

[`docs/building.md`](docs/building.md) has the cheaper commands for everyday work (one file, one package, only what a change affects) and how the incremental build decides. Individual smoke targets are available as `npm run test:browser` and `npm run test:electron`.

To run the Pandoc/Python conformance matrix:

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements-test.txt
PANDOC=/path/to/pandoc .venv/bin/pytest conformance   # PANDOC defaults to `pandoc`
```

`MYSTMD=<command that prints HTML for a file>` adds the mystmd column. After changing the filter intentionally, run `.venv/bin/python conformance/bless.py` and review the diff.

## Use it from an editor

```ts
import { check, parseFrontMatter, resolveWritingSystem } from 'markdown-it-fwmd';

// Diagnostics: { code, severity, message, line, endLine?, column?, endColumn? }.
// Lines are 1-based and count front matter; column/endColumn are 1-based UTF-16 units.
const diagnostics = check(documentText);           // check(text, { ignore: ['fwmd.ws.undeclared'] }) drops codes
for (const d of diagnostics) showMarker(d.line, d.severity, d.code, d.message);

// At the cursor: the writing system of the enclosing span, div, or gloss tier.
const { frontMatter } = parseFrontMatter(documentText);
const ws = resolveWritingSystem('seh', frontMatter);
// { tag, name?, font?, direction?, keyboard? }
```

Notes for editor authors:

- Call `check()` on each change; it parses a chapter-sized document in milliseconds.
- Token-level diagnostics (`fwmd.lang.*`, `fwmd.ws.undeclared`, `fwmd.gloss.*`, `fwmd.ref.unknown`, `fwmd.link.bad-guid`) include `column` and `endColumn` (1-based UTF-16 units on `line`, `endColumn` just past the token), so a VS Code range is `(line - 1, column - 1)` to `(line - 1, endColumn - 1)`. Front-matter and version diagnostics are line-only, and `column` may be omitted if a token cannot be located; fall back to the whole line. `endLine` appears rarely (such as an empty `.example` group).
- `line` is the line of the offending token; for a multi-line span, it is the line of its attribute block.
- `resolveWritingSystem` takes a BCP 47 tag, not a class. Map `.v` to the front matter's `vernacular` and `.a` to `analysis` before calling.
- An element's own `dir=` overrides every resolution step; apply it after `resolveWritingSystem`.
- Resolution follows ADR 0005 in order: front matter (step 1), SIL `langtags` likely script (step 3), and built-in script defaults for direction and font (step 4). Step 2 (project LDML) is supplied by the host or companion extension. `keyboard` comes only from front matter (`keyman:<id>` or `system:<layout>`; `keyboardRef` is the parsed form).
- Malformed attribute blocks such as `[d]{lang=q q}` are plain text in Pandoc and `markdown-it-fwmd`, so they produce no diagnostic and no writing system.
- `npx fwmd-html --check file.md` (or `node packages/markdown-it-fwmd/dist/cjs/cli.js --check file.md`) prints diagnostics as JSON lines on stderr like `fwmd.lua` and exits `1` on errors.

Render with Pandoc: `pandoc -f commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists-task_lists-implicit_header_references -L filters/fwmd.lua -t html file.md`. See `spec/fwmd.md` ("Check mode") for filter checking flags.
