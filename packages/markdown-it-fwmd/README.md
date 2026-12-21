# markdown-it-fwmd (`0.3.0`)

A [markdown-it](https://github.com/markdown-it/markdown-it) plugin for FieldWorks Markdown (FWMD): interlinear glosses, writing-system spans and divs, and front matter, on top of `markdown-it-attrs` and `markdown-it-bracketed-spans`.

For rich editing, see [`@fwmd/editor`](https://github.com/johnml1135/Fieldworks-Markdown/tree/main/packages/editor#readme) (embeddable ProseMirror editor) and [`packages/vscode`](https://github.com/johnml1135/Fieldworks-Markdown/tree/main/packages/vscode#readme) (VS Code extension).

## Install

```sh
npm install markdown-it-fwmd markdown-it
```

`markdown-it` is a peer dependency: the plugin uses the copy your project already has. The package ships ES modules and CommonJS, with types, behind an `exports` map:

| Import | Contains | `markdown-it` needed |
|---|---|---|
| `markdown-it-fwmd` | default plugin, `fwmdSyntax`, `readMeta`, `check`, `resolveWritingSystem`, `parseFrontMatter`, type `Ctx` | yes |
| `markdown-it-fwmd/check` | `check()` | yes |
| `markdown-it-fwmd/ws` | `resolveWritingSystem`, `parseFrontMatter` | no (a few KB: use in a webview or editor that only needs fonts and direction) |
| `markdown-it-fwmd/gloss` | `parseGloss`, `parseGlossDetailed`, `wordsOfLine`, `morphsOfToken`, `validTag` | no (standalone `{.gloss}` tier parser and alignment checker) |

The package is marked `"sideEffects": false`, so a bundler drops what you do not import.

## Usage

```ts
import MarkdownIt from 'markdown-it';
import fwmd, { check, parseFrontMatter, resolveWritingSystem } from 'markdown-it-fwmd';

// html: false (the default) escapes raw HTML in a document. Keep it that way for untrusted text.
const md = new MarkdownIt({ html: false }).use(fwmd);
const html = md.render(documentText);

// Diagnostics for a document: { code, severity, message, line, endLine?, column?, endColumn? }.
// Lines are 1-based and count the front matter. column and endColumn are 1-based UTF-16 units on `line`
// (endColumn is just past the token), given for the token-level rules. Same codes, severities, lines and
// columns as fwmd.lua.
const diagnostics = check(documentText);           // check(text, { ignore: ['fwmd.ws.undeclared'] }) drops codes
for (const d of diagnostics) showMarker(d.line, d.severity, d.code, d.message);

// At the cursor: the writing system of the enclosing span, div or gloss tier.
// check() does not return the front matter; parseFrontMatter() does: { frontMatter, lines }.
const { frontMatter } = parseFrontMatter(documentText);
const ws = resolveWritingSystem('seh', frontMatter);
// { tag, name?, font?, direction?, keyboard? }: switch the font, text direction and keyboard to match.
```

Use `fwmdSyntax` and `readMeta` when integrating FWMD syntax rules into a custom markdown-it pipeline or reading parsed front-matter metadata (`Ctx`) without running the full default setup.

For gloss-only parsing without `markdown-it`:

```ts
import { parseGlossDetailed } from 'markdown-it-fwmd/gloss';

const result = parseGlossDetailed(glossBody, { vernacular: 'seh', analysis: 'en' });
```

The command-line tool `fwmd-html` renders HTML on stdout with markdown-it `html: false` (`fwmd-html --html file.md` turns raw HTML on); `fwmd-html --check file.md` prints the diagnostics as JSON lines on stderr and exits 1 on an error.

## Specification

The FWMD rules are in [spec/fwmd.md](https://github.com/johnml1135/Fieldworks-Markdown/blob/main/spec/fwmd.md).

## Untrusted text

With attribute syntax on, author `{...}` attributes (`href`, `style`, `id`, names that look like event handlers, and so on) reach the HTML even with `html: false`. The plugin has no attribute allow-list option, to keep it small. A host that shows untrusted text must sanitise the rendered HTML itself, for example with an allow-list as vern's preview does. Font names from front matter or writing-system resolution are stripped of quotes, backslashes, semicolons, angle brackets, braces, ampersands and control characters, so they can only set `font-family`.

## Limitations

- `column` and `endColumn` are given for `fwmd.lang.*`, `fwmd.ws.undeclared`, `fwmd.gloss.*`, `fwmd.ref.unknown` and `fwmd.link.bad-guid`, not for front matter rules. Tokens are matched to the source by order of occurrence; if one cannot be found the diagnostic has only a line, so keep the whole-line underline as the fallback. `endLine` is given rarely.
- Resolution steps 1 (front matter), 3 (the language's likely script, from SIL langtags) and 4 (script defaults) are implemented; step 2 (project LDML) is not. `keyboard` is `keyman:<id>` or `system:<layout>`; `keyboardRef` is its parsed form.
