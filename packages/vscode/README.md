# FieldWorks Markdown for VS Code

Standalone VS Code extension (`johnml1135.fwmd`) for viewing and editing **FieldWorks Markdown** (`.fw.md` / `fwmd: 1`) files, with zero required dependencies and optional integration for companion extensions such as **Vern** and **Motif**.

![Rich Text Editor in Light Modern with dual fonts, fenced divs, and FLEx interlinear gloss](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-rich-light.png)

*Rich Text Editor: dual fonts across Tamil, Sena, and RTL Arabic, quiet accent-bar fenced divs (`TITLE`, `DESCRIPTION`, `DISCUSSION`), and a wrapping FLEx-style interlinear gloss.*

## Quick start & file associations

- **`*.fw.md` files** open automatically in the **FieldWorks Markdown Editor** (`fwmd.liveEditor`, default priority).
- **Plain `*.md` files** stay in VS Code's standard text editor by default. To edit any Markdown file in the Rich Text Editor, run `Ctrl+Shift+P` → **`Edit file with Rich Text Editor`** (or use the editor title icon, or **Reopen With → FieldWorks Markdown Rich Text Editor**).
- **Markdown Preview:** VS Code's built-in Markdown preview renders dual fonts, RTL/BiDi isolation, aligned `{.gloss}` tables, example numbering, and cross-references whenever a document declares `fwmd: 1` in front matter (ordinary `.md` files are untouched).

## Rich Text Editor features

- **Rich editing:** True WYSIWYG editing with dual fonts, RTL isolation, inline `fwmd.*` diagnostics, and per-block verbatim Markdown round-tripping.
- **Slim toolbar & writing-system dropdown:** Defaults to a quiet Google Docs–style toolbar (`fwmd.controls`: `"fewer"`) with **Insert**, **Document settings**, **Edit Markdown**, and an overflow menu in narrow panes (`≤ 680px`). Both the toolbar and selection bubble share one writing-system dropdown showing the active language name (falling back to friendly language names for unnamed BCP 47 tags) and keyboard badge, with Vernacular and Analysis first (and their shortcuts) and the default language listed as **Plain**. Set `fwmd.controls` to `"more"` for the full `Aa` formatting row, `V`/`A`/`Plain` buttons, and the `/` slash menu.
- **Missing-font notice:** Both Markdown Preview and the Rich Text Editor show a quiet, dismissible notice when an explicitly declared writing-system font is not installed.
- **Source in VS Code's text editor:** The toolbar's **Edit Markdown** button opens the file in VS Code's own text editor (also on the title bar, or **`FieldWorks Markdown: Open as Plain Text`**).
- **FLEx-style interlinear glosses (`{.gloss}`):** Interactive wrapping morpheme/word grid for `\tx`, `\mb`, `\ge`, `\ps`, `\sn` (sense GUIDs, not displayed), `\ft`, `\lt`, and `\nt` tiers, with automatic alignment checking.
- **Quiet footnotes & attribute chips:** In `"fewer"` mode, footnote references number sequentially with collapsed definition previews and `{...}` attribute blocks collapse into quiet chips until clicked or selected; click-to-jump between footnote reference and definition and raw-text hover tooltips work in both modes.
- **Keyboard-first commands (`Alt+/`):** Press `Alt+/` anywhere in the editor for Google Docs–style menu search across formatting, writing systems, tables, and glosses; with `fwmd.controls` set to `"more"`, typing `/` at the start of a line or after space opens the slash insert menu.
- **Formatting & metadata:** Selection bubble bar, collapsible YAML **Document settings** front-matter drawer, and quiet accent-bar fenced divs (`::: {lang=...}`, `::: {.example}`).
- **Vern & companion integration:** Renders sanitized HTML morphological parse tables on hover (`markdown-it` + `DOMPurify`), surfaces code-action quick fixes, and adapts cleanly to split panes and narrow viewports.
- **Off-thread diagnostics & grammar:** Worker-thread checking reports all `fwmd.*` errors and warnings without blocking typing, alongside a TextMate grammar injection into `text.html.markdown`.
- **Large-file guard:** Files larger than `fwmd.maxRichEditorFileSizeKB` (default `2048` KB; set `0` to disable) prompt to open as plain text first.

