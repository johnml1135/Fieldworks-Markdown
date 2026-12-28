import { matchWritingSystem, resolveWs, wsEntries, type Meta, type WsProps } from 'markdown-it-fwmd/ws';
import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { ReplaceAroundStep } from 'prosemirror-transform';
import type { EditorView } from 'prosemirror-view';
import { languageOf } from '../attrs.js';
import { parseGlossTiers } from '../gloss-model.js';
import type { WritingSystemOverride } from '../host.js';
import { loadedSince } from '../meta.js';
import { displayNameForTag } from '../ws-label.js';
import { getMetaDefaults, normalizeHostWs, resolveWsTag, type MetaDefaults } from '../ws-resolve.js';
import { changedRanges, mapSteps, mergeRanges, type Range } from './changed-ranges.js';
import {
  blockLanguageOf,
  escapeCssFontName,
  getMetaFromState,
  languageMark,
  wsDecorationsPluginKey,
} from './ws-decorations.js';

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

export interface FontNoticePluginOptions {
  getHostWs?: () => Record<string, WritingSystemOverride>;
  /** Optional probe override (primarily for deterministic tests). */
  checkFont?: (font: string, sample: string) => boolean;
  /** Optional session-scoped dismissed set override (defaults to module set backed by sessionStorage). */
  dismissed?: Set<string>;
}

export interface FontNoticeController {
  check(state: EditorState, hostWs?: Record<string, WritingSystemOverride>): void;
  render(declared: readonly DeclaredFont[]): void;
  destroy(): void;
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

function appendSample(cur: string, text: string | undefined): string {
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

const needsDocumentSample = (tag: string): boolean => {
  const { font } = resolveWs({}, tag);
  return font !== undefined && font !== 'Charis SIL';
};

const fmRawOf = (doc: PmNode): string | null =>
  doc.childCount > 0 && doc.child(0).type.name === 'front_matter' ? String(doc.child(0).attrs.raw || '') : null;

interface DeclaredFontEntry { font: string; tag: string; names: string[]; sample: string; latinProbeable: boolean }
interface TagLookupContext {
  fmMap: Record<string, WsProps>;
  hostMap: Record<string, WritingSystemOverride>;
  fmIds: string[];
  hostIds: string[];
  defaults: MetaDefaults;
  tagFontCache: Map<string, { font: string; name: string } | null>;
}
interface FontNoticeState {
  ctx: TagLookupContext;
  byFont: Map<string, DeclaredFontEntry>;
  sampledTags: Set<string>;
  declared: DeclaredFont[];
  revision: number;
  fmRaw: string | null;
}

function lookupDeclaredFont(tag: string, ctx: TagLookupContext): { font: string; name: string } | null {
  const key = tag.toLowerCase();
  if (ctx.tagFontCache.has(key)) return ctx.tagFontCache.get(key) ?? null;
  const fmMatch = matchWritingSystem(tag, ctx.fmIds);
  const hostMatch = matchWritingSystem(tag, ctx.hostIds);
  const fmEntry = fmMatch.id !== undefined ? ctx.fmMap[fmMatch.id] : undefined;
  const hostEntry = hostMatch.id !== undefined ? ctx.hostMap[hostMatch.id] : undefined;
  const font = primaryFontFamily(fmEntry?.font || hostEntry?.font);
  if (!font) {
    ctx.tagFontCache.set(key, null);
    return null;
  }
  const fmName = fmMatch.reason !== 'region-ignored' ? fmEntry?.name : undefined;
  const hostName = hostMatch.reason !== 'region-ignored' ? hostEntry?.name : undefined;
  const result = { font, name: fmName || hostName || displayNameForTag(tag) || tag };
  ctx.tagFontCache.set(key, result);
  return result;
}

function walkRange(
  doc: PmNode,
  from: number,
  to: number,
  defaults: MetaDefaults,
  onRef: (tag: string | null | undefined, text?: string) => void,
): void {
  const stack: { end: number; lang: string | null }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'front_matter') return false;
    while (stack.length > 0 && pos >= stack[stack.length - 1].end) stack.pop();
    const parentLang = stack.length > 0 ? stack[stack.length - 1].lang : null;
    if (node.type.name === 'gloss_block') {
      const own = blockLanguageOf(node);
      if (own) onRef(resolveWsTag(own, defaults));
      const parsed = parseGlossTiers(String(node.attrs.raw || ''), defaults);
      if (parsed.ok) {
        onRef(parsed.txTag ?? defaults.vernacular, parsed.words.map((w) => w.tx).join(''));
        if (parsed.hasMorphemes) {
          onRef(parsed.mbTag ?? defaults.vernacular, parsed.words.flatMap((w) => w.morphs.map((m) => m.mb)).join(''));
          onRef(parsed.geTag ?? defaults.analysis, parsed.words.flatMap((w) => w.morphs.map((m) => m.ge)).join(''));
        }
        if (parsed.hasPs) {
          onRef(parsed.psTag ?? defaults.analysis, parsed.words.flatMap((w) => w.morphs.map((m) => m.ps ?? '')).join(''));
        }
        for (const ft of parsed.freeTiers) onRef(ft.tag ?? defaults.analysis, ft.text);
      }
      return false;
    }
    const own = blockLanguageOf(node);
    const ownLang = own ? resolveWsTag(own, defaults) : null;
    const effectiveLang = ownLang ?? parentLang;
    if (ownLang) onRef(ownLang, node.isInline && typeof node.attrs.alt === 'string' ? node.attrs.alt : undefined);
    if (node.isInline) {
      const mark = languageMark(node.marks);
      const markLang = mark ? resolveWsTag(languageOf(mark.attrs)!, defaults) : null;
      const targetLang = markLang ?? effectiveLang;
      if (targetLang && node.isText) onRef(targetLang, node.text);
      else if (markLang) onRef(markLang);
      return false;
    }
    stack.push({ end: pos + node.nodeSize, lang: effectiveLang });
    return true;
  });
}

