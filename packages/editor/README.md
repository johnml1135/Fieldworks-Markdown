# @fwmd/editor

Host-agnostic ProseMirror WYSIWYG editor for **FieldWorks Markdown (FWMD)** — designed for embedding in VS Code webviews, Motif, Vern, Paratext 10, and web apps with zero `vscode`, `node:*`, or `react` runtime dependencies.

![Rich Text Editor showing dual fonts, fenced divs, and FLEx interlinear gloss](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-rich-light.png)

*Dual fonts, quiet accent-bar fenced divs, and a wrapping FLEx-style interlinear gloss.*

## Install

```sh
npm install @fwmd/editor
```

## Entrypoints

| Import | Contents |
|---|---|
| `@fwmd/editor` | `createFwmdEditor`, `createFwmdEditorState`, `renderSanitizedHtml`, `sanitizeHtmlToFragment`, `renderHoverContent`, `HOVER_HTML_POLICY`, gloss helpers (including `editWordCell`, `insertWord`, `deleteWord`, `insertMorpheme`, `deleteMorpheme`, `GlossApproval`), ProseMirror commands, and slash/menu-search controllers |
| `@fwmd/editor/core` | Headless schema, parser, serializer, and mapping helpers (`fwmdSchema`, `parseFwmd`, `serializeFwmd`, `SourceMap`, `LineIndex`, `extractFwmdAttrs`) — no ProseMirror view or DOM toolbar |
| `@fwmd/editor/font-check` | Missing-font check and notice helpers without ProseMirror |
| `@fwmd/editor/vscode-api` | Types only: `FwmdApi` (`apiVersion: 2`) and the other types of the VS Code extension `johnml1135.fwmd`'s API, for extensions that use it (`import type`). Needs `@types/vscode`, an optional peer dependency |
| `@fwmd/editor/style.css` | Complete editor, toolbar, FLEx gloss grid, and `@container` responsive styles |

## Quick start

```ts
import '@fwmd/editor/style.css';
import { createFwmdEditor } from '@fwmd/editor';

const editor = createFwmdEditor(containerElement, markdownText, {
  editable: true,
  toolbar: 'full', // 'full' | 'none'
  controls: 'fewer', // 'fewer' (slim default, `/` off) | 'more' (full toolbar + `/`)
  ignoreDiagnosticSourcesInVernacular: ['cSpell'],
  onOpenLink(href) {
    openExternal(href);
  },
  onChange({ text, changes, version }) {
    hostSave(text, changes, version);
  },
  onActiveWritingSystemChange(info) {
    updateStatusBar(info);
  },
});
```

## `FwmdEditorHost` & `FwmdEditor`

`createFwmdEditor(container, initialText, host)` mounts into any `HTMLElement` and communicates solely through the `FwmdEditorHost` callbacks:

