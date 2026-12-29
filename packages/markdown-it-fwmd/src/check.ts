// check(): the FWMD checker for editors. Same codes, severities and lines as filters/fwmd.lua
// in check mode (spec "Check mode"); the spec is the single source of the rules.
import MarkdownIt from 'markdown-it';
import { Ctx, fwmdSyntax, normalizeWsMap } from './plugin.js';
import type { WsProps } from './ws.js';
import { applyAttrLines } from './attrs.js';
import { inlineNotes, noteSyntax } from './notes.js';
import { stripBom } from './yaml.js';
import { checkFrontMatter, checkTokens, sortByLine } from './check-rules.js';
import { trackPositions } from './positions.js';

export interface Diagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  /** 1-based line of the file, front matter included. */
  line: number;
  /** 1-based last line, only where the problem spans lines and the end is exact. */
  endLine?: number;
  /**
   * 1-based column in UTF-16 code units, and the column just after the last unit of the offending text, on `line`.
   * Given for the token-level rules (fwmd.lang.*, fwmd.ws.undeclared, fwmd.gloss.*, fwmd.ref.unknown,
   * fwmd.link.bad-guid) when the token can be found; never for front matter and version rules.
   * Map to a VS Code range as (line - 1, column - 1) to (line - 1, endColumn - 1).
   */
  column?: number;
  endColumn?: number;
}

export interface CheckOptions {
  /** Diagnostic codes to leave out of the result. */
  ignore?: string[];
  /** Writing-system entries supplied by the host, below front matter (ADR 0005). */
  hostWs?: { [tag: string]: WsProps };
}

let parser: MarkdownIt | undefined;

export function check(src: string, options: CheckOptions = {}): Diagnostic[] {
  if (!parser) {
    parser = new MarkdownIt({ html: true }).use(fwmdSyntax).use(noteSyntax);
    trackPositions(parser);
  }
  src = stripBom(src);
  const env: { fwmd?: Ctx } = {};
  const parsed = parser.parse(src, env);
  const ctx: Ctx = env.fwmd || { ws: {}, offset: 0 };
  if (options.hostWs) ctx.hostWs = normalizeWsMap(options.hostWs);
  const srcLines = src.split(/\r?\n/);
  applyAttrLines(parsed);
  const tokens = inlineNotes(parsed, new parser.core.State('', parser, {}).Token, src.length);
  const out = [...checkFrontMatter(ctx.version, srcLines.slice(0, ctx.offset)), ...checkTokens(tokens, ctx, srcLines, true)];
  const ignore = new Set(options.ignore || []);
  return sortByLine(out).filter((d) => !ignore.has(d.code));
}
