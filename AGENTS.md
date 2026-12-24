# Working in FieldWorks Markdown

## First rule: Reuse, don't make new (ADR 0009)

This repository exists to build **FieldWorks Markdown** (FWMD) — multilingual writing systems, interlinear examples, `{...}` extension attributes, and Pandoc/FieldWorks conformance — **not** to reinvent a rich-text editor from scratch.

Before writing new code in `@fwmd/editor` or `packages/vscode`, check in order:
1. **ProseMirror first.** Use ProseMirror's own packages (`prosemirror-markdown`, `prosemirror-commands`, `prosemirror-schema-list`, `prosemirror-tables`, `prosemirror-inputrules`, `prosemirror-keymap`, `prosemirror-gapcursor`, `prosemirror-dropcursor`, `prosemirror-history`) and schema primitives (`parseDOM`/`toDOM`, node/mark attributes, `leafText`) rather than custom plugins or `appendTransaction` repair loops.
2. **Existing repo modules and dependencies next.**
   - Parsing, source positions (`trackPositions`), footnotes, and fence-info rules belong in `packages/markdown-it-fwmd` — never build a second Markdown lexer or regex parser in `@fwmd/editor` or `packages/vscode`.
   - Markdown writing goes through `packages/editor/src/write.ts` (`prosemirror-markdown`). Do not add custom source patchers or multi-way retry loops without amending ADR 0007.
   - Actions and shortcuts live in `packages/editor/src/actions.ts`; minimal text diffs live in `packages/editor/src/text-change.ts`.
   - Use already-bundled dependencies (`markdown-it`, `entities`, etc.) instead of hand-rolling regex parsers.
3. **Small, maintained SOTA libraries for solved web problems.** Prefer proven, MIT/Apache libraries behind thin internal adapters (such as `DOMPurify` for HTML sanitization and `@floating-ui/dom` for overlay positioning) over hand-rolled security or geometry code. Run `node packages/vscode/scripts/third-party-notices.mjs` whenever bundled dependencies change.
4. **Hard justification bar for custom plumbing.** If you believe a task genuinely requires a custom lexer, source patcher, paste normalizer, positioning engine, sanitizer, or repair plugin, state in the PR description: (a) what ProseMirror primitive, repo module, or SOTA library you checked, (b) the concrete failing fixture it cannot handle, (c) why a thin hook/adapter is not enough, and (d) the maintenance/size tradeoff.
5. **Apply the deletion test.** If a change copies logic a second time (step-map range mapping, blank-node checks, regex syntax), unify or delete instead of copying again. If a feature needs repeated `appendTransaction` repairs, fix the ProseMirror schema seam instead.

## Architecture & domain references

Read before making structural decisions:
- **Domain vocabulary:** `GLOSSARY.md` (use **FWMD**, **FWMD document**, **writing system**, **span**, **fenced div**, **interlinear example**, **Rich Text Editor**, **companion extension**).
- **Decisions (`docs/adr/`):**
  - `0001` Linguistic analysis first-class in Markdown (L0–L3).
  - `0002` Pandoc `commonmark_x` today, MyST tomorrow.
  - `0003` Two implementations (`filters/fwmd.lua` and `packages/markdown-it-fwmd`), one rule set and fixture suite.
  - `0004` Interlinear gloss fence.
  - `0005` Writing-system resolution order.
  - `0006` Diagnostic columns.
  - `0007` Standalone VS Code extension boundary, `prosemirror-markdown` single writer, no built-in source view.
  - `0008` Google Docs feel for writers; keep all menu entry points until writers try them.
  - `0009` ProseMirror-first and SOTA-reuse discipline.

Do not silently reverse an accepted ADR; propose an ADR amendment explicitly first.

## Practical repo rules

- **Build & test:** `npm run build` and `npm test` (run all three workspaces: `markdown-it-fwmd`, `@fwmd/editor`, `fwmd`). Conformance against pinned Pandoc 3.14 runs in CI (`pytest conformance`; locally set `PANDOC=` if Pandoc 3.14 is installed).
- **Changelogs & READMEs:** Put user-visible changes under `## Unreleased` in the affected package `CHANGELOG.md` files. Do **not** edit `README.md` or `docs/images/*` on `main` outside a release PR (published Marketplace/npm READMEs load images from `main`).
- **Companion compatibility:** If `packages/vscode/src/api.ts` (`FwmdApi`) or public exports of `packages/markdown-it-fwmd` change, note it clearly in the PR and CHANGELOG for downstream consumers (such as Vern and Motif).
- **Security boundary:** Clipboard HTML from other programs is untrusted (`data-fwmd-own` in `packages/editor/src/schema.ts`). Never weaken HTML sanitization, URL filtering, or raw-HTML/front-matter rejection for external clipboard payloads.