![Link preview bubble and quiet footnote preview](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-link-bubble.png)

*Placing the cursor inside a link opens a preview bubble (**Open**, **Edit**, **Remove**); footnotes show sequential numbers and compact definition previews.*

![Dark mode Rich Text Editor with Vern morphological parse hover](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-dark-hover.png)

*Dark Modern theme with a Vern Tamil morphological parse hover table.*

![Alt+/ menu action search](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-menu-search.png)

*`Alt+/` menu action search filtering formatting, writing systems, glosses, and view actions.*

![Compact responsive layout in a narrow 390px pane](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-compact-responsive.png)

*Responsive `@container` layout for split panes and narrow viewports (390px).*

## Links, find, copy and paste

- **Links:** a click in a link places the cursor and opens a preview bubble with the address plus **Open**, **Edit**, and **Remove**. Press **`Alt+Enter`** or **Ctrl+click** (⌘+click on macOS) to open `https:`, `http:`, `mailto:`, or `silfw:` links; the link box edits both **Text** and **Link** and keeps addresses as written when saving. In the preview a plain click opens a link.
- **Find:** `Ctrl+F` (⌘F) opens VS Code's find box.
- **Paste from Word, Excel, Google Docs or Confluence:** headings, lists, tables, bold, italic and links are kept. Superscripts and subscripts are written as `^2^` and `~2~`.
- **Copy to Word or Google Docs:** a gloss arrives as a table with each word over its gloss. Pasted back into this editor, it is the same gloss. Footnotes copied from one editor window to another stay footnotes (colliding labels are renamed automatically). We have tried Office copy/paste with LibreOffice Writer, not yet with Word or Google Docs themselves.

What the clipboard does not keep:

- A picture that the other program holds in its own files cannot be pasted. "(picture not pasted)" marks its place.
- Underlining, colours and highlighting are dropped, and hidden text is left out.
- A language mark is kept only for your document's writing systems.
- A table cell holds only text. A gloss or list pasted into one becomes its text.
- A copy of the whole document leaves the metadata block behind.

## Commands

| Command ID | Title | Where |
|---|---|---|
| `fwmd.openLive` | **Edit file with Rich Text Editor** | Command Palette, editor title bar |
| `fwmd.openText` | **FieldWorks Markdown: Open as Plain Text** | Command Palette, editor title bar, status bar |
| `fwmd.toggleVernacular` | **FieldWorks Markdown: Toggle Vernacular Span** | Command Palette (`Mod+Alt+V` in editor) |
| `fwmd.toggleAnalysis` | **FieldWorks Markdown: Toggle Analysis Span** | Command Palette (`Mod+Alt+A` or `Mod+Shift+A` in editor) |
| `fwmd.exitSpan` | **FieldWorks Markdown: Exit Writing-System Span** | Command Palette (`Mod+Shift+Space` or `Esc` in editor) |
| `fwmd.insertGloss` | **FieldWorks Markdown: Insert Interlinear Example** | Command Palette (`Mod+Shift+G` in editor) |

## Keys in the Rich Text Editor

They follow Google Docs. `Mod` is `Ctrl`, or `⌘` on macOS. A key the editor uses is not also given to VS Code, so `Ctrl+B` no longer opens or closes the side bar while you type there.

