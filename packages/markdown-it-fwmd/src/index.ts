// markdown-it-fwmd: FieldWorks Markdown for markdown-it. The default export is the plugin.
export { default } from './plugin.js';
export { fwmdSyntax, readMeta } from './plugin.js';
export type { Ctx, FwmdOptions, FwmdEnv } from './plugin.js';
export { check } from './check.js';
export type { Diagnostic, CheckOptions } from './check.js';
export { resolveWritingSystem, matchWritingSystem, parseFrontMatter, canonicalizeBcp47 } from './ws.js';
export type { ResolvedWs, WsMatch, WsMatchReason, KeyboardRef, Meta, FontFiles, WsProps } from './ws.js';
export { trackPositions, checkSegments, placeLines, alignLine, cellsOf, same } from './positions.js';
export type { Tracked, LineEntry, OpenItem, TableCellMeta, SpanRange } from './positions.js';
export { noteLabelEnd, noteKey, definitionRule as noteDefinitionRule, referenceRule as noteReferenceRule, keepLineEnds } from './notes.js';
export type { NoteRef } from './notes.js';
