# @fwmd/editor

Host-agnostic ProseMirror WYSIWYG editor for **FieldWorks Markdown (FWMD)** — designed for embedding in VS Code webviews, Motif, Vern, Paratext 10, and web apps with zero `vscode`, `node:*`, or `react` runtime dependencies.

![Rich Text Editor showing dual fonts, fenced divs, and FLEx interlinear gloss](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-rich-light.png)

*Rich WYSIWYG mode: dual fonts, quiet accent-bar fenced divs, and a wrapping FLEx-style interlinear gloss.*

## Install

```sh
npm install @fwmd/editor
```

## Entrypoints

| Import | Contents |
|---|---|
| `@fwmd/editor` | `createFwmdEditor`, `createFwmdEditorState`, `renderSanitizedHtml`, `sanitizeHtmlToFragment`, `renderHoverContent`, `CUSTOM_BLOCK_HTML_POLICY`, `HOVER_HTML_POLICY`, `highlightFwmd`, gloss helpers, ProseMirror commands, and slash/menu-search controllers |
| `@fwmd/editor/core` | Headless schema, parser, serializer, and mapping helpers (`fwmdSchema`, `parseFwmd`, `serializeFwmd`, `SourceMap`, `LineIndex`, `extractFwmdAttrs`) — no ProseMirror view or DOM toolbar |
| `@fwmd/editor/vscode-api` | Types only: `FwmdApi` and the other types of the VS Code extension `johnml1135.fwmd`'s API, for extensions that use it (`import type`). Needs `@types/vscode`, an optional peer dependency |
| `@fwmd/editor/style.css` | Complete editor, toolbar, FLEx gloss grid, syntax overlay, and `@container` responsive styles |

## Quick start

```ts
import '@fwmd/editor/style.css';
import { createFwmdEditor } from '@fwmd/editor';

const editor = createFwmdEditor(containerElement, markdownText, {
  editable: true,
  toolbar: 'full', // 'full' | 'compact' | 'none'
  mode: 'rich',    // 'rich' | 'current' | 'source'
  ignoreDiagnosticSourcesInVernacular: ['cSpell'],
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

- **Document & mode lifecycle:** `onChange(event)`, `onModeChange(mode)`, `onReady(editor)`, `onError(err)`, and `onRequestNativeSource()` (optional hook called when the user picks `Source` mode, allowing a host like VS Code to hand off to its native text editor).
- **Writing systems:** `writingSystems` (`Record<string, WritingSystemOverride>`) and `onActiveWritingSystemChange(info)`.
- **Diagnostics, hover & quick fixes:** `getHover(mdOffset)`, `onHoverCommand(commandUri)`, `getCodeActions(mdFrom, mdTo)`, and `ignoreDiagnosticSourcesInVernacular`.
- **Host pickers & custom blocks:** `openPicker(req)` (`'link' | 'morpheme' | 'gloss' | 'picture'`) and `renderCustomBlock(ctx)` (for custom fenced code blocks). A `PickerResult` from a `'gloss'` or `'morpheme'` pick may carry `guid`, the picked sense's GUID (`8-4-4-4-12` hex); the editor writes it to that morpheme's optional `\sn` tier (creating the tier, `*` for the others, if the gloss had none). A missing or malformed `guid` writes `*`. Return `text`, `gloss` and `pos` as the dictionary has them; the editor writes them.
- **Picker requests:** for a morpheme or gloss, `currentGuid` is the sense `\sn` records and `exampleLang` the language of the example's `\mb` (or `\tx`) line. `host.pickerKinds` and `setPickerKinds(kinds)` say which kinds have a picker, so the others show no button. `openPicker` may take as long as the user needs; if the morpheme changed meanwhile, nothing is written and `host.onPickNotApplied(message)` is called.
- **Words in a gloss cell:** a picked, typed or pasted value stays one word or morpheme. Its words are joined with a period (`some people` is written `some.people`, `mother-in-law` is `mother.in.law`); the word line keeps its hyphens. A `-` or `=` typed or pasted into a morpheme cell divides the morpheme; the new columns appear when you leave the cell. From a picker, `text` always stays one morpheme (spec R-L2-13).

The returned `FwmdEditor` handle exposes:

- `getText()`, `setText(text)`, `applyEdits(edits)`, `revealRange(mdFrom, mdTo?, { focus })`, `getViewState()`, `setCaretAtPoint(x, y)`
- `setEditable(editable)`, `getMode()`, `setMode(mode)`
- `setWritingSystems(ws)`, `setIgnoreDiagnosticSourcesInVernacular(sources)`, `setDiagnostics(diagnostics, version?)`
- `getActiveWritingSystem()`, `toggleWritingSystem(opts)`, `exitWritingSystem()`, `insertGlossExample()`
- `openMenuSearch()`, `setFormatRowOpen(open)`, `focus()`, `destroy()`

## Sanitization & hover rendering

Hosts supplying HTML hovers or custom fenced-block previews should pass untrusted fragments through the built-in sanitizer helpers:

- `renderSanitizedHtml(target, html, policy)` / `sanitizeHtmlToFragment(doc, html, policy)`
- `CUSTOM_BLOCK_HTML_POLICY` — strict allowlist for custom block renderers
- `HOVER_HTML_POLICY` / `renderHoverContent(doc, hover, onCommand)` — sanitizes Markdown or HTML hover content (including morphological parse tables and `command:` action links) into a `DocumentFragment`

![Dark mode Rich Text Editor with morphological parse hover](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-dark-hover.png)

*Dark theme (`body.vscode-dark` or `.fwmd-theme-dark`) with a sanitized HTML parse table hover.*

## Modes, keyboard menus & responsive layout

- **`Rich` | `Current` | `Source`:** `Current` highlights FWMD syntax inline for the active top-level paragraph using `--fwmd-syn-*` tokens while leaving surrounding blocks and glosses WYSIWYG.
- **`Alt+/` menu search & `/` slash menu:** `Alt+/` opens searchable keyboard access to formatting, writing systems, tables, glosses, and modes; `/` opens an inline block/linguistics insert menu.
- **Responsive `@container` layout:** Narrow host containers (under `440px`) automatically switch to a compact top bar, horizontal gloss legend, and horizontally scrollable tables.

![Current paragraph syntax mode with expanded Aa formatting row](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-current-syntax.png)

![Alt+/ menu action search](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-menu-search.png)

![Compact responsive layout at 390px](https://raw.githubusercontent.com/johnml1135/Fieldworks-Markdown/main/docs/images/editor-compact-responsive.png)

A table cell holds only text. A block pasted, dropped or inserted into one, such as a gloss, a list or raw HTML, becomes its text there.

## Theming

All colors and typography inherit `--vscode-*` variables when hosted in VS Code and fall back to neutral light defaults (or dark syntax tokens under `body.vscode-dark` / `.fwmd-theme-dark`). Override `--fwmd-bg`, `--fwmd-fg`, `--fwmd-muted`, `--fwmd-border`, `--fwmd-surface`, `--fwmd-surface-alt`, `--fwmd-accent`, `--fwmd-ws-fg`, `--fwmd-font-sans`, `--fwmd-font-mono`, or `--fwmd-syn-*` in host CSS to match your application's palette.
