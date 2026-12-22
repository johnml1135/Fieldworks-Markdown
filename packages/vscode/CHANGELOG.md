# Changelog: FieldWorks Markdown (VS Code extension)

All notable changes to the extension `johnml1135.fwmd`. Versions up to 0.1.4 were GitHub releases with a downloadable vsix; 0.2.0 is the first Marketplace release.

## Unreleased

- `revealRange` scrolls a Rich Text Editor that has never had focus, so the visible-ranges event follows (#76).
- A tag whose region changes the script, such as `pa-PK`, `az-IR`, `uz-AF` or `zh-TW`, now gets the font and direction of that script, where SIL langtags and Unicode's likely subtags agree on it; writing the script in the tag (`pa-Arab`) always decides (#60).
- In the Rich Text Editor, Ctrl+Z and Ctrl+Y now run only the editor's undo and redo, not VS Code's as well (#54).
- When an edit can only be written by putting a block in its standard form, a warning says what was removed or changed, once per block. This can happen; one Undo restores the text (#55).
- `FwmdApi` tells other extensions which Rich Text Editor is active and which are visible, with the caret, selection and visible ranges, and can select a range in one (`revealRange`, which resolves once the new selection can be read and works in gloss cells and captions with `preserveFocus`) (#46).
- Quick fixes that are commands appear in the Rich Text Editor and run, after their edit if they have one; edits to other files are applied too (#45).
- Other extensions can add commands to the Rich Text Editor's context menu, and a picker provider's error is shown instead of looking like a cancelled pick (#47).
- In the Rich Text Editor, the box that appears over a marked word no longer covers the quick-fix menu, so clicking a fix works (#81).

## 0.2.0 - 2026-12-21

- Picture captions can be edited in the Rich Text Editor (#35).
- Diagnostics run at least every 10 s while typing: a max-wait debouncer forces a check after the first unchecked edit, and a forced result is published even if the document has moved on a few keystrokes (#27).
- The Rich Text Editor draws pictures with captions and custom-style labels; the webview resolves relative picture paths through a base URI (#31).
- Optional `\sn` sense tier in gloss fences, with the new `fwmd.gloss.bad-guid` diagnostic (#30); a gloss or morpheme picked with a sense GUID fills it (#32).
- A picture with no GUID is a new picture, with a bad-GUID check for malformed ones (#28).
- Font names can only set `font-family` (#25).
- CI builds, typechecks and tests every PR (#26).
- The package is a universal vsix with its own icon, listing metadata and third-party notices.

## 0.1.4 (2026-12-19)

- Unified gloss parser, slash catalog and webview client; fixed five bugs found by branch coverage; 248 fast tests and 14 Chromium and Electron smoke tests; README with screenshots (#23).

## 0.1.3 (2026-12-19)

- Hardening release: inline formatting, link, paste and serialisation fixes; read-only and `setText` fixes in the editor; a shared HTML sanitizer for hovers; concurrent-edit sync fix (#21, #22).

## 0.1.2 (2026-12-19)

- `fwmd.ignoreSpellcheckSourcesInVernacular` (default `["cSpell"]`) hides generic spellcheck diagnostics on vernacular spans, gloss blocks and front matter; hovers show the diagnostic source.
- `*.fw.md` files open in the Rich Text Editor by default; new command "Edit file with Rich Text Editor" for `.md`, `.fw.md` and `.fwmd` files (#20).

## 0.1.1 (2026-12-19)

- Rich hover rendering for Vern and other VS Code hover providers, with `command:` links routed back to VS Code; fixed a crash switching `Current` and `Rich` with the cursor inside a writing-system span (#19).

## 0.1.0 (2026-12-18)

- First release: Markdown preview plugin gated on `fwmd: 1` front matter, off-thread `fwmd.*` diagnostics, TextMate injection grammar, `FwmdApi` v1 for companion extensions, and the `fwmd.liveEditor` Rich Text Editor with a FLEx-style interlinear gloss editor (#17, #18).