const toDeclaredList = (byFont: Map<string, DeclaredFontEntry>): DeclaredFont[] =>
  [...byFont.values()].map((e) => ({
    font: e.font,
    tag: e.tag,
    name: e.names.join(', '),
    sample: e.sample,
    ...(!e.latinProbeable && !e.sample ? { deferProbe: true } : {}),
  }));

function buildFontNoticeState(
  doc: PmNode,
  meta: Meta | null,
  hostWs: Record<string, WritingSystemOverride>,
  revision: number,
): FontNoticeState {
  const fmMap = wsEntries(meta ?? null);
  const hostMap = normalizeHostWs(hostWs);
  const ctx: TagLookupContext = {
    fmMap, hostMap, fmIds: Object.keys(fmMap), hostIds: Object.keys(hostMap),
    defaults: getMetaDefaults(meta), tagFontCache: new Map(),
  };
  const byFont = new Map<string, DeclaredFontEntry>();
  const sampledTags = new Set<string>();
  const onRef = (rawTag: string | null | undefined, text?: string) => {
    const tag = rawTag?.trim();
    if (!tag) return;
    const resolved = lookupDeclaredFont(tag, ctx);
    if (!resolved) return;
    const fontKey = resolved.font.toLowerCase();
    let entry = byFont.get(fontKey);
    if (!entry) {
      entry = { font: resolved.font, tag, names: [resolved.name], sample: '', latinProbeable: false };
      byFont.set(fontKey, entry);
    } else if (!entry.names.includes(resolved.name)) {
      entry.names.push(resolved.name);
    }
    if (!entry.latinProbeable && !needsDocumentSample(tag)) entry.latinProbeable = true;
    entry.sample = appendSample(entry.sample, text);
    if (entry.sample) sampledTags.add(tag.toLowerCase());
  };
  onRef(ctx.defaults.vernacular);
  onRef(ctx.defaults.analysis);
  for (const key of ctx.fmIds) onRef(key);
  walkRange(doc, 0, doc.content.size, ctx.defaults, onRef);
  return { ctx, byFont, sampledTags, declared: toDeclaredList(byFont), revision, fmRaw: fmRawOf(doc) };
}

/**
 * Collects explicitly declared, non-generic fonts (front matter `writing-systems` and `hostWs`)
 * for writing systems referenced by the document's front matter or content.
 */
export function collectDeclaredFonts(
  doc: PmNode,
  meta?: Meta | null,
  hostWs?: Record<string, WritingSystemOverride>,
): DeclaredFont[] {
  return buildFontNoticeState(doc, meta ?? null, hostWs ?? {}, 0).declared;
}

