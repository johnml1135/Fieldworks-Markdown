# 0008. A document editor for writers, not a code editor

Status: accepted (owner, 2026-12-23)

## Context

`@fwmd/editor` grew inside VS Code and took on its habits: a toolbar with `Source` and `Meta`, a `/` menu, a bubble over a selection and a search over all actions, which offer many of the same actions. Its users are linguists and mother-tongue writers. The question was which to cut, and what the editor should feel like.

The owner, 2026-12-23: "I want this to look and feel more like Google Docs than VSCode. That would be selection bubble and Alt+/ rather than the other way around. This is not a better latex, this is a writing system aware Google Docs." And later the same day: "Let's keep the code for it all - we can remove it after people get their hands on it. We may also make options for seeing more or less."

## Decision

1. The model for look, words and keys is Google Docs. When two designs are possible, take the one a Google Docs user would expect.
2. What this editor adds to that model is writing systems: which one the caret is in, giving one to a selection, and its font, direction and keyboard. Interlinear glosses and FieldWorks references come with it.
3. The selection bubble and the `Alt+/` search are the ways in that fit this model best. The toolbar and the `/` menu stay too: nothing is removed until writers have used the editor.
   What shows by default may be less than what there is, and an option may show more or less.
4. A writer does not need Markdown, `{...}` attributes or front matter to do ordinary work. They stay reachable through the host's own text editor (ADR 0007) for those who want them.
5. The file stays plain FWMD, readable by Pandoc. The feel of the editor never changes what the format means (ADR 0001, 0002).

## Not decided

What shows by default, whether there is an option for it, and what is removed later. That waits for what writers use.

## Considered options

- **Remove the bubble and `Alt+/`, keep the toolbar and the `/` menu.** Rejected: it keeps the two that fit the model least.
- **Remove the `/` menu now.** Put off. It would save code, but nobody has yet seen which menus writers reach for.

## Consequences

- A menu item, a word on screen or a key that only a programmer would know needs a reason to be there.
- Inside VS Code some things stay out of reach: its own key bindings, tabs, menus and theme.
- The same action is listed in several menus for now. The menus should take it from one list, so that a new action is written once.
