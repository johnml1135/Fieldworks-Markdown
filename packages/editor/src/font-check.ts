// Is a declared font here, and what the notice says when it is not. The Rich Text Editor and the Markdown preview
// script both use this, so it takes nothing from ProseMirror.
import { matchWritingSystem, resolveWs, type WsProps } from 'markdown-it-fwmd/ws';
import { displayNameForTag } from './ws-label.js';

export const DEFAULT_FONT_SAMPLE = 'mmmmmmmmmmlli1234567890';
export const DISMISSED_FONTS_STORAGE_KEY = 'fwmd.dismissedFonts';
const BASE_FONTS = ['monospace', 'sans-serif', 'serif'] as const;
const WIDTH_EPSILON = 0.1;
const MAX_SAMPLE_CHARS = 24;
const GENERIC_FONT_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'emoji', 'math', 'fangsong',
]);

export interface DeclaredFont {
  font: string;
  tag: string;
  name: string;
  sample: string;
  /** True when only non-Latin tag(s) use this font and the document has no sample text yet. */
  deferProbe?: boolean;
}

export interface FontProbeDeps {
  doc?: Document;
  fonts?: Iterable<Pick<FontFace, 'family' | 'status'>> | null;
  createCanvas?: () => { getContext(id: '2d'): { font: string; measureText(text: string): { width: number } } | null } | null;
}

/** Takes out what could end a CSS string or declaration. */
export function escapeCssFontName(font: string): string {
  return font.replace(/[\u0000-\u001f\u007f'"\\;<>&{}]/g, '');
}

const canvasCtxCache = new WeakMap<Document, CanvasRenderingContext2D | null>();
const sessionDismissed = new Set<string>();
let sessionLoaded = false;

const stripOuterQuotes = (value: string): string => {
  const s = value.trim();
  const q = s[0];
  return s.length >= 2 && (q === '"' || q === "'") && s[s.length - 1] === q ? s.slice(1, -1).trim() : s;
};

/**
 * Extracts the first non-generic CSS font family name from a declared `font` value
 * (handling quoted names and comma-separated fallback lists).
 */
export function primaryFontFamily(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  for (const part of raw.match(/(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^,])+/g) ?? []) {
    const unquoted = stripOuterQuotes(part);
    if (!unquoted || GENERIC_FONT_FAMILIES.has(unquoted.toLowerCase())) continue;
    const safe = escapeCssFontName(unquoted).trim();
    if (safe && !GENERIC_FONT_FAMILIES.has(safe.toLowerCase())) return safe;
  }
  return null;
}

function getProbeContext(deps?: FontProbeDeps) {
  if (deps?.createCanvas) {
    try { return deps.createCanvas()?.getContext('2d') ?? null; } catch { return null; }
  }
  const doc = deps?.doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc) return null;
  if (canvasCtxCache.has(doc)) return canvasCtxCache.get(doc) ?? null;
  let ctx: CanvasRenderingContext2D | null = null;
  try { ctx = doc.createElement('canvas')?.getContext?.('2d') ?? null; } catch { ctx = null; }
  canvasCtxCache.set(doc, ctx);
  return ctx;
}

function isLoadedFontFace(fonts: FontProbeDeps['fonts'], lowerFont: string): boolean {
  if (!fonts) return false;
  try {
    for (const face of fonts) {
      if (face?.status === 'loaded' && typeof face.family === 'string' && stripOuterQuotes(face.family).toLowerCase() === lowerFont) {
        return true;
      }
    }
  } catch { /* ignore broken FontFaceSet iterables */ }
  return false;
}

export function appendSample(cur: string, text: string | undefined): string {
  if (!text || cur.length >= MAX_SAMPLE_CHARS) return cur;
  const cleaned = text.replace(/\s+/g, '');
  return cleaned ? [...(cur + cleaned)].slice(0, MAX_SAMPLE_CHARS).join('') : cur;
}

/**
 * Checks whether an OS or web font is actually installed/loaded.
 * Fails open (`true`) in environments without real canvas font metrics (e.g., JSDOM).
 */