function touchedRanges(tr: Transaction, newState: EditorState): Range[] {
  const max = newState.doc.content.size;
  const clamp = (pos: number) => Math.max(0, Math.min(max, pos));
  const out: Range[] = changedRanges([tr], newState);
  for (const { step, forth } of mapSteps([tr])) {
    // Its map covers only the wrapper's two ends, but a new `lang` on the wrapper is over all the text inside.
    if (step instanceof ReplaceAroundStep) {
      const map = step.getMap();
      out.push([clamp(forth.map(map.map(step.from, -1), -1)), clamp(forth.map(map.map(step.to, 1), 1))]);
      continue;
    }
    let mapped = false;
    step.getMap().forEach(() => { mapped = true; });
    if (mapped) continue;
    const s = step as { from?: unknown; to?: unknown; pos?: unknown };
    if (typeof s.from === 'number') {
      out.push([clamp(forth.map(s.from, -1)), clamp(forth.map(typeof s.to === 'number' ? s.to : s.from, 1))]);
    } else if (typeof s.pos === 'number') {
      const p = clamp(forth.map(s.pos, -1));
      const node = newState.doc.nodeAt(p);
      out.push([p, Math.min(max, p + (node ? node.nodeSize : 1))]);
    }
  }
  return mergeRanges(out);
}

function getDefaultDismissedSet(): Set<string> {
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

export const formatMissingFontMessage = (entry: Pick<DeclaredFont, 'font' | 'name' | 'tag'>): string =>
  `Missing font: "${entry.font}" (${entry.name || entry.tag}) is not installed on this machine.`;

const declarationSignature = (declared: readonly DeclaredFont[]): string =>
  declared.map((d) => `${d.font.toLowerCase()}\0${d.tag}\0${d.name}\0${d.sample ? '1' : '0'}\0${d.deferProbe ? '1' : '0'}`).join('\n');

export function createFontNoticeController(view: EditorView, options: FontNoticePluginOptions = {}): FontNoticeController {
  const doc = view.dom.ownerDocument;
  const usingDefaultDismissed = !options.dismissed;
  const dismissed = options.dismissed ?? getDefaultDismissedSet();
  let bannerEl: HTMLElement | null = null;
  let lastSignature: string | null = null;
  let runId = 0;
  let destroyed = false;

  const removeBanner = () => {
    bannerEl?.remove();
    bannerEl = null;
  };

  const renderBanner = (missing: DeclaredFont[]) => {
    if (missing.length === 0) return removeBanner();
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
      for (const entry of missing) dismissed.add(entry.font.toLowerCase());
      if (usingDefaultDismissed) {
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(DISMISSED_FONTS_STORAGE_KEY, JSON.stringify([...sessionDismissed]));
          }
        } catch { /* ignore storage errors */ }
      }
      removeBanner();
    });

    aside.append(list, dismissBtn);
    if (bannerEl) bannerEl.replaceWith(aside);
    else parent.insertBefore(aside, view.dom);
    bannerEl = aside;
  };

  const probeAndRender = (declared: readonly DeclaredFont[]) => {
    const checkFn = options.checkFont ?? ((font: string, sample: string) => isFontAvailable(font, sample, { doc }));
    renderBanner(declared.filter((e) => !e.deferProbe && !dismissed.has(e.font.toLowerCase()) && !checkFn(e.font, e.sample)));
  };

  const render = (declared: readonly DeclaredFont[]) => {
    if (destroyed) return;
    const signature = declarationSignature(declared);
    if (signature === lastSignature) return;
    lastSignature = signature;
    const myRun = ++runId;
    if (declared.length === 0) return removeBanner();
    const fonts = doc.fonts;
    if (!options.checkFont && fonts?.ready && typeof fonts.ready.then === 'function') {
      const run = () => { if (!destroyed && myRun === runId) probeAndRender(declared); };
      void fonts.ready.then(run, run);
      return;
    }
    probeAndRender(declared);
  };

  const check = (state: EditorState, explicitHostWs?: Record<string, WritingSystemOverride>) => {
    if (destroyed) return;
    const pluginState = fontNoticePluginKey.getState(state);
    if (pluginState && !explicitHostWs) return render(pluginState.declared);
    const hostWs = explicitHostWs ?? wsDecorationsPluginKey.getState(state)?.hostWs ?? options.getHostWs?.();
    render(collectDeclaredFonts(state.doc, getMetaFromState(state), hostWs));
  };

  return { check, render, destroy() { destroyed = true; runId++; removeBanner(); } };
}

