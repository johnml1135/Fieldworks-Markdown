# Changelog: FieldWorks Markdown (VS Code extension)

All notable changes to the extension `johnml1135.fwmd`. Versions up to 0.1.4 were GitHub releases with a downloadable vsix; 0.2.0 is the first Marketplace release.

## Unreleased

- Diagnostics, hovers and jumps point at the right text after a span inside a link (#135).
- In the Rich view, a spelling mark or hover no longer covers a whole HTML block or the front matter; FWMD's own errors still mark them (#61).
- Other extensions can import the API's types from `@fwmd/editor/vscode-api` (#48).
- The README lists what other extensions may rely on, and a test fails when one of those names is renamed or removed (#68).
- Removing or emptying a heading or paragraph between two lists keeps them two lists, with an empty comment `<!-- -->` between; typing in the emptied paragraph takes the comment away again, and removing the comment joins the lists (#67).
- A line break at the start or end of a paragraph, which the file cannot hold, is no longer shown once the caret leaves the paragraph (#67).
- A language you set, change or remove on a word shows at once (#78).
- You can drop dragged text on the line above the selection; the selection menu no longer takes the drop.
- A block with a language, all of its text dragged or pasted into other text, keeps the language on that text only (#79).
- You can write a new footnote in the Rich Text Editor: choose **Insert footnote** in the `/` menu or Menus, and type the note. It gets the next free number. Typing `[^a]` gives a reference when `[^a]:` is defined, and a line that starts with `[^a]:` and a space becomes a definition (#119).
- Rich Text Editor: a quick fix that creates, renames or deletes a file no longer depends on a private VS Code method (#64).
- Rich Text Editor: showing a word that is already on screen no longer moves the page (#80).
- Rich Text Editor: **Quick Fix** in a hover keeps the hover until the menu opens, and says when the fixes could not be loaded (#83).
- Rich Text Editor: after a quick fix or any edit that changes a length, the underlines on later words stay on their words until new diagnostics arrive (#87).
- Rich Text Editor: `revealRange` without `preserveFocus` resolves once the editor has the keyboard, so a letter typed at once is no longer lost, for example after File > Revert File. A second reveal no longer resolves on the report of the first (#90, #64).
- Rich Text Editor: a file just opened takes what you type, with no click first. An editor opened in the background leaves the keyboard where it is (#93).
- Diagnostics, hovers and jumps point at the right text after a span inside struck or emphasised link text (#98).
- A span whose text is also the label of a link definition is written as it is (`[d]{lang=fr}`), which the reader takes for a span; a `^` that opens a span's text is written `\^` (#89).
- Text dragged out of a div, list or heading with a language, or copied out of one, keeps its language; a drag within it no longer nests a second div. Text dropped from another window is read where it lands, not where the caret is (#79).
- Typing `**`, `*` or `~~` around a word that has a language keeps the language, and bold across the edge of a span with an id no longer writes the id twice (#79).
- A space or tab typed at the start of a list item or paragraph is not written to the file, where it could end a list's nesting or turn the line into code (#67).
- Copying as plain text keeps glosses, raw HTML, front matter, horizontal rules and line breaks (#130).
- **Current** mode: when the Markdown box leaves a code block, gloss, comment or HTML tag open, or closes one, the page now shows the file as it will open again. One Undo restores it. Before, the blocks below looked unchanged although the file had taken them into the open block (#126).
- Rich Text Editor, **Current** mode: a click on any block opens its Markdown box where you clicked, so typing no longer changes another block. The arrow keys move on from one block's box to the next (#123).
- Rich view: clicking **Current** puts the caret in the Markdown box. Before, typing could replace a whole gloss example (#117).
- The preview shows footnotes (`[^a]` and `[^a]: ...`) as numbered notes at the end. Before, a one-word note showed as a link and its word disappeared (#74). The Rich Text Editor shows them as before.
- Rich view, gloss cells: switching to another window or a picker and back keeps the caret where it was; typing at the end of `go=` gives `goq=`; an emptied cell gets its old value back.
- For picker providers, all additive to `FwmdApi`: a gloss or morpheme request carries `currentGuid` and the new `exampleLang`. The ▾ button shows only while a provider of its kind is registered. A pick is no longer dropped after two minutes; if the morpheme changed meanwhile, nothing is written and a message says so (#113).
- A gloss, morpheme or category that you pick, type or paste into an example in the Rich Text Editor keeps its words apart with a period (`some people` is written `some.people`, `mother-in-law` is `mother.in.law`). Before, spaces were removed and a hyphen could break the example. To divide a morpheme, type `-` or `=` in its morpheme cell (`ny-umba`): the new column appears when you leave the cell, with `?` to fill in (#112).
- A `{lang=fr}` line now means the same in the Rich Text Editor, the preview and the diagnostics, and in Pandoc: it marks the block below it. What changes for existing files: a line under a list or table no longer marks it (move it above), and attributes at the end of a paragraph, list item or table cell no longer mark it (write `[text]{lang=fr}`) (#73).
- `{...}` in the middle of a sentence, such as `{given=Shinzo}`, is now read as attributes and no longer shows in the preview. To show it, write it as code (`` `{given=Shinzo}` ``) or as `\{given=Shinzo}`.

## 0.3.0 - 2026-12-22

Editing in the Rich Text Editor

- Languages, ids, classes and other attributes survive editing. Editing bold, italic, links, headings, lists, tables, pictures and code blocks no longer deletes `lang=`, `.v`, `.a` or the rest, and the editor shows their language (#49). Some edits can still lose a language, such as dragging text (#79).
- An edit changes only what you edited. Link definitions, footnotes, task boxes, table cells and the text around the edit stay as you wrote them (#55).
- A line of only attributes, such as `{lang=fr}` above a heading, now shows dimmed in the Rich Text Editor and stays exactly as written when you edit around it; Backspace beside it selects it first.
- A block can still be rewritten in the standard form when your change cannot be written into your own text, and this can change or drop how you wrote it. A warning quotes what changed, once for each different rewrite, and one Undo restores the text (#55).
- Undo and redo restore the exact earlier and later text, also after quick fixes and changes made outside the editor, and Ctrl+Z and Ctrl+Y no longer run VS Code's undo as well (#54).
- A quick fix or an outside change replaces only the blocks it changes, so your cursor and the other marks stay (#54).
- Marks and hovers land on the right characters after named character codes such as `&eacute;` (#51).
- A picture caption keeps its formatting while you edit it (#36).
- The hover over a marked word no longer covers the quick-fix menu, so clicking a fix works (#81).

Reading files (editor, preview and diagnostics)

- A `:::` div with no closing line runs to the end of its list item, quote, outer div or file, as in Pandoc, and keeps its language (#50).
- A `:::` line inside a code block or HTML comment no longer opens a div (#50).
- A byte order mark no longer turns FieldWorks Markdown off, and a comment in front matter is no longer read as part of the value (#50).
- Tags such as `pa-PK`, `az-IR`, `uz-AF` and `zh-TW` get the font and direction of their region's script (#60).

For other extensions

- `FwmdApi` tells other extensions which Rich Text Editor is active and which are visible, with the cursor, selection and visible ranges, and can select and scroll to a range (`revealRange`) (#46, #76).
- Quick fixes that are commands appear in the Rich Text Editor and run, after their edit if they have one; edits to other files are applied too (#45).
- Other extensions can add commands to the Rich Text Editor's context menu, and a picker's error is shown instead of looking like a cancelled pick (#47).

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
