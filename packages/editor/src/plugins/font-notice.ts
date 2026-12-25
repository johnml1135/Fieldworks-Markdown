import { matchWritingSystem, type Meta, parseFrontMatter, wsEntries, type WsProps } from 'markdown-it-fwmd/ws';
import type { Mark, Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { languageOf } from '../attrs.js';
import { parseGlossTiers } from '../gloss-model.js';
import type { WritingSystemOverride } from '../host.js';
import { loadedSince } from '../meta.js';
import { displayNameForTag } from '../ws-label.js';
import { getMetaDefaults } from '../ws-resolve.js';
import { blockLanguageOf, escapeCssFontName, wsDecorationsPluginKey } from './ws-decorations.js';

export const DEFAULT_FONT_SAMPLE = 'mmmmmmmmmmlli1234567890';
export const DISMISSED_FONTS_STORAGE_KEY = 'fwmd.dismissedFonts';

const BASE_FONTS = ['monospace', 'sans-serif', 'serif'] as const;
const WIDTH_EPSILON = 0.1;
const MAX_SAMPLE_CHARS = 24;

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

export interface DeclaredFont {
  /** Sanitized primary font family name. */
  font: string;
  /** First BCP 47 tag referencing this declared font. */
  tag: string;
  /** Display name(s) of the writing system(s) using this font. */
  name: string;
  /** Short non-whitespace sample text taken from the document for script-specific probing. */
  sample: string;
}

export interface FontProbeContext {
  font: string;
  measureText(text: string): { width: number };
}

export interface FontProbeCanvas {
  getContext(id: '2d'): FontProbeContext | null;
}

export interface FontFaceLike {
  family: string;
  status: string;
}

export interface FontFaceSetLike {
  ready?: Promise<unknown>;
  forEach?: (cb: (face: FontFaceLike) => void) => void;
  [Symbol.iterator]?: () => Iterator<FontFaceLike>;
}

export interface FontProbeDeps {
  doc?: Document;
  fonts?: FontFaceSetLike | null;
  createCanvas?: () => FontProbeCanvas | null;
}

export interface FontNoticePluginOptions {
  getHostWs?: () => Record<string, WritingSystemOverride>;
  /** Optional probe override (primarily for deterministic tests). */
  checkFont?: (font: string, sample: string) => boolean;
  /** Optional session-scoped dismissed set override (defaults to module set backed by sessionStorage). */
  dismissed?: Set<string>;
}

export interface FontNoticeController {
  check(state: EditorState, hostWs?: Record<string, WritingSystemOverride>): void;
  destroy(): void;
}

const canvasCtxCache = new WeakMap<Document, FontProbeContext | null>();
const sessionDismissed = new Set<string>();
let sessionLoaded = false;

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

/**
 * Extracts the first non-generic CSS font family name from a declared `font` value
 * (handling quoted names and comma-separated fallback lists). Returns `null` when
 * the value is empty or names only generic CSS families.
 */
export function primaryFontFamily(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  for (const part of splitFontList(raw)) {
    const unquoted = stripOuterQuotes(part);
    if (!unquoted) continue;
    if (GENERIC_FONT_FAMILIES.has(unquoted.toLowerCase())) continue;
    const safe = escapeCssFontName(unquoted).trim();
    if (!safe || GENERIC_FONT_FAMILIES.has(safe.toLowerCase())) continue;
    return safe;
  }
  return null;
}

function getProbeContext(deps?: FontProbeDeps): FontProbeContext | null {
  if (deps?.createCanvas) {
    try {
      const canvas = deps.createCanvas();
      return canvas?.getContext('2d') ?? null;
    } catch {
      return null;
    }
  }
  const doc = deps?.doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc) return null;
  if (canvasCtxCache.has(doc)) return canvasCtxCache.get(doc) ?? null;
  let ctx: FontProbeContext | null = null;
  try {
    const canvas = doc.createElement('canvas');
    ctx = canvas?.getContext?.('2d') ?? null;
  } catch {
    ctx = null;
  }
  canvasCtxCache.set(doc, ctx);
  return ctx;
}

function isLoadedFontFace(fonts: FontFaceSetLike | null | undefined, lowerFont: string): boolean {
  if (!fonts) return false;
  let matched = false;
  const check = (face: FontFaceLike | undefined | null) => {
    if (matched || !face || face.status !== 'loaded' || typeof face.family !== 'string') return;
    if (stripOuterQuotes(face.family).toLowerCase() === lowerFont) {
      matched = true;
    }
  };
  try {
    if (typeof fonts[Symbol.iterator] === 'function') {
      for (const face of fonts as Iterable<FontFaceLike>) check(face);
    } else if (typeof fonts.forEach === 'function') {
      fonts.forEach(check);
    }
  } catch {
    return false;
  }
  return matched;
}