export const fontNoticePluginKey = new PluginKey<FontNoticeState>('fwmd-font-notice');

export function fontNoticePlugin(options: FontNoticePluginOptions = {}): Plugin<FontNoticeState> {
  return new Plugin<FontNoticeState>({
    key: fontNoticePluginKey,
    state: {
      init(_config, instance) {
        const ws = wsDecorationsPluginKey.getState(instance);
        return buildFontNoticeState(instance.doc, ws ? ws.meta : getMetaFromState(instance), ws?.hostWs ?? options.getHostWs?.() ?? {}, 0);
      },
      apply(tr, prev, oldState, newState) {
        const nextWs = wsDecorationsPluginKey.getState(newState);
        const prevWs = wsDecorationsPluginKey.getState(oldState);
        const reloaded = loadedSince(newState, oldState);
        const hostWsChanged = nextWs ? nextWs.hostWs !== prevWs?.hostWs : false;
        const metaChanged = nextWs ? nextWs.meta !== prevWs?.meta : fmRawOf(newState.doc) !== prev.fmRaw;
        if (reloaded || hostWsChanged || metaChanged) {
          return buildFontNoticeState(
            newState.doc,
            nextWs ? nextWs.meta : getMetaFromState(newState),
            nextWs?.hostWs ?? options.getHostWs?.() ?? prev.ctx.hostMap,
            prev.revision + 1,
          );
        }
        if (!tr.docChanged) return prev;

        let byFont = prev.byFont;
        let sampledTags = prev.sampledTags;
        let dirty = false;
        const onRef = (rawTag: string | null | undefined, text?: string) => {
          const tag = rawTag?.trim();
          if (!tag) return;
          const lower = tag.toLowerCase();
          if (sampledTags.has(lower)) return;
          const resolved = lookupDeclaredFont(tag, prev.ctx);
          if (!resolved) return;
          const fontKey = resolved.font.toLowerCase();
          const cur = byFont.get(fontKey);
          const nextSample = cur?.sample ? cur.sample : appendSample('', text);
          const needsLatin = !!cur && !cur.latinProbeable && !needsDocumentSample(tag);
          if (cur && cur.names.includes(resolved.name) && !needsLatin && !(nextSample && !cur.sample)) {
            if (cur.sample) sampledTags.add(lower);
            return;
          }
          if (!dirty) {
            byFont = new Map([...prev.byFont.entries()].map(([k, v]) => [k, { ...v, names: [...v.names] }]));
            sampledTags = new Set(prev.sampledTags);
            dirty = true;
          }
          let entry = byFont.get(fontKey);
          if (!entry) {
            entry = { font: resolved.font, tag, names: [resolved.name], sample: '', latinProbeable: false };
            byFont.set(fontKey, entry);
          } else if (!entry.names.includes(resolved.name)) {
            entry.names.push(resolved.name);
          }
          if (!entry.latinProbeable && !needsDocumentSample(tag)) entry.latinProbeable = true;
          if (!entry.sample && nextSample) entry.sample = nextSample;
          if (entry.sample) sampledTags.add(lower);
        };

        for (const [from, to] of touchedRanges(tr, newState)) {
          if (from < to) walkRange(newState.doc, from, to, prev.ctx.defaults, onRef);
        }
        return dirty ? { ...prev, byFont, sampledTags, declared: toDeclaredList(byFont), revision: prev.revision + 1 } : prev;
      },
    },
    view(editorView) {
      const controller = createFontNoticeController(editorView, options);
      controller.render(fontNoticePluginKey.getState(editorView.state)?.declared ?? []);
      return {
        update(view, prevState) {
          const prev = fontNoticePluginKey.getState(prevState);
          const next = fontNoticePluginKey.getState(view.state);
          if (!prev || !next || prev.revision !== next.revision) controller.render(next?.declared ?? []);
        },
        destroy() { controller.destroy(); },
      };
    },
  });
}
