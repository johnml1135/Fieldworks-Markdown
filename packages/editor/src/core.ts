export { fwmdSchema } from './schema.js';
export {
  detectMergeConflict,
  parseFwmd,
  type BlockOrigin,
  type InitialBlockEntry,
  type MergeConflictError,
  type ParsedDoc,
  type ParseResult,
} from './parse.js';
export {
  serializeBlock,
  serializeFwmd,
  describeRewrite,
  type SerializedDoc,
  type SerializePrev,
  type TextChange,
} from './serialize.js';
export { serializeBlock as writeBlock } from './write.js';
export {
  getBlockRuns,
  SourceMap,
  type OffsetRun,
  type SourceMapBlock,
} from './source-map.js';
export { LineIndex, type LineChar } from './lines.js';
export {
  extractFwmdAttrs,
  formatAttrBlock,
  formatAttrValue,
  toDomFwmdAttrs,
  type AttrBlockInput,
  type AttrPair,
  type FwmdAttrs,
} from './attrs.js';
