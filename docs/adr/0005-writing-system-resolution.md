# 0005. Writing-system resolution order

Status: accepted (draft, 2026-12-14); revised 2026-12-14 (owner round-2 decisions; round 5: step 3 implemented)

## Context

A language tag alone does not give a font, a direction or a keyboard. FieldWorks keeps these in LDML writing-system definitions; a Markdown file travelling alone must still render.

## Decision

Per property (name, font, direction, keyboard) the first match wins:

1. Front matter `writing-systems:`. It wins, by owner decision.
2. Project LDML (`writing-systems-dir:` or the Motif/FieldWorks project).
3. SIL langtags.json and Unicode likely subtags: the likely script of the language and region, which then gives direction and font through step 4.
4. Script defaults: direction from the Unicode script, font by script (an SIL font where one exists, else Noto), no keyboard.

An entry is found by the tag, the tag with its implied script, or, for font, direction and keyboard only, another region (spec R-L1-29 to R-L1-31).

The checker reports a difference between front matter and project LDML as info only. Field names follow LDML / WritingSystemDefinition terms.

## Consequences

- Motif's export writes the front matter, so a file is self-contained.
- Draft status: `fwmd.lua` and `markdown-it-fwmd` implement steps 1, 3 and 4. Step 3 is a language-to-script table (about 7,700 languages, plus the regions that change a language's script according to both langtags and Unicode's CLDR likely subtags; writing the script in the tag always decides) generated at build time by `tools/gen-likely-script.mjs` from SIL langtags.json, which is MIT licensed (Copyright (c) 2019-2025 SIL International), so it can ship in an MIT package. For the language alone CLDR likelySubtags was not needed; for regions it is the second source, because langtags region entries are often not the usual script. The source release and date are in the header of each generated file. Step 4 is a built-in script-to-font table in both implementations (spec L1, "Script defaults"); `fonipa` gives Doulos SIL. There is no keyboard default; a keyboard is `keyman:<id>` or `system:<layout>` from front matter only.
- **Step 2 (LDML) is specified but not implemented.** Nothing reads `writing-systems-dir:`, so a language that steps 1, 3 and 4 do not cover has no known script, direction or font unless the front matter or the element says so.
- `dir` is written whenever the direction is known, `ltr` and `rtl` alike (owner decision, 2026-12-14).
- The front matter key names (`writing-systems`, `direction`, LDML-style) stay; Motif follows them (sillsdev/motif#1598).
- Matching is for display and typing: the text keeps its tag (2026-12-23, issue #59).
- Tags are compared case-insensitively; the output keeps the case the author wrote.
- Front matter can go stale against the project; that is the price of a portable file, and the info diagnostic is the guard.
