import {
  matchWritingSystem,
  resolveWs,
  wsEntries,
  type KeyboardRef,
  type Meta,
} from 'markdown-it-fwmd/ws';
import type { ActiveSpanInfo, WritingSystemOverride } from './host.js';

export interface EffectiveWs {
  tag: string;
  name?: string;
  font?: string;
  direction?: 'ltr' | 'rtl';
  fontSizeScale?: number;
  keyboard?: string;
  keyboardRef?: KeyboardRef;
}

export interface MetaDefaults {
  vernacular?: string;
  analysis?: string;
}

export function getMetaDefaults(meta: Meta | null | undefined): MetaDefaults {
  if (!meta || typeof meta !== 'object') return {};
  const v = meta['vernacular'];
  const a = meta['analysis'];
  return {
    vernacular: typeof v === 'string' && v.length > 0 ? v : undefined,
    analysis: typeof a === 'string' && a.length > 0 ? a : undefined,
  };
}

export function normalizeHostWs(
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

export interface WsResolver {
  readonly defaults: MetaDefaults;
  resolve(tag: string): EffectiveWs;
  resolveElement(attrs: {
    lang?: string | null;
    via?: 'v' | 'a' | null;
    dir?: string | null;
  }): {
    resolved: EffectiveWs | null;
    active: ActiveSpanInfo | null;
    effectiveDir: 'ltr' | 'rtl' | null;
  };
}

export function resolveWsTag(
  attrs: { lang?: string | null; via?: 'v' | 'a' | null },
  defaults: MetaDefaults,
): string | null {
  const via = attrs.via === 'v' || attrs.via === 'a' ? attrs.via : null;
  return (
    (attrs.lang && attrs.lang.length > 0 ? attrs.lang : null) ??
    (via === 'v' ? defaults.vernacular ?? null : via === 'a' ? defaults.analysis ?? null : null)
  );
}

/**
 * Builds a reusable resolver implementing:
 * front matter `writing-systems` > host `writingSystems` > `markdown-it-fwmd/ws` defaults (per property), each
 * source matched by `matchWritingSystem`.
 */
export function createWsResolver(
  meta?: Meta | null,
  hostWs?: Record<string, WritingSystemOverride>,
): WsResolver {
  const fmMap = wsEntries(meta ?? null);
  const hostMap = normalizeHostWs(hostWs);
  const defaults = getMetaDefaults(meta);
  const cache = new Map<string, EffectiveWs>();

  const resolve = (tag: string): EffectiveWs => {
    const cached = cache.get(tag);
    if (cached) return cached;

    const base = resolveWs(fmMap, tag, hostMap);
    // The scale goes with the font, so it applies across a region too.
    const id = matchWritingSystem(tag, Object.keys(hostMap)).id;
    const host: WritingSystemOverride = id === undefined ? {} : hostMap[id];
    const scale =
      typeof host.fontSizeScale === 'number' &&
      Number.isFinite(host.fontSizeScale) &&
      host.fontSizeScale > 0
        ? host.fontSizeScale
        : undefined;

    const result: EffectiveWs = {
      ...base,
      ...(scale !== undefined ? { fontSizeScale: scale } : {}),
    };
    cache.set(tag, result);
    return result;
  };

  const resolveElement: WsResolver['resolveElement'] = (attrs) => {
    const via = attrs.via === 'v' || attrs.via === 'a' ? attrs.via : null;
    const effectiveLang = resolveWsTag(attrs, defaults);

    const resolved = effectiveLang ? resolve(effectiveLang) : null;
    const explicitDir = attrs.dir === 'ltr' || attrs.dir === 'rtl' ? attrs.dir : null;
    const effectiveDir = explicitDir ?? resolved?.direction ?? null;

    if (!effectiveLang && !via && !explicitDir) {
      return { resolved: null, active: null, effectiveDir: null };
    }

    const active: ActiveSpanInfo = {
      lang: effectiveLang,
      via,
      dir: effectiveDir,
      ...(resolved?.name ? { name: resolved.name } : {}),
      ...(resolved?.font ? { font: resolved.font } : {}),
      ...(resolved?.keyboard ? { keyboard: resolved.keyboard } : {}),
    };
    return { resolved, active, effectiveDir };
  };

  return { defaults, resolve, resolveElement };
}

export function resolveEffectiveWs(
  tag: string,
  meta?: Meta | null,
  hostWs?: Record<string, WritingSystemOverride>,
): EffectiveWs {
  return createWsResolver(meta, hostWs).resolve(tag);
}
