# 0003. Two implementations, one rule set

Status: accepted (draft, 2026-12-14); amended 2026-12-14 (owner decision 25: both implementations check)

## Context

Many parts could be built: a Rust core, mystmd plugins, executable plugins, Pandoc JSON filters, a fork of pandoc-ling, a separate fenced-divs plugin. Every extra implementation must be kept in step with the spec and costs fixtures, review and bugs.

## Decision

FWMD owns exactly two implementations, and one set of rules, codes, severities and test cases (the spec and `fixtures/`). Each implementation renders and checks:

- `filters/fwmd.lua`: one Pandoc Lua filter. It is the renderer and checker for Pandoc and the Motif CLI.
- `packages/markdown-it-fwmd`: one markdown-it plugin (TypeScript) on top of markdown-it-bracketed-spans. It parses `{...}` attributes, `:::{...}` divs and front matter itself. It is the renderer and checker for editors (Vern, VS Code, Paratext 10), through `check()` and `resolveWritingSystem()`.

Both checkers emit the same diagnostic codes and severities, on the same lines, and are tested against the same `expected-errors.json` files. Messages and columns may differ.

Python is used only for the test runner.

Dropped, and why:

| Dropped | Why |
|---|---|
| Rust core | Pandoc already parses the dialect; a second parser is a second spec. |
| mystmd plugins | mystmd has no span or div attributes to extend (ADR 0002). Revisit after the MEP. |
| Executable / JSON filters | A Lua filter runs in native Pandoc and pandoc-wasm without external programs. |
| pandoc-ling as dependency | Crashes when source has more words than gloss; strips source spans; broken HTML cross-references; no alignment check (pandoc-eval). Its layouts inspire ours. |
| `@arothuis/markdown-it-fenced-divs` | Does not read `{.class}` attributes. The plugin parses divs itself; an upstream fix may replace this later. |

## Consequences

- Both implementations pass the same fixtures, for rendering and for checking; any other tool joins by passing them and adding a column to `fixtures/status.yaml`.
- Anything else must argue for its existence in a new ADR.
