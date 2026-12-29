# Changelog: FieldWorks Markdown (VS Code extension)

All notable changes to the extension `johnml1135.fwmd`. Versions up to 0.1.4 were GitHub releases with a downloadable vsix; 0.2.0 is the first Marketplace release.

## 0.10.0 - 2026-12-29

**Changed**

- Bumped `FwmdApi.apiVersion` from `1` to `2` to reflect the breaking removals in #277 (`registerCustomBlockRenderer`, `getActiveWritingSystem`, `onDidChangeActiveWritingSystem`, `getVisibleLiveDocuments`, `onDidChangeVisibleLiveDocuments`, and `onDidChangeWritingSystems`).

**Removed**

Parts of the extension's API (`FwmdApi`) that are gone, with nothing to replace them. A code block in any language is still shown as a code block with its language badge.

- `FwmdApi.registerCustomBlockRenderer`, with the types `CustomBlockRenderRequest`, `CustomBlockRenderResult` and `CustomBlockRenderer`. With them goes the reload of the Rich Text Editor that lost undo history and the caret whenever a renderer was added or removed. (#247)
- `FwmdApi.getActiveWritingSystem`, `onDidChangeActiveWritingSystem`, `getVisibleLiveDocuments`, `onDidChangeVisibleLiveDocuments` and `onDidChangeWritingSystems`. The status bar still shows the writing system at the caret. (#247)

**Fixed**

- A list starting with a footnote definition followed by a blank line (`- [^a]: x`, blank line, `- two`) is now shown as tight in the Rich Text Editor, matching the preview and Pandoc. (#259)
- Interlinear examples with the full-interlinear gloss rows (`\lc`, `\wg`, `\wc`, `\ap`, `\wa`, `\am`, `\ms`) now open in the grid view of the Rich Text Editor instead of raw source mode, with editable `\wg`/`\wc` cells, read-only `\lc` and conditional `\ap`, hidden ID rows serialized last, and automatic stale-ID/approval resets on edit. (#266)
- Vernacular and non-Latin words in picture captions now follow the same cSpell suppression rule as ordinary text, and an `fwmd` finding in the front matter now marks the **Document settings** toolbar button (with its message in the tooltip). (#250)
- Closing a previously clean Rich Text Editor tab right after typing the first character now applies that edit immediately instead of waiting for the 250 ms debounce, so VS Code sees the file as unsaved and asks before closing. Subsequent edits while already unsaved still coalesce under the 250 ms / 500 ms debounce. (#276)
- Clicking and typing at a selected interlinear example or raw HTML block standing after a raw HTML block, another interlinear example (grid, `\lc`, or source mode), or a standalone attribute line no longer snaps the caret to the start of the file in Chromium. Clicking directly into an example cell or raw-mode textarea while another block is selected still focuses and edits it on the first click. (#264)
- A late code action reply for an earlier request with the same menu number can no longer add stale actions or overwrite fixes in the current menu after a reload or edit.
- When something else changes the file while you type (git, another editor, format on save), the caret and a text selection now stay with their text in the Rich Text Editor, so your next letters no longer go into the changed paragraph. The outside change still wins: what you typed in that instant is still dropped. (#275)
- **Toggle Vernacular**, **Toggle Analysis**, **Exit Writing System Span** and **Insert Interlinear Example** now use the same focus check as the menus when run from the palette or a key: writing-system commands do nothing in an example cell, caption or front matter box and show a warning explaining why, and **Insert Interlinear Example** inserts after that block instead of at the last text caret. (#263)
- In a one-line file with Windows line endings (`CRLF`), the first Enter followed at once by a letter no longer loses the letter. The host now sends the file's line ending when the Rich Text Editor opens. (#260)
- Closed three small gaps in how open quick fix menus are kept: reloading the webview resets the host's menu number and clears old fixes, fixes with the same title whose command arguments only serialize alike keep separate ids, and opening a new fix menu closes an older one before its commands are replaced. (#246)
- Opening a file, or going to a place in it, no longer selects a block without text (raw HTML, an example, a rule, front matter) that the next letter would replace: the caret goes to the text after it. Footnote definitions do not count as that text, and with no other the caret goes to the end of the file, where typing starts a new paragraph. Going to a word in an example shown as source selects the word in that source box. A letter typed at such a block that you did select, now outlined, does nothing. Pasting over it, and some input methods, emoji pickers and dictation, can still replace it; one Undo brings it back. (#245)
- Text from an input method, begun in a paragraph just made, for example right after Enter on a slow computer, no longer comes twice. (#245)
- The Markdown preview and the Rich Text Editor now check for missing fonts with the same code. The notices look and behave as before. (#248)
- In the Rich Text Editor, a list indented under a footnote that stands in a list item is shown as a list, as in the preview, not as part of the note. (#248)
- With the keyboard in a cell of an interlinear example, a caption or another box inside a block, the toolbar and `Alt+/` acted on the paragraph you had last been in. Now a new table, code block, divider, interlinear example, example group or language section goes after that example (inside its example group, though a new group goes after the group) or after the block with the picture (below the whole table, for a picture in one). Headings, lists, quote, footnotes and text formatting are shown disabled there. A `/` left in the text no longer brings its menu back while you type there. (#249)
- There is one "Language section" entry for each language, by its name, and every menu writes the same thing: `{.v}` or `{.a}` for the document's own two languages and `{lang=...}` for any other. Files you already have are not changed. (#249)
- The actions are now called "Interlinear example" and "Edit Markdown" everywhere, including the command **FieldWorks Markdown: Edit Markdown** (was Open as Plain Text), the banners and the status bar. (#249)
- Typing in a cell of an interlinear example, a caption or another box inside a block no longer brings back the formatting menu of the text you had selected before. (#249)

## [0.9.0] - 2026-12-29

**Added**

- A click or tap on an underlined word opens its fixes in the Rich Text Editor. You can go on typing: typing, Escape or a click elsewhere closes the list. Right-click works as before. (#234)
- In interlinear examples a problem now underlines the word or cell it is about, not the whole example, and a click there offers its fixes. A problem about the example as a whole still underlines all of it. (#235)

**Fixed**

- Hiding another spell checker's findings now works out the analysis language's script from the writing-system data instead of a short list, so Serbian, Georgian, Armenian and other languages not written in Latin letters are no longer treated as Latin. A font declared for the analysis language no longer changes this. (#241)
- Typing in the Rich Text Editor at the moment something else changes the file (a companion's fix, git, another editor, format on save) no longer scrambles the file's text or undoes that change. The outside change is kept, and what was typed in that instant is dropped. The caret can jump after an outside change, so the next letters may go there (#275). (#244)
- A companion adding or removing a custom block renderer while typing is still being saved no longer stops the extension from reporting the caret to other extensions.
- A list of fixes left open closes when the text changes in a way that does not show, such as an added blank line, so a fix picked there no longer lands in the wrong place.
- Typing without a pause in the Rich Text Editor now reaches the file at least every half second. Before, none of it did until you stopped, so a change to the file from somewhere else could throw all of it away. (#254)
- If the file changes on disk while typing is not saved yet, saving now shows VS Code's usual conflict message, where 0.8.0 reloaded the file and lost the typing.

## [0.8.0] - 2026-12-25

**Added**

- **Pick…** button in the link box when a companion extension registers a `'link'` picker (`FwmdApi.registerPicker('link', ...)`), writing `{guid=...}` and clearing stale titles or GUIDs. (#229)
- `FwmdApi.setDecorations(uri, owner, ranges)` for companion extensions to paint owner-scoped underlines and boxes in the Rich Text Editor. (#231)
- Friendly language display-name fallback for unnamed writing-system tags in the writing-system dropdown and status bar. (#230)
- Quiet, dismissible missing-font notice in both Markdown Preview and the Rich Text Editor when an explicitly declared writing-system font is not installed. (#232)

**Fixed**

- Adjacent identical links/autolinks (`<http://a><http://a>`) stay separate and empty links/spans (`[](u)`, `[]{.v}`) are preserved on edit. (#178, #228)
- A lone Type 7 HTML tag line after a table now terminates the table cleanly instead of becoming a table row. (part of #200, #227)

## [0.7.0] - 2026-12-25

**Added**

- New setting `fwmd.controls` (`"fewer"` default or `"more"`): defaults to a slim Google Docs–style toolbar with plain labels (**Document settings**, **Edit Markdown**), an **Insert** dropdown, and a narrow-pane overflow toggle (`≤ 680px`). `Alt+/` search and the selection bubble stay active; set `"more"` for the full `Aa` formatting row, V/A/Plain buttons, and `/` slash menu. (#221, #224)
- Shared writing-system dropdown in both the toolbar and selection bubble showing the active language name and keyboard badge, with Vernacular and Analysis first (and their shortcuts) and the default language shown as **Plain**. (#221)
- Link preview bubble when placing the cursor inside a link, with its address plus **Open** (`Alt+Enter`, opening `https:`, `http:`, `mailto:`, and `silfw:` links via VS Code), **Edit**, and **Remove**, and a two-field link box (**Text** and **Link**). (#224)
- Quiet footnotes and `{...}` attribute chips in the Rich Text Editor: in `"fewer"` mode, footnote references number sequentially with collapsed definition previews and `{...}` chips stay compact until you select them; click-to-jump between reference and definition and raw-text hover tooltips work in both modes. (#225)
- New setting `fwmd.maxRichEditorFileSizeKB` (default `2048`, `0` disables): prompts you to open larger files as plain text before loading the Rich Text Editor. (#222)

**Changed**

- Link and image addresses are kept as written when editing or saving instead of being re-encoded. (#223)
- Hover Markdown rendering and HTML sanitization now use `markdown-it` and `DOMPurify` (via `@fwmd/editor`), and floating overlays use `@floating-ui/dom`. (part of #208, #212, #216)
- Faster diagnostic mark updates and position mapping on large files, plus streamlined saving with owning `{...}` attribute lines attached to their blocks. (#211, #213, #217, #220)
- Pasted text from other windows strips unsafe extra attributes while preserving same-window copies. (#215)

**Fixed**

- A `:::` closing line indented less than an open div inside a list item now stays text in the preview instead of closing the outer div, matching Pandoc. (part of #200, #205)
- In a code block, formatting keys that do nothing there (such as `Ctrl+Alt+V`, `Ctrl+B`, or `Ctrl+K`) no longer reach VS Code, light up a toolbar button, underline the line, or insert a link as plain text. `Ctrl+]`/`Ctrl+[` outside a list and non-editor keys still reach VS Code. (#177, #202, #224)
- On a German keyboard, `Ctrl+ö` and `Ctrl+ß` are no longer taken for `` Ctrl+` `` (inline code) and `Ctrl+[` (outdent). (#177, #202)
- The preview keeps escaped characters and character references, such as `\*` and `&amp;`, in a picture's text. (#178, #203)
- Copying a footnote from one Rich Text Editor window and pasting it into another keeps it as a footnote instead of plain text and a code block, renaming colliding labels to the next free label (such as `2` or `a-2`) for both definition and reference. (#165, #206)
- Lists separated by link reference definitions stay intact when editing around them, and rewritten kept blocks keep their inner definitions. (#213)
- Fixed `.v`/`.a` display on headings, tables, and code blocks and `list_item` attribute write-back. (#217)

## 0.6.0 - 2026-12-24

**Changed keys**

- **Vernacular is now Ctrl+Alt+V** (⌘+Alt+V on macOS). It was Ctrl+Shift+V.
- **Ctrl+Shift+V** now pastes without formatting on Windows and Linux. On macOS, paste without formatting is not available yet.

**New**

- More Google Docs keys in the Rich Text Editor: Ctrl+Alt+A analysis (Ctrl+Shift+A still works), Ctrl+K link, Ctrl+Shift+7 numbered list (Ctrl+Shift+9 still works), Ctrl+] and Ctrl+[ indent and outdent a list item, Ctrl+Alt+5 and 6 headings, Ctrl+\ clear formatting (also in Alt+/), Alt+Shift+5 strikethrough (not on macOS).
- **Ctrl+F** finds text in the Rich Text Editor.
- A gloss copied to another program is a table with the words aligned over their glosses, not its source. As plain text it is aligned with spaces, lists keep their markers and a table row is one line. Copying and pasting within the editor is unchanged. (#165)
- Pasting from Word, Excel, Google Docs or Confluence keeps more of what you copied:
  - Word lists arrive as lists, merged table cells leave empty cells so that columns stay in place, and superscripts and subscripts are written as `^2^` and `~2~`.
  - Bold, italic and strikethrough are kept, and the text is no longer all bold.
  - A picture that cannot be pasted leaves "(picture not pasted)" in its place, and hidden text is left out.
  - A language mark is kept only when it is one of your document's writing systems.

**Changed**

- The text sits in a centred page column, with more room around headings. A wide table scrolls by itself instead of widening the whole page.
- A copy of the whole document leaves the metadata block out, so other programs never get it and another document never gets a second one. Cutting or pasting over everything keeps your document's metadata block. Selected by itself, the block is still copied. (#189)

**Fixed**

- In a gloss cell, the metadata box and the link box, a key that formats text elsewhere in the editor no longer reaches VS Code: **Ctrl+B** there does not open or close the side bar. (#170)
- Ctrl+Alt shortcuts work on keyboard layouts that are not Latin.
- No space is added beside bold, italic or struck text that starts or ends with an emoji or punctuation, in text, table cells and picture captions. Where needed, the letter next to it is saved as a character code. (#169, #182)
- Bolding or italicizing part of a word next to a hyphen no longer splits a letter in the saved file.
- Numbered lists stay as they look: a list that starts again, a second list right after another, or a list between two numbered lists is not joined to its neighbor. It may be saved with `)` instead of `.`, or `*` instead of `-`. (#169)
- A paragraph that starts `a.`, `i)`, `(a)` or `(1)` is saved with a backslash, so that Pandoc shows a paragraph, not a list.
- Editing a line keeps the style of a code span that another follows, and the class of a `::: .name` block.
- A `:::` closing line no longer ends the wrong div after certain lists, so the text after it keeps its language. (#144, #155)
- A paragraph with very many unclosed links no longer takes a very long time to check. (#188)

## 0.5.2 - 2026-12-24

- A key the editor uses is no longer also used by VS Code: **Ctrl+B** bolds without closing or opening the side bar. (#197)
- A click in a link in the text of the Rich Text Editor no longer opens the browser: it places the cursor. Ctrl+click (⌘+click on macOS) opens the link. The preview opens links on a click, as before. (#184)
- Setting a link to an address with a letter such as é, a space, a bracket or `%` no longer warns that the paragraph could not be written exactly as shown. (#185)
- An address put in as its own link, with a space, `<` or a code such as `%C3%A9` in it, is saved so that it stays that link, with the same text.

## 0.5.1 - 2026-12-23

- Text with an escaped brace before a `{...}` block, such as `a \{.v}{.v}`, no longer hangs the preview or the Rich Text Editor or uses up its memory. (#172)
- Text right after a `{...}` block, as in `[w]{.a}x.b}`, is no longer missing from the preview. (#172)
- A letter that your font keeps at the Private Use Area code U+E000 stays that letter. It was shown and saved as `{`. (#173)
- When you edit a line, a `{` that you wrote as `\{` keeps its backslash where it is needed. Before, the backslash could be dropped and the text in the braces disappeared from view. (#174)

## 0.5.0 - 2026-12-23

**Changes to how your files are saved**

- **Change one word in a paragraph wrapped over several lines, and the whole paragraph is saved as one line.** A block you edit in the Rich Text Editor is now written again in one standard style. Blocks you do not edit keep their bytes.
- In an edited block, list numbers run 1, 2, 3, indented code gets fences, reference-style links become direct links, and `_emphasis_` and table padding are written plainly.
- You are warned only when the saved text cannot say what the view shows. Undo brings the earlier text back.

**Removed**

- The **Current** view and the built-in **Source** box. **Source** opens VS Code's own text editor. The raw boxes of a gloss and of the front matter have no syntax colours.

**Editing and switching to Source**

- **Source** and **Edit file with Rich Text Editor** keep your place: the same caret and selection, or the same text if you had scrolled away from the caret (#151).
- A caret in a gloss cell or picture caption stays there when VS Code takes the keyboard from the editor, so **Source** lands on that word (#151).
- Clicking a problem in the front matter puts the caret there. It no longer selects all of the front matter (#153).
- Taking a paragraph out of a quote no longer deletes a link definition written in the quote, and deleting an alert's text and typing anew keeps `[!NOTE]` (#55).

**Languages and attributes**

- Text tagged `ta-Taml` uses the settings given for `ta`. Text tagged `ta-IN` uses their font, direction and keyboard but not the name. If `ta` is in the front matter, Problems notes this (#59).
- A div with two ids, `::: {#a #b}`, takes the first, as Pandoc does.

## 0.4.0 - 2026-12-23

**Changes to how your files are read**

- A `{lang=fr}` line now marks the block below it, the same in the editor, preview, diagnostics and Pandoc. A line under a list or table no longer marks it: move it above (#73).
- Attributes at the end of a paragraph, list item or table cell no longer mark it: write `[text]{lang=fr}`. They show as a small dimmed piece (#73).
- `{...}` in the middle of a sentence is read as attributes and is hidden in the preview. To show it, write `` `{...}` `` or `\{...}` (#73).

**New**

- Footnotes: **Insert footnote** in the `/` menu or Menus, and the preview shows numbered notes at the end (#74, #119).
- Quoted values such as `{custom-style="Emphasized Text"}` are read and checked (#52).

**Languages and attributes**

- Dragging, copying and `**`, `*` or `~~` around a word now usually keep its language (#79).
- A language you set, change or remove on a word shows at once (#78).
- A `{...}` line follows its block when you move, copy, split or delete it (#97).

**Editing and pasting**

- Editing no longer makes the file say something else than the view shows: lists, headings, code blocks, table cells, footnotes and divs (#67, #98).
- Copying and pasting keep glosses, raw HTML, front matter, code blocks and FieldWorks (`silfw:`) links, also into table cells (#110, #111, #130).
- A picked or typed gloss keeps its words apart with a period (`some people` is written `some.people`). Type `-` or `=` in a morpheme cell to divide it (#112).
- Gloss cells keep the caret and typed text when you switch windows or use a picker (#112, #117).
- A ```` ```gloss ```` block is a gloss (#104).
- A file just opened takes typing without a click, and quick fixes, hovers, underlines and jumps stay on the right words (#80, #83, #87, #93, #135).
- Spelling marks no longer cover a whole HTML block or the front matter (#61).
- **Current** mode opens at the matching place, a click opens the clicked block, and it shows the file as it will open again (#117, #123, #126).

**For other extensions**

- The API types can be imported from `@fwmd/editor/vscode-api`; the README lists the names you may rely on (#48, #68).
- Picker requests carry the recorded sense (`currentGuid`) and `exampleLang`; the picker button shows only when a provider is registered (#113).

**Known to be open, and coming**

- Some edits still lose a language, for example text joined to a code block (#79).
- **Current** mode will be removed in the next version. **Source** stays, as VS Code's own text editor.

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
