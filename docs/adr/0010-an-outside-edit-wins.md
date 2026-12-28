# 0010. An outside edit wins over typing that has not reached the file

Status: accepted (owner, 2026-12-28)

## Context

A file open in the Rich Text Editor can be changed by something else: a companion extension, git, another editor, format on save. The editor sends its typing to VS Code after a short wait, so an outside edit can arrive while some typing is not in the file yet. VS Code's guide to custom editors does not say what to do then.

Until 0.8.0 such typing could land in the wrong place or undo the outside edit (#244).

ProseMirror has a package for two sets of edits, `prosemirror-collab`. ADR 0009 says to try ProseMirror first, so it was tried in a prototype.

## Decision

1. The outside edit wins. A change made on a text that has been replaced is dropped, never fitted in by guessing.
2. Typing reaches the file at the latest half a second after the first key that is not in it yet, so little can be lost. The editor shows no notice.
3. `Ctrl+Z` may undo an outside edit, as in VS Code's own text editor. It is also the way to get dropped typing back.

## Considered options

- **`prosemirror-collab`.** It kept the typing in most cases, but not when both edits touched the same word, the same interlinear example or the front matter. It expects the outside edit as ProseMirror steps, while VS Code gives text. Making the steps took about 244 new lines and replaced almost none of ours.
- **Tell the writer, with a button that copies the lost text.** Rejected: more to build and to read, for at most half a second of typing that is seen to change on screen.
- **Keep outside edits out of `Ctrl+Z`.** Rejected for now: it needs changes to how undo keeps the source text. In 600 random runs of the prototype, undoing everything was not exact in 27 and damaged outside text in 3. There was no run without outside edits to compare with.

## Consequences

- Look at `prosemirror-collab` again if writers report lost typing, or if companion extensions begin to write while people type. How often the two meet in real VS Code has not been measured.
