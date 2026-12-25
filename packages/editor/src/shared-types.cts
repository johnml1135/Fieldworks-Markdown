// Types of both the editor and the VS Code extension's API. No imports: the editor's consumers need not have
// `@types/vscode`.

export interface WritingSystemOverride {
  name?: string;
  font?: string;
  direction?: 'ltr' | 'rtl';
  fontSizeScale?: number;
  keyboard?: string;
}

export interface ActiveSpanInfo {
  lang: string | null;
  via: 'v' | 'a' | null;
  dir: 'ltr' | 'rtl' | null;
  name?: string;
  font?: string;
  keyboard?: string;
}

export type PickerKind = 'link' | 'morpheme' | 'gloss' | 'picture';

export interface PickerRequest {
  kind: PickerKind;
  /** The language of the cell the pick is for. */
  lang?: string;
  /**
   * The language of the example's `\mb` line, or else of its `\tx` line, defaults applied: which dictionary the
   * example belongs to, also when `lang` is the gloss's language. Sent for `gloss` and `morpheme`.
   */
  exampleLang?: string;
  word?: string;
  morpheme?: string;
  query?: string;
  currentHref?: string;
  /** For `gloss` and `morpheme`: the sense the morpheme's `\sn` token records. Absent for `*` or no `\sn`. */
  currentGuid?: string;
}

/**
 * What a picker returns. Give `text`, `gloss` and `pos` as the dictionary has them: the editor writes each as one
 * morpheme, so `some people` becomes `some.people` and `mother-in-law` becomes `mother.in.law` (spec R-L2-13).
 */
export interface PickerResult {
  text?: string;
  gloss?: string;
  pos?: string;
  href?: string;
  /**
   * For `link` and `picture`: the target object's GUID. For `gloss` and `morpheme`: the picked sense's GUID, which
   * the editor writes to that morpheme's `\sn` tier. A missing or malformed GUID writes `*` (no sense).
   */
  guid?: string;
  alt?: string;
  title?: string;
}

export type ExternalDecorationStyle = 'underline' | 'box';

export interface ExternalDecoration {
  /** UTF-16 character offsets in the Markdown source document. */
  start: number;
  end: number;
  style: ExternalDecorationStyle;
  /** VS Code ThemeColor id (e.g. 'charts.blue', mapped to var(--vscode-charts-blue)) or CSS hex color. */
  color?: string;
  hoverMessage?: string;
}
