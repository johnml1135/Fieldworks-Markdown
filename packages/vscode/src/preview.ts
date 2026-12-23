import MarkdownIt from 'markdown-it';
import fwmd, { type Ctx } from 'markdown-it-fwmd';
import { wsEntries } from 'markdown-it-fwmd/ws';
import { hasFwmdMarker, stripBom } from './marker.js';
import type { WritingSystemMap } from './ws-registry.js';

export type WsOverrideLookup = (documentUri?: string) => WritingSystemMap | undefined;

function extractDocUri(env: unknown): string | undefined {
  if (!env || typeof env !== 'object') return undefined;
  const e = env as { currentDocument?: unknown; documentUri?: unknown };
  if (typeof e.documentUri === 'string') return e.documentUri;
  if (typeof e.currentDocument === 'string') return e.currentDocument;
  if (
    e.currentDocument &&
    typeof (e.currentDocument as { toString?: unknown }).toString === 'function'
  ) {
    const s = String(e.currentDocument);
    return s === '[object Object]' ? undefined : s;
  }
  return undefined;
}

function createFwmdParser(getWsOverrides: WsOverrideLookup, options: MarkdownIt.Options): MarkdownIt {
  const parser = new MarkdownIt(options);
  parser.use(fwmd);

  // Merge companion writing-system overrides below front matter (ADR 0005 step 2).
  parser.core.ruler.after('fwmd_front_matter', 'fwmd_ws_overrides', (state) => {
    const env = state.env as { fwmd?: Ctx };
    if (!env.fwmd) return;
    const overrides = getWsOverrides(extractDocUri(state.env));
    if (!overrides) return;
    env.fwmd.hostWs = wsEntries({ 'writing-systems': overrides });
  });

  // Shift token source line maps back by the stripped front matter line count so
  // VS Code's scroll-sync data-line renderer attributes match the source file.
  parser.core.ruler.after('fwmd', 'fwmd_shift_map', (state) => {
    const offset = (state.env as { fwmd?: Ctx }).fwmd?.offset ?? 0;
    if (offset <= 0) return;
    for (const tok of state.tokens) {
      if (tok.map) {
        tok.map = [tok.map[0] + offset, tok.map[1] + offset];
      }
    }
  });

  return parser;
}

/**
 * Returns an `extendMarkdownIt` hook for VS Code's `markdown.markdownItPlugins`.
 * Ordinary markdown documents without `fwmd: 1` front matter pass through untouched.
 */
export function createFwmdMarkdownExtender(
  getWsOverrides: WsOverrideLookup,
): (md: MarkdownIt) => MarkdownIt {
  const extended = new WeakSet<MarkdownIt>();

  return (md: MarkdownIt): MarkdownIt => {
    if (extended.has(md)) return md;
    extended.add(md);

    // Intentionally isolated from other `markdown.markdownItPlugins` so FWMD syntax
    // (attrs, bracketed spans, front matter stripping) only runs on `fwmd: 1` documents.
    const fwmdParser = createFwmdParser(getWsOverrides, md.options);
    const origParse = md.parse.bind(md);

    md.parse = (src: string, env?: unknown) => {
      if (!hasFwmdMarker(src)) {
        return origParse(src, env);
      }
      fwmdParser.set(md.options);
      fwmdParser.validateLink = md.validateLink.bind(md);
      fwmdParser.normalizeLink = md.normalizeLink.bind(md);
      fwmdParser.normalizeLinkText = md.normalizeLinkText.bind(md);
      return fwmdParser.parse(stripBom(src), env ?? {});
    };

    return md;
  };
}