- **Document lifecycle:** `onChange(event)`, `onReady(editor)`, `onError(err)`, and `onRewrite(block)` (see below).
- **Controls & writing-system dropdown:** `controls` (`'fewer'`, the default slim Google Docs–style toolbar with `/` off, or `'more'` for the full `Aa` row, V/A/Plain buttons, and `/` slash menu). Toolbar and selection bubble share a writing-system dropdown showing the active language name (falling back to `Intl.DisplayNames` for unnamed BCP 47 tags) and keyboard badge, listing Vernacular and Analysis first and treating the default language as **Plain**. A quiet, dismissible missing-font notice flags explicitly declared writing-system fonts that are not installed.
- **Links:** `onOpenLink(href)` handles opening a link from the floating link preview bubble or `Alt+Enter` (falls back to safe `window.open` for `https:`, `http:`, `mailto:`, and `silfw:`).
- **Source:** `onRequestNativeSource()` opens the file in your own text editor. When you supply it, the toolbar (**Edit Markdown**) and `Alt+/` offer it, and so does the built-in message for a file that cannot be read. The editor has no source view of its own.
- **Writing systems:** `writingSystems` (`Record<string, WritingSystemOverride>`) and `onActiveWritingSystemChange(info)`.
- **Diagnostics, hover & quick fixes:** `getHover(mdOffset)`, `onHoverCommand(commandUri)`, `getCodeActions(mdFrom, mdTo)`, and `ignoreDiagnosticSourcesInVernacular`.
- **Host pickers:** `openPicker(req)` (`'link' | 'morpheme' | 'gloss' | 'picture'`). When `'link'` is in `pickerKinds`, the link box shows a **Pick…** button that writes `{guid=...}` and clears stale titles or GUIDs. A `PickerResult` from a `'gloss'` or `'morpheme'` pick may carry `guid`, the picked sense's GUID (`8-4-4-4-12` hex); the editor writes it to that morpheme's optional `\sn` tier (creating the tier, `*` for the others, if the gloss had none). A missing or malformed `guid` writes `*`. Return `text`, `gloss` and `pos` as the dictionary has them; the editor writes them.
- **Line endings & blocked commands:** optional `eol` (`'\n' | '\r\n'`, also on `ParseOptions`) tells the editor a document's line ending before its text has a line break; optional `onCommandNotApplied(message)` is called when `toggleWritingSystem` or `exitWritingSystem` cannot run because focus is in an example cell, caption, or front matter box.
- **Full-interlinear gloss rows:** supports `\lc`, `\wg`, `\wc`, `\ap`, `\wa`, `\am`, and `\ms` alongside the core tiers (`\wg`/`\wc` editable word cells, `\lc` and conditional `\ap` read-only, hidden ID rows `\wa`/`\am`/`\ms`/`\sn` serialized last and unpadded, edits reset stale IDs and approval per ADR 0004).
- **Picker requests:** for a morpheme or gloss, `currentGuid` is the sense `\sn` records and `exampleLang` the language of the example's `\mb` (or `\tx`) line. `host.pickerKinds` and `setPickerKinds(kinds)` say which kinds have a picker, so the others show no button. `openPicker` may take as long as the user needs; if the morpheme changed meanwhile, nothing is written and `host.onPickNotApplied(message)` is called.
- **Words in a gloss cell:** a picked, typed or pasted value stays one word or morpheme. Its words are joined with a period (`some people` is written `some.people`, `mother-in-law` is `mother.in.law`); the word line keeps its hyphens. A `-` or `=` typed or pasted into a morpheme cell divides the morpheme; the new columns appear when you leave the cell. From a picker, `text` always stays one morpheme (spec R-L2-13).

The returned `FwmdEditor` handle exposes:

- `getText()`, `setText(text)`, `applyEdits(edits)`, `revealRange(mdFrom, mdTo?, { focus })`, `scrollToSource(mdOffset)`, `getViewState()`, `setCaretAtPoint(x, y)`
- `setEditable(editable)`, `setControls(controls)`
- `setWritingSystems(ws)`, `setIgnoreDiagnosticSourcesInVernacular(sources)`, `setDiagnostics(diagnostics, version?)`, `setDecorations(owner, decorations)`
- `getActiveWritingSystem()`, `toggleWritingSystem(opts)`, `exitWritingSystem()`, `insertGlossExample()`
- `openMenuSearch()`, `setFormatRowOpen(open)`, `focus()`, `destroy()`

## Links, copy and paste

