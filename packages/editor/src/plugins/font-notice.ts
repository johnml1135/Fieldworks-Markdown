import { wsEntries, type Meta, type WsProps } from 'markdown-it-fwmd/ws';
import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { ReplaceAroundStep } from 'prosemirror-transform';
import type { EditorView } from 'prosemirror-view';
import { languageOf } from '../attrs.js';
import { parseGlossTiers } from '../gloss-model.js';
import type { WritingSystemOverride } from '../host.js';
import { loadedSince } from '../meta.js';
import { getMetaDefaults, normalizeHostWs, resolveWsTag, type MetaDefaults } from '../ws-resolve.js';
import { changedRanges, mapSteps, mergeRanges, type Range } from './changed-ranges.js';
import {
  appendSample,
  type DeclaredFont,
  declaredFontFor,
  dismissFonts,
  fontNoticeElement,
  isFontAvailable,
  missingFonts,
  needsDocumentSample,
  sessionDismissedFonts,
} from '../font-check.js';
import {
  blockLanguageOf,
  getMetaFromState,
  languageMark,
  wsDecorationsPluginKey,
} from './ws-decorations.js';

export {
  DEFAULT_FONT_SAMPLE,
  DISMISSED_FONTS_STORAGE_KEY,
  type DeclaredFont,
  type FontProbeDeps,
  formatMissingFontMessage,
  isFontAvailable,
  primaryFontFamily,
} from '../font-check.js';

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
  const result = declaredFontFor(tag, ctx.fmMap, ctx.fmIds, ctx.hostMap, ctx.hostIds);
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
          if (parsed.hasLc) {
            onRef(parsed.lcTag ?? defaults.vernacular, parsed.words.flatMap((w) => w.morphs.map((m) => m.lc ?? '')).join(''));
          }
          onRef(parsed.geTag ?? defaults.analysis, parsed.words.flatMap((w) => w.morphs.map((m) => m.ge)).join(''));
        }
        if (parsed.hasPs) {
          onRef(parsed.psTag ?? defaults.analysis, parsed.words.flatMap((w) => w.morphs.map((m) => m.ps ?? '')).join(''));
        }
        if (parsed.hasWg) {
          onRef(parsed.wgTag ?? defaults.analysis, parsed.words.map((w) => w.wg ?? '').join(''));
        }
        if (parsed.hasWc) {
          onRef(parsed.wcTag ?? defaults.analysis, parsed.words.map((w) => w.wc ?? '').join(''));
        }
        if (parsed.hasWt) {
          onRef(parsed.wtTag ?? defaults.analysis, parsed.words.map((w) => w.wt ?? '').join(''));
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

const declarationSignature = (declared: readonly DeclaredFont[]): string =>
  declared.map((d) => `${d.font.toLowerCase()}\0${d.tag}\0${d.name}\0${d.sample ? '1' : '0'}\0${d.deferProbe ? '1' : '0'}`).join('\n');

export function createFontNoticeController(view: EditorView, options: FontNoticePluginOptions = {}): FontNoticeController {
  const doc = view.dom.ownerDocument;
  const dismissed = options.dismissed ?? sessionDismissedFonts();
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
    const aside = fontNoticeElement(doc, missing, () => {
      dismissFonts(dismissed, missing);
      removeBanner();
    });
    if (bannerEl) bannerEl.replaceWith(aside);
    else parent.insertBefore(aside, view.dom);
    bannerEl = aside;
  };

  const probeAndRender = (declared: readonly DeclaredFont[]) => {
    const checkFn = options.checkFont ?? ((font: string, sample: string) => isFontAvailable(font, sample, { doc }));
    renderBanner(missingFonts(declared.filter((e) => !e.deferProbe), dismissed, checkFn));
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
