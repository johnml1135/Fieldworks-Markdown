# Changelog: markdown-it-fwmd

All notable changes to this package. 0.2.0 is on npm; later entries ship with the repository releases.

## 0.3.0 - 2026-12-21

- Adds the optional `\sn` sense tier to gloss fences (spec R-L2-12): one sense GUID per morpheme of `\mb`, or `*`. A wrong count is `fwmd.gloss.misaligned`, `\sn` without `\mb` is `fwmd.gloss.missing-tier`, a token that is neither GUID nor `*` is the new `fwmd.gloss.bad-guid`. Renderers do not display it (#30).
- A picture with no GUID is a new picture and is valid FWMD (spec R-L3-5); a picture with a malformed GUID reports `fwmd.*` bad-guid (#28).
- Font names can only set `font-family`: quotes, backslashes, semicolons, angle brackets, braces, ampersands and control characters are stripped. The README gains an "Untrusted text" section (#25).

## 0.2.0 (2026-12-14)

- Built as ESM and CommonJS with an exports map, a markdown-it-free `./ws` entry, and the `fwmd-html` CLI.
- `check()` and `resolveWritingSystem()`, with a `--check` CLI printing the same JSON lines as `filters/fwmd.lua`; token-level diagnostics carry `column` and `endColumn`.
- Resolves a language's likely script from SIL langtags to pick a font; checks the keyboard format `keyman:<id>` or `system:<layout>` (`fwmd.ws.bad-keyboard`).
- Gloss fences: `ps` tier is morpheme-level, aligned to `mb`; extension attributes render as `data-*` and raise no diagnostic.
- The standalone `./gloss` entry, which parses gloss blocks without markdown-it, arrived in the repository release v0.1.4 (#23).
