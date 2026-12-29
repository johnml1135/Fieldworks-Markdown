# FWMD Conformance Suite

`conformance/` holds two ways to verify an FWMD implementation against `fixtures/`:

1. **`conformance/bundle.json`** — A single, deterministic, versioned JSON artifact built directly from `fixtures/` and `spec/fwmd.md`, for consumers in any language (Rust, .NET, JS/TS) without installing Python or Pandoc.
2. **Pytest + Pandoc (`test_*.py`)** — Cross-implementation checks comparing `filters/fwmd.lua` (under pinned Pandoc 3.14) and `markdown-it-fwmd` directly against `fixtures/`.

## Bundle schema (`schemaVersion: 1`)

Top-level object:

- `schemaVersion`: `1`
- `specVersion`: version string extracted from the `# FWMD specification (...)` heading in `spec/fwmd.md`
- `fixtureCount`: number of entries in `fixtures`
- `fixtures`: array sorted by `id` (code-unit order), one entry per fixture directory in `fixtures/`:
  - `id`: fixture directory name (for example `l2-gloss-basic`)
  - `level`: `"l0"`, `"l1"`, `"l2"`, or `"l3"`
  - `markdown`: raw UTF-8 contents of `input.md` (BOM, CRLF, and NFD sequences preserved)
  - `expectedHtml` (optional): raw contents of `expected.html`
  - `expectedDiagnostics` (optional): parsed `expected-errors.json` (`severity`, `code`, `line`, optional `column`/`endColumn`)
  - `expectedRuns` (optional): parsed `expected-runs.json`
  - `status` (optional): map of implementation name to `"pass"`, `"xfail"`, or `"untested"` from `fixtures/status.yaml`

Compare diagnostics by `severity`, `code`, `line`, and `column`/`endColumn` when present in `expectedDiagnostics` (message text is not compared).

## Regenerating and verifying

```sh
node scripts/build-conformance-bundle.mjs          # write conformance/bundle.json
node scripts/build-conformance-bundle.mjs --check  # exit 1 if missing or out of date
```

The script has no external dependencies. `packages/markdown-it-fwmd/test/conformance-bundle.test.js` runs `--check` and validates `conformance/bundle.json` directly against `markdown-it-fwmd`'s `check()` as part of `npm test`.
