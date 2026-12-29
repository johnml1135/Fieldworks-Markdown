# 0007. Standalone phased VS Code extension and boundary

Status: accepted (2026-12-17); Phase 1 & Phase 2 implemented (`v0.1.0`–`v0.10.0`); amended 2026-12-29: VS Code extension moved into `johnml1135.vern` (`v0.8.0`+) and `packages/vscode` removed from this repository

## Context

Vern ADR 0004 split Vern's Grammar Guide stack and CodeMirror 6 live editor into this repository (`vern-guide-editor`, parked at `9bc0a31`) so three extensions could coexist: Vern (PanGloss showcase), FieldWorks Markdown (`johnml1135/Fieldworks-Markdown`), and Motif (requiring both). Keeping `.fwdata` reading and the Grammar Guide tree here would duplicate `.fwdata` access across all three extensions. At the same time, building a full custom WYSIWYG editor does not need to block multi-language rendering in VS Code.

## Decision

Build `johnml1135.fwmd` at `packages/vscode` (referencing `packages/markdown-it-fwmd` via npm workspaces) on a clean branch off `main`, with zero required `extensionDependencies` and no `.fwdata` reader, PanGloss engine, or Grammar Guide tree. Standardize on **FieldWorks Markdown** (`FWMD` / `fwmd.*`) and `markdown-it-fwmd` as the single JavaScript source of truth. Ship in two phases:

- **Phase 1 (native VS Code preview and checks):** Keep `.fw.md` as `languageId: "markdown"` so VS Code's built-in Markdown preview and Vern's spell check, hover, search, and Words continue working natively. Register `markdown.markdownItPlugins` wrapping `markdown-it-fwmd` (gated strictly to documents declaring `fwmd: 1` front matter so ordinary `.md` files are untouched), `markdown.previewStyles` (dual fonts, `unicode-bidi: isolate`, RTL, and aligned `{.gloss}` tables), off-thread `check()` diagnostics for `fwmd.*`, a TextMate grammar injection into `text.html.markdown`, and a minimal `FwmdApi` v1 for cached writing-system overrides. Editing stays in VS Code's plain-text editor; dual fonts render in the preview pane.
- **Phase 2 (embeddable WYSIWYG editor):** Add a host-agnostic, embeddable WYSIWYG editor package (`@fwmd/editor`), targeting raw **ProseMirror** fed by `markdown-it-fwmd` and gated on a short spike covering 1 MB file performance, per-block verbatim serialization, and per-block offset mapping for Vern diagnostics and hover. Wire it into the same `johnml1135.fwmd` extension as a `CustomTextEditorProvider` (using ProseMirror's `editable: false` for read-only viewing rather than a separate preview panel), and keep it framework-agnostic so Motif, Vern, Paratext 10, and websites can embed it.

## Considered Options

- **Re-homing Vern's full Grammar Guide extension (including `packages/fieldworks`):** Rejected to avoid three extensions independently reading and caching `.fwdata`.
- **`paranext/scripture-editors` (Lexical):** Rejected. It uses stock Lexical (no fork), is tightly coupled to USJ/USFM with minimal font and BiDi handling, and carries heavy caret-guard machinery for editing raw markers inside a rich-text tree.
- **Building Phase 2 on CodeMirror 6 (`packages/fwmd-live`) instead of ProseMirror:** Deferred. ProseMirror is the Phase 2 target for true WYSIWYG (no `[word]{.v}` brackets on the caret line and cleaner mixed LTR/RTL editing), while `vern-guide-editor` remains untouched as an archive.
- **Keeping a separate React preview panel (`GuideView`):** Rejected. In Phase 1, VS Code's built-in Markdown preview handles rendering; in Phase 2, ProseMirror's `editable: false` and `markdown-it-fwmd` cover interactive read-only and static HTML rendering without duplication.

## Consequences

- Narrows Vern ADR 0004's "Guide preview, live editor and format" phrasing: Motif owns `.fwdata`, the Grammar Guide tree, working copies, and `motif-*` semantics; Vern owns PanGloss; this repository owns the FWMD format, `markdown-it-fwmd`, and viewing/editing FWMD documents.
- `vern-guide-editor` stays parked and untouched as a reference archive for cherry-picking reusable plumbing (off-thread `check()` worker, `fwmd: 1` marker, grammar, gloss/RTL CSS, conformance fixtures, and `CustomTextEditorProvider` reveal patterns).
- Phase 1 shipped dual-font preview and off-thread diagnostics, and Phase 2 shipped `@fwmd/editor` and the VS Code Rich Text Editor integration.
- Companion extensions optionally plug into `FwmdApi` (writing-system overrides in Phase 1; diagnostics/hover/quick fixes, pickers, and live editor state in Phase 2; custom block renderers were also offered, amended 2026-12-28: removed, since no companion used them).

## Implementation Notes (Phase 1 & Phase 2, `v0.1.0`–`v0.1.3`)

Concrete refinements delivered alongside Phase 2:

- **Default vs. optional custom editors:** `fwmd.liveEditor` (**FieldWorks Markdown Editor**) defaults to `*.fw.md`, while `fwmd.liveEditorMarkdown` (**FieldWorks Markdown Rich Text Editor**) registers as an optional editor for `*.md` so plain Markdown continues opening as text by default. Users switch via `Edit file with Rich Text Editor` (`fwmd.openLive`) and `FieldWorks Markdown: Edit Markdown` (`fwmd.openText`; previously `FieldWorks Markdown: Open as Plain Text`).
- **One writer, ProseMirror's (2026-12-23):** `@fwmd/editor` copies the bytes of blocks that were not edited and writes edited ones with `prosemirror-markdown`'s `MarkdownSerializer` plus only what FieldWorks Markdown adds (attributes, divs, glosses, footnotes). The author's style inside an edited block is not kept; its meaning is, checked by reading the changed blocks back once. The earlier writer, which patched the old text to keep its style, was removed.
- **One view, and the host's text editor for source:** `@fwmd/editor` has no source view of its own. `Source` calls `onRequestNativeSource`, which in VS Code opens its text editor. The `Current` mode and the built-in full-document source box of 0.1 to 0.4 were removed (2026-12-23).
- **Spellcheck filtering & font scaling:** Added `fwmd.ignoreSpellcheckSourcesInVernacular` (default `["cSpell"]`) to suppress English spellcheck squiggles on vernacular, gloss, front-matter, and non-analysis-script spans in the Rich Text Editor, plus `fwmd.fontSizeScales` per BCP 47 tag.
- **Sanitized HTML hover:** `@fwmd/editor` exposes `renderSanitizedHtml` and `HOVER_HTML_POLICY` so Vern HTML morphological parse tables render safely without bypassing DOM sanitization. (Amended 2026-12-28: custom block renderers and their HTML policy are removed, since no companion used them (#247). A fenced block in any language is a code block with its badge.)
- **Moved into Vern (2026-12-29):** The VS Code extension (`johnml1135.fwmd`) has been folded in-process into `johnml1135.vern` (`v0.8.0`+) over `markdown-it-fwmd` and `@fwmd/editor`. `packages/vscode` and Marketplace/Open VSX publishing were removed from this repository, which now ships the spec, Lua filter, conformance suite, `markdown-it-fwmd`, and `@fwmd/editor` (npm-only releases).
