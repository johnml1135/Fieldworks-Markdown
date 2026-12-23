# 0008. A document editor for writers, not a code editor

Status: accepted (owner, 2026-12-23)

## Context

`@fwmd/editor` grew inside VS Code and took on its habits: a toolbar with `Source` and `Meta`, a `/` menu, a bubble over a selection and a search over all actions, which offer many of the same actions. Its users are linguists and mother-tongue writers. A choice was needed about which way to cut.

The owner, 2026-12-23: "I want this to look and feel more like Google Docs than VSCode. That would be selection bubble and Alt+/ rather than the other way around. This is not a better latex, this is a writing system aware Google Docs."

## Decision

1. The model for look, words and keys is Google Docs. When two designs are possible, take the one a Google Docs user would expect.
2. What this editor adds to that model is writing systems: which one the caret is in, giving one to a selection, and its font, direction and keyboard. Interlinear glosses and FieldWorks references come with it.
3. The selection bubble and the `Alt+/` search stay. The `/` menu goes, once each action only it offers can be reached another way.
4. A writer does not need Markdown, `{...}` attributes or front matter to do ordinary work. They stay reachable through the host's own text editor (ADR 0007) for those who want them.
5. The file stays plain FWMD, readable by Pandoc. The feel of the editor never changes what the format means (ADR 0001, 0002).

## Not decided

Whether a toolbar stays, and with what in it. Google Docs has one; the owner's words name only the bubble and the search.

## Considered options

- **Keep the toolbar and the `/` menu, drop the bubble and `Alt+/`.** Rejected by the owner. It would have removed the most code, but the `/` menu is a habit of programmers' and note-taking tools.
- **Keep all four.** Rejected. Each action is then listed and tested in several places.

## Consequences

- A menu item, a word on screen or a key that only a programmer would know needs a reason to be there.
- Inside VS Code some things stay out of reach: its own key bindings, tabs, menus and theme.
- Hosts that open the `/` menu, or add entries to it, lose it in a breaking version of `@fwmd/editor`.
