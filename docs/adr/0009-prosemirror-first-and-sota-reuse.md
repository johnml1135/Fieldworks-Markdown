# 0009. ProseMirror-first and SOTA-reuse discipline

Status: accepted (owner, 2026-12-24); amended 2026-12-28 (what earns custom code a place; the sync code is no longer protected)

## Context

Between 2026-12-23 and 2026-12-24, removing hand-spun editor infrastructure (`current-source.ts`, `highlight.ts`, `highlighted-textarea.ts`, `containers.ts`, `patch.ts`, and the fallback HTML parser) cut over 2,000 lines and moved block writing onto `prosemirror-markdown` (ADR 0007). Within a day, hand-spinning began creeping back in: a proposed source splicer (`splice.ts`) added a third inline lexer and coupled saving to `BlockAligner`; `BlockAligner` (687 lines) took another 157-line patch while `markdown-it-fwmd`'s `trackPositions` sat unexported; `serialize.ts` still ran a 6-way retry loop; `hover-sanitize.ts` still hand-rolled a regex Markdown parser beside bundled `markdown-it`; `html-sanitize.ts` and `floating-overlay.ts` hand-rolled security sanitization and overlay geometry; and `paste-html.ts` accumulated vendor-specific Office DOM scraping.

Owner direction (2026-12-24): rely on ProseMirror as much as possible, copy SOTA designs and libraries instead of hand-spinning, and put that orientation into the ADRs and `AGENTS.md`.

## Decision

Every change in this repository follows **reuse first, hand-spin last**:

1. **ProseMirror primitives first.** Before writing a custom plugin, DOM scraper, serializer, or `appendTransaction` repair pass, use ProseMirror's own packages and schema primitives:
   - Store block-owned state (such as `{...}` extension attributes that belong to a block) in ProseMirror node and mark attributes rather than detached sibling nodes that need follow-up repair plugins.
   - Use `parseDOM`/`toDOM`, `prosemirror-commands`, `prosemirror-schema-list`, `prosemirror-tables`, `prosemirror-markdown`, `prosemirror-inputrules`, `prosemirror-keymap`, `prosemirror-gapcursor`, `prosemirror-dropcursor`, `prosemirror-history`, and `leafText` before adding custom glue.
2. **One source of truth inside the repo; reuse existing dependencies.**
   - `markdown-it-fwmd` is the single JavaScript Markdown/FWMD parser: source positions (`trackPositions`), footnote syntax, and fence-info matching come from it — never from a second lexer or regex parser.
   - `write.ts` (over `prosemirror-markdown`) is the single Markdown writer; `actions.ts` is the single action and keymap table; `text-change.ts` is the single minimal-diff helper; one shared changed-range helper serves invariant plugins.
   - Never hand-roll a parser for a format whose library is already a dependency (for example, `markdown-it` is already bundled in `@fwmd/editor` and handles hover Markdown).
3. **Prefer small, maintained SOTA libraries for solved web/UI/security problems.**
   - Use proven, MIT/Apache-licensed, small-footprint libraries behind thin internal adapters for solved domains: `DOMPurify` for HTML sanitization, `@floating-ui/dom` (or native browser popover) for overlay placement, and standard ProseMirror packages for editing mechanics.
   - Full-stack editor shells (TipTap, Milkdown, CKEditor) remain out of scope because they own Markdown parsing/escaping incompatibly with Pandoc `commonmark_x` (evaluated 2026-12-23); revisit only via a new ADR.
4. **Hard justification bar before hand-spinning.** Any PR introducing a custom lexer, source patcher/rewriter, paste normalizer, overlay geometry engine, HTML sanitizer, or multi-attempt serializer fallback must state in its PR description:
   - which ProseMirror primitive, existing repo module, or maintained SOTA library was checked;
   - the concrete failing fixture or spec rule it cannot satisfy;
   - why a thin hook, override, or adapter does not suffice;
   - the bundle-size and ongoing maintenance cost (and a fixture cap on vendor-specific paste workarounds).
5. **Never bypass settled ADR tradeoffs silently.** Re-introducing behavior an ADR explicitly gave up (such as intra-block style preservation after ADR 0007 dropped it) requires amending that ADR first — never slipping a custom pre-pass in front of the ProseMirror-backed module.
6. **Deletion test and second-copy gate.** When a second caller copies logic (step-map range propagation, blank-node checks, entity decoding, fence/footnote parsing), unify or delete the duplicate rather than copying it again. When a feature triggers repeated `appendTransaction` repair plugins, check whether the real fix belongs in the ProseMirror schema seam.
7. **Protected FieldWorks Markdown depth.** This rule bans reinvented editor plumbing, not FWMD's domain depth: the interlinear example model/grid/copy format (ADR 0004), writing-system resolution and decorations (ADR 0005), `{...}` attribute semantics, the two-implementation rule (ADR 0003), and keeping Google Docs menu entry points pending writer feedback (ADR 0008).
8. **What earns custom code a place.** (Owner, 2026-12-28.) Custom code stays only if it does one of these:
   - it supports FWMD itself: writing systems, interlinear examples, `{...}` attributes, or writing the file back unchanged;
   - it connects the editor to VS Code or another host;
   - it fixes a problem that a writer has met and that no library solves.
   Anything else is removed or replaced. A library that does the job slightly less well than our code still wins, unless text would be lost or damaged, or writing systems or interlinear examples would break.

   `live-session-sync.ts` was protected by name in item 7 until 2026-12-28. It now has to meet this item like any other module: connecting the file to the editor is ours to do, but combining two sets of edits is something ProseMirror already does.

## Consequences

- `AGENTS.md` puts this reuse-first orientation at the top of every contributor and agent workflow.
- PR #204 (`splice.ts`) is closed rather than merged; `#192` and `#178` stay open until addressed cleanly within ADR 0007 and after `BlockAligner` is replaced by `trackPositions`.
- Existing hand-spun modules (`BlockAligner`, `serialize.ts` 6-way retry loop, `hover-sanitize.ts`, `html-sanitize.ts`, `floating-overlay.ts`, detached `attr_line` repair plugins, duplicate `editor/notes.ts` and `custom-block-match.ts`) are retired or narrowed in favor of ProseMirror primitives, `markdown-it-fwmd`, and SOTA libraries.
- Every PR review checks whether new code passes the hard bar above before landing.
