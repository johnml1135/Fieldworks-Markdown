# Changelog: @fwmd/editor

All notable changes to this package. It is versioned with the repository releases (v0.1.0 to v0.1.4 were GitHub releases; 0.2.0 is the first version on npm; 0.0.1 was a placeholder that reserved the name).

## Unreleased

- `revealRange` scrolls to the range in an editor that has never had focus, clear of the toolbar, and with `focus: false` it leaves the focus alone when the editor is in Source mode (#76).
- A tag whose region changes the script, such as `pa-PK`, `az-IR`, `uz-AF` or `zh-TW`, now gets the font and direction of that script, where SIL langtags and Unicode's likely subtags agree on it; writing the script in the tag (`pa-Arab`) always decides (#60).
- Writing after a `:::` div that has no closing line now saves the closing line first, so what follows stays outside the div. The rest of the div is saved as it was written (#50).
- A host can read the caret, selection and visible blocks as source offsets (`getViewState`, `onViewStateChange`), including gloss cells, picture captions and source boxes; `revealRange` reaches into them and takes `{ focus }`, and `setCaretAtPoint` serves a right click (#46, #47).
- A code action with an `id` calls `runCodeAction(id)` after its edits, and `applyEdits` returns whether they applied (#45).
- A picture caption keeps its formatting (emphasis, language spans) rendered while it is edited in Rich mode: it is now a small nested editor, so the Writer never sees markup (#36).

## 0.2.0 - 2026-12-21

- A picture caption can be edited in Rich mode: it is a plain-text field on the image node view that changes only the caption; the stored text always re-parses to the same picture (#35).
- A gloss or morpheme picked with a sense GUID (`PickerResult.guid`) records it in that morpheme's `\sn` token; with no or a malformed GUID it writes `*` (#32).
- Rich mode draws pictures (with or without a GUID) as an image plus its caption through a new image node view (#31).
- A div with `custom-style="Name"` shows `Name` as its quiet label instead of `custom-style=Name` (#31).
- Lists get explicit disc and decimal markers in CSS (#31).
- Gloss fences carry the optional `\sn` sense tier through the gloss model and node view (#30).
- Font names in writing-system decorations can only set `font-family` (#25).
- A picture with no GUID is a new picture: it parses and serialises byte-identically (#28).

## 0.1.4 (2026-12-19)

- Unified L2 gloss parsing with `markdown-it-fwmd/gloss` (`gloss-model.ts`).
- The `/` slash menu items are projected from `menu-actions.ts`, so the toolbar dropdowns, `Alt+/` menu search and the slash menu share one catalog.
- Fixed invalid gloss blocks repaired through Undo or external `setText` so `Grid` mode recovers; fixed `SourceMap` alignment on indented and blockquoted fenced code blocks, a YAML flow-map `}` inside a comment, and `<command:...>` autolinks in mixed-trust hovers (#23).

## 0.1.3 (2026-12-19)

- Fixed CommonMark flanking on partially overlapping `.v` and bold, italic or strike runs; editing a selected link keeps `guid=` and extra attributes; HTML paste keeps `href`, `title`, `guid=`, `src`, `alt` and writing-system marks and rejects `javascript:` links.
- `SourceMap` maps full ranges for escaped punctuation, HTML entities and blockquote breaks.
- Closed read-only toolbar and mutation bypasses when `editable: false`; fixed `setText()` in `Current` mode and invalid `Current` edits losing text.
- One policy-parameterised HTML sanitizer for hover tooltips and custom block renderers; fixed out-of-range numeric entities, control-character URL obfuscation and entity-encoded `command:` hrefs.
- Extracted `LiveSessionSync` and fixed concurrent external edits racing an in-flight edit (#21, #22).

## 0.1.2 (2026-12-19)

- Diagnostics from a configurable list of sources (default `cSpell`) are hidden on vernacular spans, gloss blocks and front matter; hover tooltips show the diagnostic source (#20).

## 0.1.1 (2026-12-19)

- Rich hover rendering keeps `supportHtml`, `isTrusted` and `enabledCommands` and sanitises through an allowlist; fixed a `DecorationSet.add()` crash when switching `Current` and `Rich` with the cursor in a writing-system span (#19).

## 0.1.0 (2026-12-18)

- First release: host-agnostic ProseMirror editor with `Rich`, `Current` and `Source` modes, a FLEx-style interlinear gloss editor, `Alt+/` menu search, the `/` slash menu, a responsive top bar, byte-identical round trip of the fixtures and a lazy UTF-16 `SourceMap` (#18).
