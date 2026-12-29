# FieldWorks Markdown

Domain language for the FieldWorks Markdown format and its standalone editor, which renders and edits multilingual linguistic Markdown documents alongside companion tools such as Vern and Motif.

## Language

**FieldWorks Markdown**:
The checkable Markdown dialect used for multilingual linguistic prose and **interlinear examples**, abbreviated **FWMD**.
_Avoid_: FLM, FieldWorks Linguistic Markdown, raw Markdown

**FWMD document**:
A plain-text document authored in **FieldWorks Markdown**, identified by its front-matter marker and conventionally named with the `.fw.md` suffix.
_Avoid_: Guide file (when any FWMD document is meant)

**writing system**:
A language-and-script identity carrying display properties (name, font, text direction, and optional keyboard) resolved for a stretch of text in an **FWMD document**.
_Avoid_: locale, language (when script or direction matters), font

**host writing system**:
A **writing system** supplied by the embedding host (such as a **companion extension** or static site) when the **FWMD document**'s front matter omits or partially declares it, without modifying the file.

**vernacular**:
The primary language under study in an **FWMD document**, declared in the document's front matter.

**analysis**:
The language used for prose, explanations, and **glosses** in an **FWMD document**, declared in the document's front matter.

**span**:
A contiguous inline run of text tagged with a **writing system** or other attributes inside a single line.

**fenced div**:
A Pandoc-style `::: {attrs} ... :::` container block used to assign a **writing system**, role, or **example group** across one or more blocks.

**gloss**:
The short translation or label given to a morpheme or word inside an **interlinear example**, distinct from a grammatical feature.

**interlinear example**:
A numbered, multi-tier aligned linguistic example (such as word, morpheme, **gloss**, part of speech, and free translation) embedded in an **FWMD document**.
_Avoid_: interlinear gloss, or **gloss** for the whole example; gloss block (when referring to the linguistic construct rather than syntax)

**approval**:
The editorial status of a word's analysis in an **interlinear example** — human-approved, unapproved, parser-supplied, or none.

**ID row**:
A hidden row in an **interlinear example** carrying FieldWorks object identifiers for downstream tools.
_Avoid_: link row, GUID row

**example group**:
A `::: {.example}` **fenced div** that groups related **interlinear examples** (such as `(1a)`, `(1b)`) under a shared number.

**extension attribute**:
An extra attribute attached to an element in an **FWMD document** and preserved verbatim for downstream tools such as FieldWorks or Motif.

**Rich Text Editor** (internal/API term: **live editor**):
The interactive, embeddable WYSIWYG editor for an **FWMD document** that displays **writing system** fonts, text direction, and structured blocks while the author edits in place. In VS Code UI, it appears as **FieldWorks Markdown Editor** (default for `*.fw.md`), **FieldWorks Markdown Rich Text Editor** (optional for `*.md`), and the **`Edit file with Rich Text Editor`** command; in extension APIs (`FwmdApi` and view types such as `fwmd.liveEditor`), it is referred to as the **live editor**.

**Edit Markdown**:
The button and menu item of the **Rich Text Editor** that opens the file in the host's own text editor (in VS Code, its text editor). The **Rich Text Editor** has no source view of its own.
_Avoid_: Source, Open as Plain Text, Open source

**companion extension**:
A separate editor extension (such as Vern or Motif) that optionally plugs into the **FieldWorks Markdown** extension to supply linguistic services without being required to view or edit an **FWMD document**.

**project**:
A FieldWorks language project (lexicon, grammar, texts, and **Grammar Guide**), owned and read outside this repository by Vern and Motif.
_Avoid_: workspace

**Grammar Guide**:
The prose documentation of a language's grammar stored in a **project**; Motif owns reading, listing, and saving it back, while this editor views and edits it as an **FWMD document**.
_Avoid_: Guide (alone where it could mean a user manual)