| Key | Does |
|---|---|
| `Mod+B`, `Mod+I` | Bold, italic |
| `Alt+Shift+5` (not macOS), `Mod+Shift+X` | Strikethrough |
| `` Mod+` `` | Inline code |
| `Mod+\` | Clear bold, italic, strikethrough and code |
| `Mod+K` | Link (two-field **Text** and **Link** box) |
| `Alt+Enter` or `Ctrl+click` (⌘+click) on a link | Open it |
| `Mod+F` | Find |
| `Mod+Alt+0` to `Mod+Alt+6` | Paragraph, headings 1 to 6 |
| `Mod+Shift+7` (or `9`), `Mod+Shift+8` | Numbered list, bullet list |
| `Tab` or `Mod+]`, `Shift+Tab` or `Mod+[` | Indent, outdent a list item |
| `Mod+Alt+V` | Vernacular span |
| `Mod+Alt+A`, `Mod+Shift+A` | Analysis span |
| `Ctrl+Shift+V` (Windows and Linux) | Paste without formatting |
| `Mod+Shift+G` | Insert interlinear example |
| `Alt+/`, `/` | Menu search, insert menu (when `fwmd.controls` is `"more"`) |

**Vernacular was `Mod+Shift+V`.** That key now pastes without formatting. On macOS, paste without formatting is not available yet.

On some keyboard layouts `Ctrl+Alt` with a letter types a character, and then it types it. Polish and US-International users have `Ctrl+Shift+A` for Analysis. Where `AltGr+V` types a character, use the toolbar or `Alt+/` for Vernacular, or give `FieldWorks Markdown: Toggle Vernacular Span` a key of your own.

## Settings

| Setting | Default | Description |
|---|---|---|
| `fwmd.controls` | `"fewer"` | Formatting controls in the Rich Text Editor: `"fewer"` shows the slim Google Docs–style toolbar (selection bubble and `Alt+/` on, `/` slash menu off); `"more"` shows the full `Aa` formatting row, `V`/`A`/`Plain` buttons, and `/` slash menu. |
| `fwmd.fontSizeScales` | `{}` | Font size scale multipliers keyed by BCP 47 language tag for the Rich Text Editor (for example, `{ "ar": 1.25 }`). |
| `fwmd.ignoreSpellcheckSourcesInVernacular` | `["cSpell"]` | Diagnostic sources (such as `cSpell`) to hide on vernacular, gloss, front-matter, and non-analysis-script spans in the Rich Text Editor so English spellcheckers do not underline vernacular words. |
| `fwmd.maxRichEditorFileSizeKB` | `2048` | Maximum file size in KB to open directly in the Rich Text Editor. Above this limit, the editor prompts you to open the file as plain text first (set to `0` to disable). |

## Companion extension API (`FwmdApi` v1)

Activate `johnml1135.fwmd` via `vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')?.activate()` to plug into `FwmdApi` (`apiVersion: 1`):

The types are in [`@fwmd/editor`](https://www.npmjs.com/package/@fwmd/editor), from 0.4.0, as a types-only entry that needs `@types/vscode`:

```ts
import type { FwmdApi } from '@fwmd/editor/vscode-api';
```

- **Preview & detection:** `extendMarkdownIt(md)`, `hasFwmdMarker(text)`
- **Writing systems:** `registerWritingSystems(provider)`, `onDidChangeWritingSystems`
- **Pickers & custom fenced blocks:** `registerPicker(kind, provider)` (`'link' | 'morpheme' | 'gloss' | 'picture'`), `registerCustomBlockRenderer(language, renderer)`. When a `'link'` picker is registered, the link box shows a **Pick…** button that writes `{guid=...}` and clears stale titles or GUIDs. For `'gloss'` and `'morpheme'` providers, return the picked sense's GUID as `guid` (`8-4-4-4-12` hex) and the editor records it in the gloss's `\sn` tier; without a valid `guid` it writes `*`. Return `text`, `gloss` and `pos` as the dictionary has them (`some people`, `mother-in-law`); the editor writes them as `some.people` and `mother.in.law`. A Writer divides a morpheme by typing `-` or `=` in its cell. A request carries `currentGuid` (the sense already recorded) and `exampleLang` (the language of the example's text). The button shows only while a provider is registered, and there is no time limit: a pick for a morpheme that changed meanwhile is not written, and the Writer is told.
- **Decorations:** `setDecorations(uri, owner, ranges)` paints owner-scoped inline underlines and boxes (`LiveDecorationRange`) in any Rich Text Editor showing `uri`. Each call replaces only `owner`'s decorations (pass `[]` to clear; auto-cleared on document close), accepts validated VS Code `ThemeColor` ids or CSS hex colors, and keeps ranges mapped across edits.
- **Live editor state:** `getActiveWritingSystem()`, `onDidChangeActiveWritingSystem`, `getVisibleLiveDocuments()`, `onDidChangeVisibleLiveDocuments`
- **Live editors:** `getActiveLiveEditor()`, `visibleLiveEditors`, `revealRange(uri, range, options?)` and their change events (below)

### Following the Rich Text Editor

In the Rich Text Editor `vscode.window.activeTextEditor` is undefined. `FwmdApi` gives the same facts as a `LiveEditor`, an immutable snapshot with `document`, `documentVersion`, `selection` (`active` is the caret), `visibleRanges` and `viewColumn`:

```ts
const api = await vscode.extensions.getExtension<FwmdApi>('johnml1135.fwmd')!.activate();
context.subscriptions.push(
  api.onDidChangeActiveLiveEditor((editor) => check(editor)),
  api.onDidChangeLiveEditorSelection((editor) => markAtCaret(editor)),
  api.onDidChangeLiveEditorVisibleRanges((editor) => checkFirst(editor.document, editor.visibleRanges)),
);
await api.revealRange(uri, range, { preserveFocus: true }); // selects and scrolls; false if no Rich editor shows the file
```

- Positions fit the text of `document` at `documentVersion`. Typing reaches the document about 250 ms after a pause, and at most half a second late while you go on typing, so a caret on newer text is sent once that text is there. After another edit, `getActiveLiveEditor()` returns positions moved along with it.
- The active editor follows `vscode.window.activeTextEditor`: it stays active while focus is in the Side Bar or Panel, and is `undefined` once another editor tab takes over.
- `visibleLiveEditors` has one entry per visible panel, so a document shown twice appears twice. Selection and visible-range events also fire for visible editors that are not active. `onDidChangeVisibleLiveEditors` fires only when the set of editors changes.
- A panel appears once its editor has loaded. `visibleRanges` covers whole blocks.
- To narrow or widen the API at run time, test for the member (`'revealRange' in api`); `apiVersion` stays 1.

**Code actions.** The Rich editor's quick fixes (`Ctrl+.`) show every enabled action your `CodeActionProvider` returns that has an edit, a command or both. An edit reaches the document before the command runs, and a failing command shows its error.

**Context menu.** Contribute to `webview/context`. The right-clicked position is published as the selection before your command runs:

```json
"contributes": {
  "menus": {
    "webview/context": [
      {
        "command": "vern.showAnalysis",
        "when": "webviewId =~ /^fwmd\\.liveEditor/ && webviewSection == 'fwmdEditor'"
      }
    ]
  }
}
```

The command reads the word from `api.getActiveLiveEditor()`. A picker provider that throws has its message shown to the Writer; return `null` for a cancelled pick.

### What other extensions may rely on

Vern builds on these names. `test/public-names.test.mjs` fails when one is renamed or removed.

- The extension id `johnml1135.fwmd`, and the editor ids `fwmd.liveEditor` and `fwmd.liveEditorMarkdown`.
- The `webview/context` keys `webviewId` (the editor id) and `webviewSection == 'fwmdEditor'`.
- The front matter marker `fwmd: 1`.
- Every type and member in `@fwmd/editor/vscode-api`: `FwmdApi` (`apiVersion: 1`), the live editor snapshot, and what pickers, custom block renderers and writing-system providers take and return.
- The exports of `markdown-it-fwmd`, `markdown-it-fwmd/ws` and `markdown-it-fwmd/runs`.
- `packages/vscode` is a loadable extension folder after `npm run build`.

A change to any of these needs a changelog entry and a message to vern. A new member or export is added to the test too.

## Install from VSIX

From a release `.vsix` file:

```sh
code --install-extension fwmd-0.9.0.vsix
```

Or build and package from the monorepo root:

```sh
npm install
npm run build
npm --workspace=fwmd run package
code --install-extension packages/vscode/fwmd-0.9.0.vsix
```
