import MarkdownIt from 'markdown-it';
import fwmd, { type Ctx } from 'markdown-it-fwmd';
import { matchWritingSystem, resolveWs, wsEntries, type WsProps } from 'markdown-it-fwmd/ws';
import { hasFwmdMarker, stripBom } from './marker.js';
import { escapeHtmlAttr } from './webview-html.js';
import type { WritingSystemMap } from './ws-registry.js';

export type WsOverrideLookup = (documentUri?: string) => WritingSystemMap | undefined;

interface DeclaredFontInfo {
  font: string;
  tag: string;
  name: string;
}

const GENERIC_FONT_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'emoji',
  'math',
  'fangsong',
]);

const NON_LANGUAGE_PRIMARY = new Set(['x', 'und', 'mul', 'mis', 'zxx']);
const PRIVATE_USE_ISO639 = /^q[a-t][a-z]$/;

let displayNames: Intl.DisplayNames | null | undefined;

function displayNameForTag(tag: string): string | undefined {
  const trimmed = tag.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const subtags = lower.split('-');
  const primary = subtags[0];
  if (NON_LANGUAGE_PRIMARY.has(primary) || PRIVATE_USE_ISO639.test(primary) || subtags.includes('x')) {
    return undefined;
  }
  if (displayNames === undefined) {
    try {
      displayNames =
        typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
          ? new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
          : null;
    } catch {
      displayNames = null;
    }
  }
  if (!displayNames) return undefined;
  try {
    const label = displayNames.of(trimmed);
    if (typeof label === 'string' && label.length > 0 && label.toLowerCase() !== lower) {
      return label;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function escapeCssFontName(font: string): string {
  return font.replace(/[\u0000-\u001f\u007f'"\\;<>&{}]/g, '');
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function splitFontList(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      cur += ch;
      if (ch === quote && raw[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function primaryFontFamily(raw: string | undefined): string | null {
  if (!raw) return null;
  for (const part of splitFontList(raw)) {
    const unquoted = stripOuterQuotes(part);
    if (!unquoted || GENERIC_FONT_FAMILIES.has(unquoted.toLowerCase())) continue;
    const safe = escapeCssFontName(unquoted).trim();
    if (!safe || GENERIC_FONT_FAMILIES.has(safe.toLowerCase())) continue;
    return safe;
  }
  return null;
}

function needsDocumentSample(tag: string): boolean {
  const { font } = resolveWs({}, tag);
  return font !== undefined && font !== 'Charis SIL';
}

function collectPreviewDeclaredFonts(
  ctx: Ctx,
  tokens: ReturnType<MarkdownIt['parse']>,
): DeclaredFontInfo[] {
  const referenced = new Map<string, string>();
  const tagsWithText = new Set<string>();
  const addRef = (rawTag: string | null | undefined) => {
    const tag = rawTag?.trim();
    if (!tag) return;
    const key = tag.toLowerCase();
    if (!referenced.has(key)) referenced.set(key, tag);
  };

  addRef(ctx.vernacular);
  addRef(ctx.analysis);
  for (const key of Object.keys(ctx.ws)) addRef(key);

  const htmlLangRe = /\blang=(?:"([^"]+)"|'([^']+)')([^>]*>([^<]*))?/g;
  const blockStack: (string | null)[] = [];
  for (const tok of tokens) {
    const tokLang = tok.attrGet('lang');
    if (tokLang) {
      addRef(tokLang);
      if (tok.content && /\S/.test(tok.content)) tagsWithText.add(tokLang.toLowerCase());
    }
    if (tok.nesting === 1) {
      blockStack.push(tokLang ?? (blockStack.length > 0 ? blockStack[blockStack.length - 1] : null));
    } else if (tok.nesting === -1) {
      if (blockStack.length > 0) blockStack.pop();
    }
    if (tok.type === 'inline' && tok.children) {
      const inlineStack: { lang: string | null; rawTag?: string }[] = [
        { lang: blockStack.length > 0 ? blockStack[blockStack.length - 1] : null },
      ];
      for (const ch of tok.children) {
        const chLang = ch.attrGet('lang');
        if (chLang) addRef(chLang);
        if (ch.nesting === 1) {
          inlineStack.push({ lang: chLang ?? inlineStack[inlineStack.length - 1].lang });
        } else if (ch.nesting === -1) {
          if (inlineStack.length > 1 && !inlineStack[inlineStack.length - 1].rawTag) inlineStack.pop();
        } else if ((ch.type === 'text' || ch.type === 'code_inline') && /\S/.test(ch.content)) {
          const cur = inlineStack[inlineStack.length - 1].lang;
          if (cur) tagsWithText.add(cur.toLowerCase());
        } else if (ch.type === 'html_inline' && ch.content) {
          const close = /^<\s*\/\s*([a-zA-Z][\w:-]*)\s*>/.exec(ch.content);
          if (close) {
            const top = inlineStack[inlineStack.length - 1];
            if (inlineStack.length > 1 && top.rawTag === close[1].toLowerCase()) inlineStack.pop();
          } else {
            htmlLangRe.lastIndex = 0;
            const m = htmlLangRe.exec(ch.content);
            if (m) {
              const tag = m[1] ?? m[2];
              addRef(tag);
              if (m[4] && /\S/.test(m[4])) tagsWithText.add(tag.toLowerCase());
              else if (!/\/\s*>$/.test(ch.content)) {
                const open = /^<\s*([a-zA-Z][\w:-]*)\b/.exec(ch.content);
                if (open) inlineStack.push({ lang: tag, rawTag: open[1].toLowerCase() });
              }
            }
          }
        }
      }
    } else if (tok.type === 'html_block' && tok.content) {
      htmlLangRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = htmlLangRe.exec(tok.content)) !== null) {
        const tag = m[1] ?? m[2];
        addRef(tag);
        if (m[4] && /\S/.test(m[4])) tagsWithText.add(tag.toLowerCase());
      }
    }
  }

  const fmIds = Object.keys(ctx.ws);
  const hostMap: Record<string, WsProps> = ctx.hostWs ?? {};
  const hostIds = Object.keys(hostMap);
  const byFont = new Map<
    string,
    { font: string; tag: string; names: string[]; latinProbeable: boolean; hasText: boolean }
  >();

  for (const tag of referenced.values()) {
    const fmMatch = matchWritingSystem(tag, fmIds);
    const hostMatch = matchWritingSystem(tag, hostIds);
    const fmEntry = fmMatch.id !== undefined ? ctx.ws[fmMatch.id] : undefined;
    const hostEntry = hostMatch.id !== undefined ? hostMap[hostMatch.id] : undefined;

    // Front matter wins over hostWs. Never include built-in SCRIPT_FONT defaults.
    const rawFont = fmEntry?.font || hostEntry?.font;
    const font = primaryFontFamily(rawFont);
    if (!font) continue;

    const fmName = fmMatch.reason !== 'region-ignored' ? fmEntry?.name : undefined;
    const hostName = hostMatch.reason !== 'region-ignored' ? hostEntry?.name : undefined;
    const name = fmName || hostName || displayNameForTag(tag) || tag;
    const tagHasText = tagsWithText.has(tag.toLowerCase());
    const tagLatin = !needsDocumentSample(tag);

    const key = font.toLowerCase();
    let info = byFont.get(key);
    if (!info) {
      info = { font, tag, names: [name], latinProbeable: tagLatin, hasText: tagHasText };
      byFont.set(key, info);
    } else {
      if (!info.names.includes(name)) info.names.push(name);
      if (tagLatin) info.latinProbeable = true;
      if (tagHasText) info.hasText = true;
    }
  }

  return [...byFont.values()]
    .filter((e) => e.latinProbeable || e.hasText)
    .map((e) => ({
      font: e.font,
      tag: e.tag,
      name: e.names.join(', '),
    }));
}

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

  // Emit hidden metadata for fwmd-preview.js so it can warn only about explicitly declared fonts.
  parser.core.ruler.after('fwmd_shift_map', 'fwmd_declared_fonts', (state) => {
    if (!state.md.options.html) return;
    const ctx = (state.env as { fwmd?: Ctx }).fwmd;
    if (!ctx) return;
    const declared = collectPreviewDeclaredFonts(ctx, state.tokens);
    if (declared.length === 0) return;
    const tok = new state.Token('html_block', '', 0);
    tok.content = `<div class="fwmd-declared-fonts" hidden data-fonts="${escapeHtmlAttr(JSON.stringify(declared))}"></div>\n`;
    state.tokens.push(tok);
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
