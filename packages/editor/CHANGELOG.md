# Changelog: @fwmd/editor

All notable changes to this package. It is versioned with the repository releases (v0.1.0 to v0.1.4 were GitHub releases; 0.2.0 is the first version on npm; 0.0.1 was a placeholder that reserved the name).

## Unreleased

- Diagnostics, hovers and jumps point at the right text after a span inside a link (#135).
- In the Rich view, a spelling mark or hover no longer covers a whole HTML block or the front matter; FWMD's own errors still mark them (#61).
- `@fwmd/editor/vscode-api` holds the types of the VS Code extension's API (`FwmdApi` and what it takes and returns), for other extensions; `@types/vscode` is an optional peer dependency (#48).
- Removing or emptying a heading or paragraph between two lists keeps them two lists, with an empty comment `<!-- -->` between; typing in the emptied paragraph takes the comment away again, and removing the comment joins the lists (#67).
- A line break at the start or end of a paragraph, which the file cannot hold, is no longer shown once the caret leaves the paragraph (#67).
- Switching to **Source** and back keeps CRLF line endings, and sends no change when nothing was typed (#136).
- A language you set, change or remove on a word shows at once (#78).
- You can drop dragged text on the line above the selection; the selection menu no longer takes the drop.
- A block with a language, all of its text dragged or pasted into other text, keeps the language on that text only (#79).
- You can write a new footnote in the Rich Text Editor: choose **Insert footnote** in the `/` menu or Menus, and type the note. It gets the next free number. Typing `[^a]` gives a reference when `[^a]:` is defined, and a line that starts with `[^a]:` and a space becomes a definition (#119).
- A range revealed across two gloss cells is reported as asked; before, the whole block was (#64).
- `revealRange` scrolls only when the word itself is not on screen below the toolbar, and reaches it in a tall block inside a scrolling box of the host page. With `focus: false`, Source text that cannot be read no longer takes the focus (#80).
- **Quick Fix** in a hover keeps the hover until the menu opens. When the fixes cannot be loaded, the menu says so (`getCodeActions` rejecting); before, nothing showed (#83).
- Diagnostics, hovers and jumps point at the right text after a span inside struck or emphasised link text (#98).
- A span whose text is also the label of a link definition is written as it is (`[d]{lang=fr}`), which the reader takes for a span; a `^` that opens a span's text is written `\^` (#89).
- Text dragged out of a div, list or heading with a language, or copied out of one, keeps its language; a drag within it no longer nests a second div. Text dropped from another window is read where it lands, not where the caret is (#79).
- Typing `**`, `*` or `~~` around a word that has a language keeps the language, and bold across the edge of a span with an id no longer writes the id twice (#79).
- A space or tab typed at the start of a list item or paragraph is not written to the file, where it could end a list's nesting or turn the line into code (#67).
- Copying as plain text keeps glosses, raw HTML, front matter, horizontal rules and line breaks (#130).
- **Current** mode: when the Markdown box leaves a code block, gloss, comment or HTML tag open, or closes one, the page now shows the file as it will open again. One Undo restores it. Before, the blocks below looked unchanged although the file had taken them into the open block (#126).
- An attribute value is written in double quotes unless it holds only ASCII letters, digits and `- _ . : # /` (R-L0-1, #52).
- Typing ```` ```gloss ```` in the Rich editor makes a gloss at once, not only when the file is opened again.
- In **Current** mode a click on any block opens that block's Markdown box with the caret at the clicked place; in a gloss cell or a picture caption too. Before, what you typed next could change another block. Down on the last line of the box goes to the next block's box, and Up on the first line to the previous one. A drag over several blocks still selects them (#123).
- A ```` ```gloss ```` block is shown and edited as a gloss, and saved as written (#104).
- Editing no longer makes the file say something else than the view shows. A `- `, `# `, `1. ` or `> ` that Shift+Enter leaves at the start of a line stays text; a blank line kept at the start of indented code, and code that would become part of a list or footnote above it, are written as a fenced block; and emptying a sub-item no longer makes the paragraph above it a heading (#98).
- A table cell is one line: Shift+Enter does nothing there, a pasted line break is a space, and a horizontal rule goes below the table.
- A selection from a paragraph into a footnote definition, or out of one, no longer joins the two when it is deleted or typed over.
- **Current** mode opens with the caret in the source box, at the matching place. Before, typing there could replace a whole gloss, picture, raw HTML or `{...}` line (#117). Text typed before a leading `-` or `=` in a gloss cell goes after it, and after Undo in an emptied cell the caret is at the end.
- Shift+Enter in a heading now does what Enter does. A heading is one line in the file, so the line break it used to show was saved as a space.
- A `:::` line typed in a code block inside a div no longer closes the div early. The div is written with a longer fence.
- Footnotes are kept as written. A reference such as `[^a]` and a definition `[^a]: ...` are no longer read as links or plain text, so editing around them cannot escape or rewrite them. The rich view shows a definition as its source, in one block, and it is edited as such: Enter starts an indented line, and Enter on an empty last line leaves the note. A `[^...]` with no definition stays ordinary text. A copy holds a reference, inline raw HTML, a lone `{...}` and a picture in its plain text too.
- In a gloss cell, the caret stays put when the window loses and regains the focus, and after the same letter when the grid is redrawn around a divided morpheme. Text typed after a `-` or `=` the cell already shows goes before it. A cell left empty gets back what it held (#112).
- A gloss or morpheme picker is told the sense already recorded (`currentGuid`) and the language of the example (`exampleLang`). `host.pickerKinds` and `setPickerKinds` hide the ▾ button for kinds with no picker. A pick for a morpheme that changed while the list was open is not written (`host.onPickNotApplied`) (#113).
- A gloss, morpheme or category that is picked, typed or pasted into an example no longer loses its spaces or breaks the example. Its words are joined with a period, as in the Leipzig rules: `some people` is written `some.people`, `mother-in-law` is `mother.in.law` and `a=b` is `a.b`. In the word line only spaces are joined. A `-` or `=` typed inside a morpheme cell divides the morpheme, and the example stays valid while you type: the new morphemes get `?` as gloss and category, and their columns appear when you leave the cell. An edit that could not be read back is refused with a message (#112).
- Links and pictures with a FieldWorks (`silfw:`) address survive a copy into another editor window (#111).
- A gloss block, raw HTML or a rule pasted into a table cell no longer disappears. A cell holds text, so whatever block is pasted, dropped or inserted there becomes its text, in the language it had (#110).
- Copy and paste no longer lose the text of a gloss block, raw HTML or front matter, the fence and first line of a code block, or a link or picture with a FieldWorks (`silfw:`) address. A web page that imitates the editor's HTML brings in only the text it shows. Copying raw HTML or front matter into another window gives a code block, so nothing is lost and nothing becomes markup.
- A `{...}` line now follows the block it marks. Deleting the block deletes the line; moving it takes the line along; a copy gets the line without the id. Where splitting, lifting or joining takes text out of the block, the text keeps the line's language and classes, on a line of its own or as `[text]{lang=fr}`. A block edited in place, such as a gloss or in Current mode, keeps its line. A paragraph emptied where it stands, at once or a letter at a time, drops the line, and what is typed there next is written `[text]{lang=fr}`. Paragraphs made into a list, or pasted into a table cell, keep their attributes on their text. Before, the line stayed and could give the next block its language and id (#97).
- A `{lang=fr}` line now marks the block below it, as Pandoc reads it: the block shows the language, font and direction, and loses them when the line is deleted. The line stays dimmed and is saved as written. What changes for existing files: a line under a list or table no longer marks it, and attributes at the end of a paragraph, list item or cell no longer mark it. Write `[text]{lang=fr}` (#73).
- A `{...}` at the end of a paragraph, item or cell shows as a small dimmed piece, saved as written. Typing at the end goes before it, Backspace selects it before deleting it, and it goes when the whole text goes (#73).
- A pasted copy of a `{...}` that only held an id is left out, not pasted as `{}`. Removing a `{lang=fr}` line above an indented fence keeps the code as it was. Enter over selected text keeps the `{...}` with the text before it, a paragraph made a code block keeps its `{...}` on a line above, and typing with an input method at the end of a text with a `{...}` goes before it.
- The editor no longer shows a language on a block when a link or footnote definition takes the attributes of the line above it (#73).
- When the editor writes attributes for a list, table or horizontal rule, such as on a pasted one, it writes a line above it (#73).

## 0.3.0 - 2026-12-22

- `revealRange` scrolls to the range in an editor that has never had focus, clear of the toolbar, and with `focus: false` it leaves the focus alone when the editor is in Source mode (#76).
- A tag whose region changes the script, such as `pa-PK`, `az-IR`, `uz-AF` or `zh-TW`, now gets the font and direction of that script, where SIL langtags and Unicode's likely subtags agree on it; writing the script in the tag (`pa-Arab`) always decides (#60).
- Writing after a `:::` div that has no closing line now saves the closing line first, so what follows stays outside the div. The rest of the div is saved as it was written (#50).
- A host can read the caret, selection and visible blocks as source offsets (`getViewState`, `onViewStateChange`), including gloss cells, picture captions and source boxes; `revealRange` reaches into them and takes `{ focus }`, and `setCaretAtPoint` serves a right click (#46, #47).
- A code action with an `id` calls `runCodeAction(id)` after its edits, and `applyEdits` returns whether they applied (#45).
- Editing a block changes only what was edited: link definitions and footnotes, task boxes, alerts, cells beyond a table's header, bold around code, literal `&copy;`, brackets in URLs, tight lists and line breaks are kept, and so is the way you wrote the block where the change can be made in your own text (#55).
- Nothing you type is refused. When a changed block cannot be patched into its own text, it is written in the editor's standard form, which can change or drop the way you wrote it. The host is told with `onRewrite` (the block, its range, the text before and after, and any words removed; `describeRewrite` puts it in words and quotes the change), and one Undo restores the text byte for byte (#55).
- An edit in a table, list, quote, div or alert changes only the row or child you edited, however large or padded the block is (#55).
- A line of only attributes, such as `{lang=fr}` above a heading, now shows dimmed in the Rich Text Editor and stays exactly as written when you edit around it; Backspace beside it selects it first.
- An empty paragraph, or a line break at the end of a block, no longer adds blank lines to the file with each keystroke.
- What is typed in the source box is its own undo step, apart from a later quick fix or outside change.
- Undo and redo give back exactly the earlier and later text, after typing, structural edits, quick fixes and outside edits; they no longer rewrite the whole file or delete link definitions (#54).
- A quick fix (`applyEdits`) and an outside edit (`setText`) replace only the blocks they change, so diagnostics marks elsewhere and the caret stay, and Undo can reverse them (#54).
- Editing a block no longer deletes `lang=`, `.v`, `.a`, `dir=`, ids, classes or other attributes on bold, italic, strikethrough, inline code, links, pictures, headings, paragraphs, lists, list items, tables, cells, horizontal rules and fences; the editor shows their language and reports it as the active writing system (#49).
- Text keeps its language through splitting, joining, lifting, removing bold or a link, and copy and paste; a block keeps its attributes when its heading level or type changes; an id is never copied by a split or a paste (#49). Some edits can still lose a language or repeat an id (#79).
- Changing one block in a large file rebuilds the writing-system highlighting of that block only (#49).
- A picture caption keeps its formatting (emphasis, language spans) rendered while it is edited in Rich mode: it is now a small nested editor, so the Writer never sees markup (#36).
- Opening the quick-fix menu or a context menu closes the hover, and no hover opens over the quick-fix menu (#81).
- Source positions are right after every named HTML character reference, after inline code or an HTML tag that wraps a line, and after a doubled backslash (#51).
- A line break in inline code and half of an emoji written as a reference no longer map to an empty range or inside the reference (#51).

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
