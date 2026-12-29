export * from './core.js';
export { glossSpans, type GlossSpan } from './gloss-cells.js';
export type { EditorViewState } from './view-state.js';
export { createFwmdEditor, createFwmdEditorState, type EditorStateOptions } from './editor.js';
export { renderHoverContent } from './hover-sanitize.js';
export {
  HOVER_HTML_POLICY,
  renderSanitizedHtml,
  sanitizeHtmlToFragment,
  type HtmlSanitizePolicy,
} from './html-sanitize.js';
export {
  isValidBcp47Tag,
  morphsOfToken,
  parseGlossTiers,
  editMorphCell,
  editWordCell,
  insertWord,
  deleteWord,
  insertMorpheme,
  deleteMorpheme,
  serializeGlossTiers,
  writeGlossTiers,
  glossCellText,
  glossMorphPieces,
  splitMorphCell,
  type GlossApproval,
  type GlossCellTier,
  type GlossWordEdges,
  type GlossWriteResult,
  wordsOfLine,
  type FreeTier,
  type FreeTierMarker,
  type GlossFailReason,
  type GlossModel,
  type GlossMorpheme,
  type GlossParseError,
  type GlossParseResult,
  type GlossWord,
  type SingleTierMarker,
  type TierMarker,
  isSenseGuid,
  setMorphSense,
} from './gloss-model.js';
export {
  createWsResolver,
  resolveEffectiveWs,
  type EffectiveWs,
  type MetaDefaults,
  type WsResolver,
} from './ws-resolve.js';
export {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  exitWritingSystem,
  getActiveBlockType,
  getActiveLinkAttrs,
  getAvailableWritingSystems,
  insertExampleGroup,
  insertGlossExample,
  insertHorizontalRule,
  insertLanguageSection,
  insertTable,
  isInTable,
  isMarkActive,
  removeLink,
  setHeading,
  setLink,
  setParagraph,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleCode,
  toggleCodeBlock,
  toggleHeaderRow,
  toggleItalic,
  toggleOrderedList,
  toggleStrike,
  toggleWritingSystem,
  type ActiveBlockType,
  type SetLinkOptions,
} from './commands.js';
export {
  filterSlashItems,
  getSlashItems,
  type SlashItem,
} from './plugins/slash-items.js';
export {
  isSlashMenuOpen,
  slashMenuPlugin,
  slashMenuPluginKey,
  type SlashMenuPluginOptions,
  type SlashMenuState,
} from './plugins/slash-menu.js';
export {
  buildMenuActions,
  filterMenuActions,
  type MenuAction,
  type MenuActionCategory,
  type MenuActionContext,
} from './plugins/menu-actions.js';
export {
  createMenuSearchController,
  type MenuSearchController,
} from './plugins/menu-search.js';
export { isShortcut } from './actions.js';
export {
  formatShortcut,
  isMacPlatform,
} from './plugins/shortcut.js';
export {
  diagnosticsPlugin,
  diagnosticsPluginKey,
  getDiagnosticsAtPos,
  setDiagnosticsMeta,
  setIgnoreDiagnosticSourcesMeta,
  type DiagnosticsPluginOptions,
  type DiagnosticsState,
  type SetDiagnosticsPayload,
} from './plugins/diagnostics.js';
export {
  externalDecorationsPlugin,
  externalDecorationsPluginKey,
  sanitizeDecorationColor,
  setExternalDecorationsMeta,
  type ExternalDecorationsPluginOptions,
  type ExternalDecorationsState,
  type SetExternalDecorationsPayload,
} from './plugins/external-decorations.js';
export {
  exampleNumbersPlugin,
  getExampleGroupNumber,
  getExampleNumber,
  type ExampleNumbersState,
} from './plugins/example-numbers.js';
export {
  escapeCssFontName,
  getActiveWritingSystemFromState,
  setWritingSystemsMeta,
  wsDecorationsPlugin,
  wsDecorationsPluginKey,
  type WsDecorationsState,
} from './plugins/ws-decorations.js';
export type {
  ActiveSpanInfo,
  AvailableWritingSystem,
  ControlsMode,
  EditorChangeEvent,
  EditorCodeAction,
  EditorDiagnostic,
  EditorHover,
  ExternalDecoration,
  ExternalDecorationStyle,
  FwmdEditor,
  FwmdEditorHost,
  RewrittenBlock,
  PickerKind,
  PickerRequest,
  PickerResult,
  ToggleWritingSystemOptions,
  ToolbarMode,
  WritingSystemOverride,
} from './host.js';