function nonWhitespaceSample(text: string): string {
  return [...text.replace(/\s+/g, '')].slice(0, MAX_SAMPLE_CHARS).join('');
}

/**
 * Checks whether an OS or web font is actually installed/loaded.
 * Fails open (`true`) in environments without real canvas font metrics (e.g., JSDOM).
 */
export function isFontAvailable(
  fontName: string,
  sampleText?: string,
  deps?: FontProbeDeps,
): boolean {
  const safeFont = primaryFontFamily(fontName);
  if (!safeFont) return true;

  const doc = deps?.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const fonts =
    deps && 'fonts' in deps
      ? deps.fonts
      : ((doc as unknown as { fonts?: FontFaceSetLike } | undefined)?.fonts ?? null);

  if (isLoadedFontFace(fonts, safeFont.toLowerCase())) {
    return true;
  }

  const ctx = getProbeContext(deps);
  if (!ctx) return true;

  const extra = sampleText ? nonWhitespaceSample(sampleText) : '';
  const sample = extra ? DEFAULT_FONT_SAMPLE + extra : DEFAULT_FONT_SAMPLE;

  try {
    for (const base of BASE_FONTS) {
      ctx.font = `72px ${base}`;
      const baseWidth = ctx.measureText(sample).width;
      if (!Number.isFinite(baseWidth) || baseWidth <= 0) return true;

      ctx.font = `72px "${safeFont}", ${base}`;
      const testWidth = ctx.measureText(sample).width;
      if (!Number.isFinite(testWidth) || testWidth <= 0) return true;

      if (Math.abs(testWidth - baseWidth) > WIDTH_EPSILON) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function readMetaRaw(doc: PmNode): string | null {
  if (doc.childCount > 0 && doc.child(0).type.name === 'front_matter') {
    return String(doc.child(0).attrs.raw || '');
  }
  return null;
}

function normalizeHostWs(
  hostWs?: Record<string, WritingSystemOverride>,
): Record<string, WritingSystemOverride> {
  const out: Record<string, WritingSystemOverride> = {};
  if (!hostWs) return out;
  for (const [tag, props] of Object.entries(hostWs)) {
    if (props && typeof props === 'object') {
      out[tag.toLowerCase()] = props;
    }
  }
  return out;
}

function innermostLangMark(marks: readonly Mark[]): Mark | null {
  let found: Mark | null = null;
  for (const m of marks) {
    if (languageOf(m.attrs) && (!found || (m.attrs.nest ?? 0) >= (found.attrs.nest ?? 0))) {
      found = m;
    }
  }
  return found;
}

function resolveAttrTag(
  attrs: { lang?: string | null; via?: 'v' | 'a' | null },
  defaults: { vernacular?: string; analysis?: string },
): string | null {
  if (attrs.lang && attrs.lang.length > 0) return attrs.lang;
  if (attrs.via === 'v') return defaults.vernacular ?? null;
  if (attrs.via === 'a') return defaults.analysis ?? null;
  return null;
}

function findDeclaredFont(
  tag: string,
  fmMap: Record<string, WsProps>,
  hostMap: Record<string, WritingSystemOverride>,
): { font: string; name: string } | null {
  const fmMatch = matchWritingSystem(tag, Object.keys(fmMap));
  const hostMatch = matchWritingSystem(tag, Object.keys(hostMap));
  const fmEntry = fmMatch.id !== undefined ? fmMap[fmMatch.id] : undefined;
  const hostEntry = hostMatch.id !== undefined ? hostMap[hostMatch.id] : undefined;

  // Front matter wins over hostWs. Never check built-in SCRIPT_FONT defaults.
  const rawFont = fmEntry?.font || hostEntry?.font;
  if (!rawFont) return null;
  const font = primaryFontFamily(rawFont);
  if (!font) return null;

  // Name follows ADR 0005 without borrowing across a different region.
  const fmName = fmMatch.reason !== 'region-ignored' ? fmEntry?.name : undefined;
  const hostName = hostMatch.reason !== 'region-ignored' ? hostEntry?.name : undefined;
  const name = fmName || hostName || displayNameForTag(tag) || tag;
  return { font, name };
}

/**
 * Collects explicitly declared, non-generic fonts (front matter `writing-systems` and `hostWs`)
 * for writing systems referenced by the document's front matter or content.
 * Built-in `SCRIPT_FONT` defaults and unused `hostWs` writing systems are never included.
 */
export function collectDeclaredFonts(
  doc: PmNode,
  meta?: Meta | null,
  hostWs?: Record<string, WritingSystemOverride>,
): DeclaredFont[] {
  const fmMap = wsEntries(meta ?? null);
  const hostMap = normalizeHostWs(hostWs);
  const defaults = getMetaDefaults(meta);

  const referenced = new Map<string, { tag: string; sample: string }>();
  const addRef = (rawTag: string | null | undefined, text?: string) => {
    const tag = rawTag?.trim();
    if (!tag) return;
    const key = tag.toLowerCase();
    let entry = referenced.get(key);
    if (!entry) {
      entry = { tag, sample: '' };
      referenced.set(key, entry);
    }
    if (text && entry.sample.length < MAX_SAMPLE_CHARS) {
      const cleaned = text.replace(/\s+/g, '');
      if (cleaned) {
        entry.sample = [...(entry.sample + cleaned)].slice(0, MAX_SAMPLE_CHARS).join('');
      }
    }
  };

  addRef(defaults.vernacular);
  addRef(defaults.analysis);
  for (const key of Object.keys(fmMap)) {
    addRef(key);
  }

  const walk = (node: PmNode, inheritedLang: string | null) => {
    if (node.type.name === 'front_matter') return;
    if (node.type.name === 'gloss_block') {
      const own = blockLanguageOf(node);
      if (own) addRef(resolveAttrTag(own, defaults));
      const parsed = parseGlossTiers(String(node.attrs.raw || ''), defaults);
      if (parsed.ok) {
        addRef(parsed.txTag ?? defaults.vernacular, parsed.words.map((w) => w.tx).join(''));
        if (parsed.hasMorphemes) {
          addRef(
            parsed.mbTag ?? defaults.vernacular,
            parsed.words.flatMap((w) => w.morphs.map((m) => m.mb)).join(''),
          );
          addRef(
            parsed.geTag ?? defaults.analysis,
            parsed.words.flatMap((w) => w.morphs.map((m) => m.ge)).join(''),
          );
        }
        if (parsed.hasPs) {
          addRef(
            parsed.psTag ?? defaults.analysis,
            parsed.words.flatMap((w) => w.morphs.map((m) => m.ps ?? '')).join(''),
          );
        }
        for (const ft of parsed.freeTiers) {
          addRef(ft.tag ?? defaults.analysis, ft.text);
        }
      }
      return;
    }

    const own = blockLanguageOf(node);
    const ownLang = own ? resolveAttrTag(own, defaults) : null;
    const effectiveBlockLang = ownLang ?? inheritedLang;
    if (ownLang) {
      const alt = node.isInline && typeof node.attrs.alt === 'string' ? node.attrs.alt : undefined;
      addRef(ownLang, alt);
    }

    if (node.isInline) {
      const mark = innermostLangMark(node.marks);
      const markLang = mark ? resolveAttrTag(languageOf(mark.attrs)!, defaults) : null;
      const targetLang = markLang ?? effectiveBlockLang;
      if (targetLang && node.isText) {
        addRef(targetLang, node.text);
      } else if (markLang) {
        addRef(markLang);
      }
      return;
    }

    for (let i = 0; i < node.childCount; i++) {
      walk(node.child(i), effectiveBlockLang);
    }
  };

  walk(doc, null);

  const byFont = new Map<string, { font: string; tag: string; names: string[]; sample: string }>();
  for (const { tag, sample } of referenced.values()) {
    const resolved = findDeclaredFont(tag, fmMap, hostMap);
    if (!resolved) continue;
    const fontKey = resolved.font.toLowerCase();
    let entry = byFont.get(fontKey);
    if (!entry) {
      entry = { font: resolved.font, tag, names: [resolved.name], sample: '' };
      byFont.set(fontKey, entry);
    } else if (!entry.names.includes(resolved.name)) {
      entry.names.push(resolved.name);
    }
    if (sample && entry.sample.length < MAX_SAMPLE_CHARS) {
      entry.sample = [...(entry.sample + sample)].slice(0, MAX_SAMPLE_CHARS).join('');
    }
  }

  return [...byFont.values()].map((e) => ({
    font: e.font,
    tag: e.tag,
    name: e.names.join(', '),
    sample: e.sample,
  }));
}

function getDefaultDismissedSet(): Set<string> {
  if (!sessionLoaded) {
    sessionLoaded = true;
    try {
      const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(DISMISSED_FONTS_STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string' && item) sessionDismissed.add(item.toLowerCase());
          }
        }
      }
    } catch {
      // sessionStorage may be unavailable or restricted in webviews.
    }
  }
  return sessionDismissed;
}

function persistDefaultDismissedSet(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(DISMISSED_FONTS_STORAGE_KEY, JSON.stringify([...sessionDismissed]));
    }
  } catch {
    // Ignore storage errors; in-memory sessionDismissed still deduplicates.
  }
}

