# Changelog: @fwmd/editor

All notable changes to this package. It is versioned with the repository releases (v0.1.0 to v0.1.4 were GitHub releases; 0.2.0 is the first version on npm; 0.0.1 was a placeholder that reserved the name).

## [0.12.0] - 2026-12-29

**Added**

- Added rendering and round-trip support for the optional `judgement="..."` attribute on `{.gloss}` blocks: `GlossNodeView` displays `<span class="fwmd-gloss-judgement">` and sets `data-judgement` on the gloss wrapper while preserving the attribute through edits. (#294, #300)

## [0.11.0] - 2026-12-29

**Added**

- Added editable `\wt` and hidden `\wq` interlinear rows with canonical tier order (`tx mb lc ge ps wg wc wt ap ft lt nt wa am ms sn wq`) and stale `\wq` reset on word/morpheme/`\wt` edits. (#291, #293)

**Fixed**

- `insertMorpheme` and `deleteMorpheme` now reset `word.wq` to `'*'` alongside `wa` and `ap`.

**Changed**

- The VS Code extension (`johnml1135.fwmd`) has been merged into Vern (`johnml1135.vern` `v0.8.0`+) and removed from this repository (#297); `Fieldworks-Markdown` now publishes `markdown-it-fwmd` and `@fwmd/editor` on npm.

## 0.10.0 - 2026-12-29

**Changed**

- Bumped `FwmdApi.apiVersion` from `1` to `2` in `@fwmd/editor/vscode-api` to reflect the breaking removals in #277.

**Removed**

Published names that are gone, with nothing to replace them. A code block in any language is still shown as a code block with its language badge.

- Custom block renderers: `FwmdEditorHost.renderCustomBlock`, the types `CustomBlockContext`, `CustomBlockInstance` and `CustomBlockRenderer`, `CUSTOM_BLOCK_HTML_POLICY`, and the CSS class `fwmd-custom-block`. (#247)
- The `'compact'` value of `ToolbarMode` (`FwmdEditorHost.toolbar`) and the CSS class `is-compact`. (#247)
- From `@fwmd/editor/vscode-api`: the types `CustomBlockRenderRequest`, `CustomBlockRenderResult` and `CustomBlockRenderer`, and the `FwmdApi` members `registerCustomBlockRenderer`, `getActiveWritingSystem`, `onDidChangeActiveWritingSystem`, `getVisibleLiveDocuments`, `onDidChangeVisibleLiveDocuments` and `onDidChangeWritingSystems`. (#247)

**Added**

- Interlinear examples now support the full-interlinear gloss rows (`\lc`, `\wg`, `\wc`, `\ap`, `\wa`, `\am`, `\ms`) in the Rich Text Editor: `\wg` and `\wc` are editable word cells, `\lc` and conditional `\ap` are read-only, hidden ID rows (`\wa`, `\am`, `\ms`, `\sn`) stay hidden and serialize last (unpadded), and edits reset stale IDs and approval per ADR 0004 (including `\ps` edits resetting `\sn`). Added `editWordCell`, `insertWord`, `deleteWord`, `insertMorpheme`, `deleteMorpheme` and `GlossApproval`. (#266)
- `@fwmd/editor/font-check`: the missing-font check and its notice, without ProseMirror. The extension's Markdown preview now uses it, so both say the same thing. (#248)
- `FwmdEditorHost.eol` (optional, and `ParseOptions.eol`): tells the editor a document's line ending before its text has a line break of its own. (#260)
- `FwmdEditorHost.onCommandNotApplied` (optional): called when `toggleWritingSystem` or `exitWritingSystem` cannot run because the keyboard is in an example cell, caption or front matter box. (#263)

**Fixed**

- A list starting with a footnote definition followed by a blank line (`- [^a]: x`, blank line, `- two`) is now read as tight in the editor, matching the preview and Pandoc. (#259)
- Vernacular and non-Latin words in picture captions now follow the same cSpell suppression rule as ordinary text, and an `fwmd` finding in the front matter now marks the **Document settings** toolbar button (with its message in the tooltip). (#250)
- Clicking and typing at a selected interlinear example or raw HTML block standing after a raw HTML block, another interlinear example (grid, `\lc`, or source mode), or a standalone attribute line no longer snaps the caret to the start of the file in Chromium. Clicking directly into an example cell or raw-mode textarea while another block is selected still focuses and edits it on the first click. (#264)
- When something else changes the file while you type (git, another editor, format on save), the caret and a text selection now stay with their text on `setText` and `applyEdits`, so your next letters no longer go into the changed paragraph. The outside change still wins: what you typed in that instant is still dropped. (#275)
- `toggleWritingSystem`, `exitWritingSystem` and `insertGlossExample` now check whether the keyboard is in an example cell, caption or front matter box, like the menus: writing-system commands do nothing there and call `onCommandNotApplied`, and `insertGlossExample` inserts after that block (or at the start of the document from the front matter drawer when there is no front matter). (#263)
- A single-line document opened with `eol: '\r\n'` keeps Windows line endings on the first Enter instead of writing `\n`. (#260)
- Opening a new quick fix menu closes an older one immediately, so a fix from the older menu cannot apply its edit after the host replaces that menu's pending commands. (#246)
- Opening a file, or going to a place in it, no longer selects a block without text (raw HTML, an example, a rule, front matter) that the next letter would replace: the caret goes to the text after it. Footnote definitions do not count as that text, and with no other the caret goes to the end of the file, where typing starts a new paragraph. Going to a word in an example shown as source selects the word in that source box. A letter typed at such a block that you did select, now outlined, does nothing. Pasting over it, and some input methods, emoji pickers and dictation, can still replace it; one Undo brings it back. (#245)
- Text from an input method, begun in a paragraph just made, for example right after Enter on a slow computer, no longer comes twice. (#245)
- Footnotes are now read by the same rules as the preview. A list indented under a note that itself stands in a list item is shown as a list, not as part of the note. (#248)
- With the keyboard in a cell of an interlinear example, a caption or another box inside a block, the toolbar and `Alt+/` acted on the paragraph you had last been in. Now a new table, code block, divider, interlinear example, example group or language section goes after that example (inside its example group, though a new group goes after the group) or after the block with the picture (below the whole table, for a picture in one). Headings, lists, quote, footnotes and text formatting are shown disabled there. A `/` left in the text no longer brings its menu back while you type there. (#249)
- There is one "Language section" entry for each language, by its name, and every menu writes the same thing: `{.v}` or `{.a}` for the document's own two languages and `{lang=...}` for any other. Files you already have are not changed. (#249)
- The actions are now called "Interlinear example" and "Edit Markdown" everywhere. (#249)
- Typing in a cell of an interlinear example, a caption or another box inside a block no longer brings back the formatting menu of the text you had selected before. (#249)
- For hosts that call `buildMenuActions`: `MenuActionContext.inField` is replaced by `fieldBlock`, the position of the block that has the keyboard, and an action there may be `blocked` (list it, but disabled). The `id` of the two role sections is `ins-section-v` and `ins-section-a` even when the language is declared, and no second `ins-section-<tag>` entry is made for it. (#249)

## [0.9.0] - 2026-12-29

**Fixed**

- Hiding another spell checker's findings now works out the analysis language's script from the writing-system data instead of a short list, so Serbian, Georgian, Armenian and other languages not written in Latin letters are no longer treated as Latin. A font declared for the analysis language no longer changes this. (#241)
- Editing an underlined (`===` or `---`) heading no longer splits it in two when it holds HTML, a link or picture title, a picture description or a `{...}` that runs over two lines. (#238)
- The missing-font notice now notices when a language is set on a whole block that already has text. (#238)
- `parseFwmd(..., { positions: false })` keeps empty links, as the default does. (#238)
- A list of fixes left open closes when the text changes in a way that does not show, such as an added blank line, so a fix picked there no longer lands in the wrong place.

**Added**

- A click or tap on an underlined word opens its fixes. You can go on typing: typing, Escape or a click elsewhere closes the list. Dragging, double-clicking and Shift+clicking still select text. (#234)
- In interlinear examples a problem now underlines the word, morpheme, gloss, category or translation line it is about, not the whole example. Hovering shows that cell's problem, and a click, tap, right-click (where switched on) or Ctrl/Cmd+. there offers its fixes. A problem inside a long free translation underlines the whole line. The whole example is still underlined for a problem about it as a whole, or when its source is shown. Underlines now stay with their words while you type in an example; when an edit leaves it unclear where the words went, the whole example is underlined, with no fixes, until the next check. Coloured underlines added with `setDecorations` are still not shown inside examples. (#235)
- A new `FwmdEditorHost.quickFixOnContextMenu` setting, off by default, opens the same list on a right-click of an underlined word; with no fix to offer it says "No suggestions". (#234)
- A new `FwmdEditor.sourceOffsetAtPoint(x, y)` method tells a host where in the Markdown text a point on screen is, without moving the caret. It answers nothing (`null`) off the text and where it cannot be exact. (#236)

## [0.8.0] - 2026-12-25

**Added**

- **Pick…** button in the link box toggled live by `pickerKinds` for `'link'` pickers, validating `guid`/`href`, clearing stale titles or GUIDs, focusing **Apply** after a pick, and guarding against stale picks. (#229)
- Owner-scoped inline decorations via `FwmdEditor.setDecorations(owner, decorations)` and `externalDecorationsPlugin` (plus `externalDecorationsPluginKey`, `setExternalDecorationsMeta`, `sanitizeDecorationColor`, and types `ExternalDecorationsPluginOptions`, `ExternalDecorationsState`, `SetExternalDecorationsPayload`, `ExternalDecoration`, `ExternalDecorationStyle`). Decorations stay mapped per owner across edits and accept validated VS Code `ThemeColor` ids or hex colors. (#231)
- New `@fwmd/editor/vscode-api` additions (`apiVersion` stays `1`): `FwmdApi.setDecorations(uri, owner, ranges)` and `LiveDecorationRange` (plus re-exported `ExternalDecoration` and `ExternalDecorationStyle`). (#231)
- Re-exported `SetLinkOptions` from `@fwmd/editor`. (#229)
- Friendly English language display-name fallback via `Intl.DisplayNames` for unnamed BCP 47 writing-system tags (rejecting `x` private-use subtags) in the writing-system picker, active button, and active writing-system info. (#230)
- Quiet, dismissible missing-font notice (`font-notice.ts`) checking explicitly declared writing-system fonts incrementally on changed ranges when typing. (#232)

**Fixed**

- Adjacent identical links/autolinks (`<http://a><http://a>`) stay separate and empty links/spans (`[](u)`, `[]{.v}`) are preserved as inline atoms on edit. (#178, #228)

## [0.7.0] - 2026-12-25

**Added**

- Slim Google Docs–style controls mode (`controls: 'fewer'`, the default) vs full toolbar and `/` slash menu (`controls: 'more'`). In `'fewer'` mode, the toolbar uses plain labels (**Document settings**, **Edit Markdown**), an **Insert** dropdown, and a narrow-pane overflow toggle (`≤ 680px`); `Alt+/` search and the selection bubble stay active. (#221, #224)
- Shared writing-system dropdown in both the toolbar and selection bubble showing the active language name and keyboard badge, listing Vernacular and Analysis first with their shortcuts, and treating the default language as **Plain**. (#221)
- Floating link preview bubble on a collapsed caret inside a link, showing the destination with **Open** (`Alt+Enter`, routed through `host.onOpenLink` with a safe `window.open` fallback for `https:`, `http:`, `mailto:`, and `silfw:`), **Edit**, and **Remove**. (#224)
- Two-field link editor box (**Text** and **Link**) preserving inline marks and link attributes, keeping Escape focus restoration. (#224)
- Quiet footnotes and attribute chips via ProseMirror decorations: in `'fewer'` mode, footnote references number sequentially with collapsed definition previews (and RTL-safe spacing) and `{...}` attribute chips stay compact until selected; click-to-jump between reference and definition and raw-text hover tooltips work in both modes. (#225)
- New public API additions: `ControlsMode`, `host.controls`, `host.onOpenLink`, `editor.setControls(controls)`, `AvailableWritingSystem.keyboard`, and `ParseOptions`. `isShortcut` takes an optional list of actions to match. (#202, #221, #223, #224)

**Changed**

- Link and image addresses are kept as written when editing or saving instead of being normalized or re-encoded. (#223)
- Hover Markdown rendering now uses `markdown-it` (`html: false`, `linkify: false`, `breaks: true`) and HTML sanitization uses `DOMPurify` behind the existing `renderHoverContent`, `sanitizeHtmlToFragment`, and `renderSanitizedHtml` APIs. Adjacent `-` and `*` bullets follow CommonMark and render as separate `<ul>` lists. (part of #208, #212)
- Floating overlays use `@floating-ui/dom`, and toolbar controls are declared from a single model. (#216)
- Source position mapping builds directly from `markdown-it-fwmd`'s `trackPositions()` segments instead of the removed `BlockAligner` lexer, and diagnostic marks place and filter per block in O((M + B) log M) for faster editing in large files. (#211, #220)
- Owning `{...}` attribute lines live directly on ProseMirror block nodes, and `serializeFwmd` runs one canonical write with targeted fallback instead of a 6-way retry loop. (#213, #217)
- Office clipboard scraping is separated into `paste-office.ts` and unsafe `extraAttrs` (internal `data-*`, active HTML attributes, control characters) are stripped from cross-window pastes while same-window copies are kept. (#215)

**Fixed**

- In a code block, formatting keys that do nothing there (such as `Ctrl+Alt+V`, `Ctrl+B`, or `Ctrl+K`) no longer light up a toolbar button, underline the line, or insert plain text; `Ctrl+]`/`Ctrl+[` outside a list and non-editor keys still reach the host. `selectDefaultLanguage` is also guarded inside code blocks. (#177, #202, #224)
- On a German keyboard, `Ctrl+ö` and `Ctrl+ß` are no longer taken for `` Ctrl+` `` (inline code) and `Ctrl+[` (outdent). (#177, #202)
- Copying a footnote from one editor window and pasting it into another keeps it as a footnote instead of plain text and a code block, renaming colliding labels to the next free label (such as `2` or `a-2`) for both definition and reference. (#165, #206)
- Kept lists separated by a link reference definition stay intact, rewritten kept blocks preserve inner definitions, nested list divs close after a blank line, and two lists stay apart when non-code marked text becomes whitespace. (#210, #213)
- Fixed `list_item` owning-line write-back, `.v`/`.a` decorations on headings, tables, and code blocks, and `OffsetRun` shifts. (#217)
- Reused `sanitizeFwmdLinkHref` across schema, link clicks, and the link box so `silfw:` links without control characters remain allowed everywhere, and fixed narrow-toolbar `[hidden]` visibility. (#224)

## 0.6.0 - 2026-12-24

**Changed keys**

- **Vernacular is now Ctrl+Alt+V** (⌘+Alt+V on macOS). Ctrl+Shift+V was its key and is now left to the browser, which pastes without formatting on Windows and Linux.

**Changed API**

- `serializeBlock`'s third argument is `'needed' | 'all'` (which letters beside emphasis are written as character references), where it was a boolean, and a fourth, `taken`, names the list markers of the neighboring blocks.

**New**

- `isShortcut(event)` says whether a key is one of the editor's shortcuts, for a host that keeps them from its own bindings. (#170)
- Google Docs keys: Ctrl+Alt+A analysis (Ctrl+Shift+A still works), Ctrl+K link, Ctrl+Shift+7 numbered list (Ctrl+Shift+9 still works), Ctrl+] and Ctrl+[ indent and outdent a list item, Ctrl+Alt+5 and 6 headings, Ctrl+\ clear formatting (also in menu search), Alt+Shift+5 strikethrough (not on macOS).
- A gloss copied to another program is a table with the words aligned over their glosses, not its source. As plain text it is aligned with spaces, lists keep their markers and a table row is one line. Copying and pasting within the editor is unchanged. (#165)
- Pasting from Word, Excel, Google Docs or Confluence keeps more of what you copied:
  - Word lists arrive as lists, merged table cells leave empty cells so that columns stay in place, and superscripts and subscripts are written as `^2^` and `~2~`.
  - Bold, italic and strikethrough are kept, and the text is no longer all bold.
  - A picture that cannot be pasted leaves "(picture not pasted)" in its place, and hidden text is left out.
  - A language mark is kept only when it is one of the document's or the host's writing systems.

**Changed**

- The text sits in a centred page column about 750 px wide, with more room around headings. A wide table scrolls by itself instead of widening the whole page. A host can set `--fwmd-page-width` to change the width.
- A copy of the whole document leaves the metadata block out, so other programs never get it and another document never gets a second one. Cutting or pasting over everything keeps the document's metadata block. Selected by itself, the block is still copied. (#189)

**Fixed**

- Ctrl+Alt shortcuts work on keyboard layouts that are not Latin, such as Cyrillic and Greek. A character typed with AltGr is not taken as a shortcut.
- No space is added beside bold, italic or struck text that starts or ends with an emoji or punctuation, in text, table cells and picture captions. Where needed, the letter next to it is saved as a character code. (#169, #182)
- Bolding or italicizing part of a word next to a hyphen no longer splits a letter in the saved file.
- Numbered lists stay as they look: a list that starts again, a second list right after another, or a list between two numbered lists is not joined to its neighbor. It may be saved with `)` instead of `.`, or `*` instead of `-`. (#169)
- A paragraph that starts `a.`, `i)`, `(a)` or `(1)` is saved with a backslash, so that Pandoc shows a paragraph, not a list.
- Editing a line keeps the style of a code span that another follows, and the class of a `::: .name` block.
- A `:::` closing line no longer ends the wrong div after certain lists, so the text after it keeps its language. (#144, #155)
- A paragraph with very many unclosed links no longer takes a very long time to check. (#188)

## 0.5.2 - 2026-12-24

- A click, double click or drag in a link in the text places the cursor or selects, and no longer opens the link. Ctrl+click (⌘+click on macOS) opens it. (#184)
- Setting a link to an address with a letter such as é, a space, a bracket or `%` no longer warns that the paragraph could not be written exactly as shown. (#185)
- An address put in as its own link, with a space, `<` or a code such as `%C3%A9` in it, is saved so that it stays that link, with the same text.

## 0.5.1 - 2026-12-23

- Text with an escaped brace before a `{...}` block, such as `a \{.v}{.v}`, no longer hangs the editor or uses up its memory. (#172)
- A letter that your font keeps at the Private Use Area code U+E000 stays that letter. It was shown and saved as `{`. (#173)
- When you edit a line, a `{` that you wrote as `\{` keeps its backslash where it is needed. Before, the backslash could be dropped and the text in the braces disappeared from view. (#174)

## 0.5.0 - 2026-12-23

**Breaking**

- An edited block is written by `prosemirror-markdown` with the FieldWorks additions, so its Markdown style may change: a wrapped paragraph becomes one line, list numbers run 1, 2, 3, indented code gets fences, reference-style links become direct links. Blocks you did not edit keep their bytes.
- `RewrittenBlock` has only `type`, `line`, `from`, `to`, `before` and `after` (`removed` and `inexact` are gone). `onRewrite` is called only for a block whose text cannot say what the view shows.
- The **Current** view, the built-in full-document **Source** box and the mode switch are gone, with no replacement API. Removed: `EditorMode`, `host.mode`, `host.onModeChange`, `editor.getMode`, `editor.setMode`, the exports `highlightFwmd`, `highlightYaml`, `highlightGlossBody`, `createHighlightedTextarea`, the current-source plugin and `syncToolbarOnView`, and the `--fwmd-syn-*` tokens. The raw boxes of a gloss and of the front matter are plain text boxes.
- `Source` shows only when the host supplies `onRequestNativeSource`, which opens the host's own text editor. The message for a file that cannot be read offers **Open source** through the same callback.
- Removed exports that nothing used and the README did not name: `getMetaDefaults`, `openMenuSearchOnView`, `setFormatRowOpenOnView` (use `editor.openMenuSearch()` and `editor.setFormatRowOpen()`), `toolbarPlugin`, `toolbarPluginKey`, `ToolbarPluginOptions`, `bubbleMenuPlugin`, `bubbleMenuPluginKey`, `BubbleMenuPluginOptions`, `openLinkPopover`, `LinkPopoverHandle`, `triggerQuickFixOnView`, `exampleNumbersPluginKey`, `activeSpanInfoEquals` and `getWsResolverFromState`.

**New**

- `editor.scrollToSource(offset)` scrolls to a place in the text and leaves the caret (#151).
- `@fwmd/editor/text-change` exports `computeMinimalChanges`, the smallest surrogate-safe change from one text to another.

**Editing**

- A caret in a gloss cell, picture caption or source box stays there when the frame loses the keyboard and gets it back: `getViewState` reports it and `editor.focus()` returns to it (#151).
- `revealRange` into the front matter opens its box and puts the caret there, where it selected the whole block and typing replaced it (#153).
- Taking a paragraph out of a quote no longer deletes a link definition written in the quote, and deleting an alert's text and typing anew keeps `[!NOTE]` (#55).

**Languages and HTML**

- Writing-system settings apply as `markdown-it-fwmd` 0.6.0 matches them: `ta-Taml` and `ta-IN` can use those given for `ta` (#59).
- Without `DOMParser`, `sanitizeHtmlToFragment` and `renderSanitizedHtml` show the HTML as text; the second HTML parser is gone.

## 0.4.0 - 2026-12-23

**Changes to how files are read**

- A `{lang=fr}` line now marks the block below it, as Pandoc reads it. A line under a list or table no longer marks it, and attributes at the end of a paragraph, list item or cell no longer mark it: write `[text]{lang=fr}`. Those show as a small dimmed piece, saved as written (#73).

**New**

- Footnotes: **Insert footnote** in the `/` menu or Menus; footnotes are kept and edited as written (#119).
- `@fwmd/editor/vscode-api` holds the types of the VS Code extension's API; `@types/vscode` is an optional peer dependency (#48).
- Quoted attribute values are read and written (#52).

**Languages and attributes**

- Dragging, copying and `**`, `*` or `~~` around a word now usually keep its language (#79).
- A language you set, change or remove on a word shows at once (#78).
- A `{...}` line follows its block when you move, copy, split or delete it (#97).

**Editing and pasting**

- Editing no longer makes the file say something else than the view shows: lists, headings, code blocks, table cells, footnotes and divs (#67, #98).
- Copying and pasting keep glosses, raw HTML, front matter, code blocks and FieldWorks (`silfw:`) links, also into table cells (#110, #111, #130).
- A picked or typed gloss keeps its words apart with a period, and `-` or `=` typed in a morpheme cell divides it (#112).
- Gloss cells keep the caret and typed text when the window loses and regains the focus (#112, #117).
- A ```` ```gloss ```` block is shown, edited and saved as a gloss (#104).
- Diagnostics, hovers, quick fixes, underlines and reveals stay on the right words, and a file just opened takes typing (#64, #80, #83, #87, #90, #93, #135).
- Spelling marks no longer cover a whole HTML block or the front matter (#61).
- Switching to **Source** and back keeps CRLF line endings (#136).
- **Current** mode opens at the matching place, a click opens the clicked block, and it shows the file as it will open again (#117, #123, #126).

**For hosts**

- A gloss or morpheme picker is told the recorded sense (`currentGuid`) and `exampleLang`. `host.pickerKinds` and `setPickerKinds` hide the button for kinds with no picker; `host.onPickNotApplied` reports a late pick that was not written (#113).

**Known to be open, and coming**

- Some edits still lose a language, for example text joined to a code block (#79).
- **Current** mode and the built-in **Source** box will be removed in the next version. A host then supplies its own text editor for Source (`host.onRequestNativeSource`).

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