export function isFontAvailable(fontName: string, sampleText?: string, deps?: FontProbeDeps): boolean {
  const safeFont = primaryFontFamily(fontName);
  if (!safeFont) return true;
  const doc = deps?.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const fonts = deps && 'fonts' in deps ? deps.fonts : (doc?.fonts ?? null);
  if (isLoadedFontFace(fonts, safeFont.toLowerCase())) return true;
  const ctx = getProbeContext(deps);
  if (!ctx) return true;

  const extra = appendSample('', sampleText);
  const sample = extra ? DEFAULT_FONT_SAMPLE + extra : DEFAULT_FONT_SAMPLE;
  try {
    for (const base of BASE_FONTS) {
      ctx.font = `72px ${base}`;
      const baseWidth = ctx.measureText(sample).width;
      ctx.font = `72px "${safeFont}", ${base}`;
      const testWidth = ctx.measureText(sample).width;
      if (!Number.isFinite(baseWidth) || baseWidth <= 0 || !Number.isFinite(testWidth) || testWidth <= 0) return true;
      if (Math.abs(testWidth - baseWidth) > WIDTH_EPSILON) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/** Whether a tag's font is worth probing only once the document has text in it (a script Latin letters do not show). */
export function needsDocumentSample(tag: string): boolean {
  const { font } = resolveWs({}, tag);
  return font !== undefined && font !== 'Charis SIL';
}

/** The font and name the front matter and the host declare for a tag; the front matter wins. */
export function declaredFontFor(
  tag: string,
  fmMap: Record<string, WsProps>,
  fmIds: string[],
  hostMap: Record<string, Pick<WsProps, 'font' | 'name'>>,
  hostIds: string[],
): { font: string; name: string } | null {
  const fmMatch = matchWritingSystem(tag, fmIds);
  const hostMatch = matchWritingSystem(tag, hostIds);
  const fmEntry = fmMatch.id !== undefined ? fmMap[fmMatch.id] : undefined;
  const hostEntry = hostMatch.id !== undefined ? hostMap[hostMatch.id] : undefined;
  const font = primaryFontFamily(fmEntry?.font || hostEntry?.font);
  if (!font) return null;
  const fmName = fmMatch.reason !== 'region-ignored' ? fmEntry?.name : undefined;
  const hostName = hostMatch.reason !== 'region-ignored' ? hostEntry?.name : undefined;
  return { font, name: fmName || hostName || displayNameForTag(tag) || tag };
}

/** The fonts dismissed in this browser session, kept in sessionStorage where there is one. */
export function sessionDismissedFonts(): Set<string> {
  if (!sessionLoaded) {
    sessionLoaded = true;
    try {
      const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(DISMISSED_FONTS_STORAGE_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        for (const item of parsed) if (typeof item === 'string' && item) sessionDismissed.add(item.toLowerCase());
      }
    } catch { /* sessionStorage may be unavailable */ }
  }
  return sessionDismissed;
}

export function dismissFonts(dismissed: Set<string>, missing: readonly DeclaredFont[]): void {
  for (const entry of missing) dismissed.add(entry.font.toLowerCase());
  if (dismissed !== sessionDismissed) return;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(DISMISSED_FONTS_STORAGE_KEY, JSON.stringify([...dismissed]));
    }
  } catch { /* ignore storage errors */ }
}

export const missingFonts = (
  declared: readonly DeclaredFont[],
  dismissed: Set<string>,
  available: (font: string, sample: string) => boolean,
): DeclaredFont[] => declared.filter((e) => !dismissed.has(e.font.toLowerCase()) && !available(e.font, e.sample));

export const formatMissingFontMessage = (entry: Pick<DeclaredFont, 'font' | 'name' | 'tag'>): string =>
  `Missing font: "${entry.font}" (${entry.name || entry.tag}) is not installed on this machine.`;

/** The notice, not yet in the page. */
export function fontNoticeElement(doc: Document, missing: readonly DeclaredFont[], onDismiss: () => void): HTMLElement {
  const aside = doc.createElement('aside');
  aside.className = 'fwmd-font-notice';
  aside.setAttribute('role', 'status');
  aside.setAttribute('aria-live', 'polite');

  const list = doc.createElement('div');
  list.className = 'fwmd-font-notice-list';
  for (const entry of missing) {
    const item = doc.createElement('div');
    item.className = 'fwmd-font-notice-item';
    item.textContent = formatMissingFontMessage(entry);
    list.appendChild(item);
  }

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'fwmd-font-notice-dismiss';
  button.setAttribute('aria-label', 'Dismiss missing font notice');
  button.title = 'Dismiss';
  button.textContent = '×';
  button.addEventListener('click', onDismiss);

  aside.append(list, button);
  return aside;
}