export function formatMissingFontMessage(entry: Pick<DeclaredFont, 'font' | 'name' | 'tag'>): string {
  return `Missing font: "${entry.font}" (${entry.name || entry.tag}) is not installed on this machine.`;
}

function declarationSignature(declared: readonly DeclaredFont[]): string {
  return declared.map((d) => `${d.font.toLowerCase()}\0${d.tag}\0${d.name}`).join('\n');
}

export function createFontNoticeController(
  view: EditorView,
  options: FontNoticePluginOptions = {},
): FontNoticeController {
  const doc = view.dom.ownerDocument;
  const usingDefaultDismissed = !options.dismissed;
  const dismissed = options.dismissed ?? getDefaultDismissedSet();
  let bannerEl: HTMLElement | null = null;
  let lastSignature: string | null = null;
  let runId = 0;
  let destroyed = false;

  const removeBanner = () => {
    if (bannerEl) {
      bannerEl.remove();
      bannerEl = null;
    }
  };

  const renderBanner = (missing: DeclaredFont[]) => {
    if (missing.length === 0) {
      removeBanner();
      return;
    }
    const parent = view.dom.parentNode as HTMLElement | null;
    if (!parent) return;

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

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'fwmd-font-notice-dismiss';
    dismissBtn.setAttribute('aria-label', 'Dismiss missing font notice');
    dismissBtn.title = 'Dismiss';
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', () => {
      for (const entry of missing) {
        dismissed.add(entry.font.toLowerCase());
      }
      if (usingDefaultDismissed) persistDefaultDismissedSet();
      removeBanner();
    });

    aside.appendChild(list);
    aside.appendChild(dismissBtn);

    if (bannerEl) {
      bannerEl.replaceWith(aside);
    } else {
      parent.insertBefore(aside, view.dom);
    }
    bannerEl = aside;
  };

  const probeAndRender = (declared: DeclaredFont[]) => {
    const checkFn =
      options.checkFont ??
      ((font: string, sample: string) => isFontAvailable(font, sample, { doc }));
    const missing = declared.filter(
      (entry) => !dismissed.has(entry.font.toLowerCase()) && !checkFn(entry.font, entry.sample),
    );
    renderBanner(missing);
  };

  const check = (state: EditorState, explicitHostWs?: Record<string, WritingSystemOverride>) => {
    if (destroyed) return;
    const rawFm = readMetaRaw(state.doc);
    const meta = rawFm !== null ? parseFrontMatter(rawFm).frontMatter : null;
    const hostWs =
      explicitHostWs ??
      wsDecorationsPluginKey.getState(state)?.hostWs ??
      options.getHostWs?.();
    const declared = collectDeclaredFonts(state.doc, meta, hostWs);
    const signature = declarationSignature(declared);
    if (signature === lastSignature) return;
    lastSignature = signature;

    const myRun = ++runId;
    if (declared.length === 0) {
      removeBanner();
      return;
    }

    const fonts = (doc as unknown as { fonts?: FontFaceSetLike }).fonts;
    if (!options.checkFont && fonts?.ready && typeof fonts.ready.then === 'function') {
      void fonts.ready.then(
        () => {
          if (destroyed || myRun !== runId) return;
          probeAndRender(declared);
        },
        () => {
          if (destroyed || myRun !== runId) return;
          probeAndRender(declared);
        },
      );
      return;
    }

    probeAndRender(declared);
  };

  return {
    check,
    destroy() {
      destroyed = true;
      runId++;
      removeBanner();
    },
  };
}

export const fontNoticePluginKey = new PluginKey('fwmd-font-notice');

export function fontNoticePlugin(options: FontNoticePluginOptions = {}): Plugin {
  return new Plugin({
    key: fontNoticePluginKey,
    view(editorView) {
      const controller = createFontNoticeController(editorView, options);
      controller.check(editorView.state);
      return {
        update(view, prevState) {
          const prevHostWs = wsDecorationsPluginKey.getState(prevState)?.hostWs;
          const nextHostWs = wsDecorationsPluginKey.getState(view.state)?.hostWs;
          if (
            view.state.doc !== prevState.doc ||
            prevHostWs !== nextHostWs ||
            loadedSince(view.state, prevState)
          ) {
            controller.check(view.state, nextHostWs);
          }
        },
        destroy() {
          controller.destroy();
        },
      };
    },
  });
}