- A click in a link places the cursor and opens a floating preview bubble (**Open**, **Edit**, **Remove**). **`Alt+Enter`** or **Ctrl+click** (⌘+click on macOS) opens `https:`, `http:`, `mailto:`, and `silfw:` links; the link box edits both **Text** and **Link** and keeps addresses as written when saving.
- Footnotes render quietly with sequential numbers, click-to-jump between reference and definition, and collapsed definition previews. `{...}` attribute blocks collapse into quiet chips in `'fewer'` mode until selected.
- Paste from Word, Excel, Google Docs and Confluence keeps headings, lists, tables, bold, italic and links. A picture held in the other program's own files becomes "(picture not pasted)". Underlining, colours, highlighting and hidden text are dropped, unsafe extra attributes from other windows are stripped, and a language mark is kept only for the document's or host's writing systems.
- Copy puts a gloss on the clipboard as a table of aligned words, which this editor reads back as the same gloss, and as aligned plain text. Footnotes copied between editor windows stay footnotes (colliding labels are renamed automatically). A copy of the whole document leaves the metadata block behind.
- Find is the host's: in VS Code the extension turns on the webview's find box.

## How an edit is saved

A block you have not edited keeps its bytes. A block you edit is written again from what the view shows, by [`prosemirror-markdown`](https://github.com/ProseMirror/prosemirror-markdown) with the FieldWorks additions, so its Markdown style may change while its meaning stays:

- a paragraph wrapped over several lines becomes one line;
- list markers and numbers are written one way (a list numbered `1. 1. 1.` is numbered `1. 2. 3.`);
- an indented code block is written with fences;
- table padding, reference-style links (`[a][d]` becomes `[a](/url)`; the definition stays) and `_emphasis_` markers are written plainly;
- where emphasis would not open or close, the letter beside its marker is written as a character reference (`&#97;**$x** b`).

What the writer wrote is read back once. If it does not say what the view shows, the text is still saved and the host's `onRewrite` names the block; one undo brings the earlier bytes back.

## Sanitization & hover rendering

Hosts supplying HTML hovers should pass untrusted fragments through the built-in sanitizer helpers:

- `renderSanitizedHtml(target, html, policy)` / `sanitizeHtmlToFragment(doc, html, policy)`
- `HOVER_HTML_POLICY` / `renderHoverContent(doc, hover, onCommand)` — renders hover Markdown with `markdown-it` and sanitizes HTML via `DOMPurify` (including morphological parse tables and `command:` action links) into a `DocumentFragment`

![Link preview bubble and quiet footnote preview](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-link-bubble.png)

![Dark mode Rich Text Editor with morphological parse hover](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-dark-hover.png)

*Dark theme (`body.vscode-dark` or `.fwmd-theme-dark`) with a sanitized HTML parse table hover.*

## Keyboard menus & responsive layout

- **Google Docs keys:** `Mod+Alt+V` vernacular, `Mod+Alt+A` analysis, `Mod+K` link, `Mod+Alt+0` to `6` paragraph and headings, `Mod+Shift+7` and `8` lists, `Mod+]` and `Mod+[` indent and outdent, `Mod+\` clear formatting, `Alt+Shift+5` strikethrough (not macOS). A host page that has keys of its own should not also act on a `keydown` with `Ctrl`, `⌘` or `Alt` whose `defaultPrevented` is set, unless the editor marked it `fwmdUnused`.
- **`Alt+/` menu search & `/` slash menu:** `Alt+/` opens searchable keyboard access to formatting, writing systems, tables, and glosses; `/` opens an inline block/linguistics insert menu when `controls` is `'more'`.
- **Responsive `@container` layout:** Narrow host containers (under `440px`) automatically switch to a compact top bar, horizontal gloss legend, and horizontally scrollable tables.

![Alt+/ menu action search](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-menu-search.png)

![Compact responsive layout at 390px](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-compact-responsive.png)

A table cell holds only text. A block pasted, dropped or inserted into one, such as a gloss, a list or raw HTML, becomes its text there.

## Theming

All colors and typography inherit `--vscode-*` variables when hosted in VS Code and fall back to neutral light defaults. Override `--fwmd-bg`, `--fwmd-fg`, `--fwmd-muted`, `--fwmd-border`, `--fwmd-surface`, `--fwmd-surface-alt`, `--fwmd-accent`, `--fwmd-ws-fg`, `--fwmd-font-sans`, or `--fwmd-font-mono` in host CSS to match your application's palette.
