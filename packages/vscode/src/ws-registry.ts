import type {
  WritingSystemMap,
  WritingSystemOverride,
  WritingSystemProvider,
} from '@fwmd/editor/vscode-api';

export type { WritingSystemMap, WritingSystemOverride, WritingSystemProvider };

export interface DisposableLike {
  dispose(): void;
}

interface ProviderEntry {
  provider: WritingSystemProvider;
  subscription?: DisposableLike;
}

function cleanStr(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function cleanScale(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function applyFontSizeScales(
  overrides: Record<string, WritingSystemOverride>,
  scales: Record<string, unknown> | undefined,
): Record<string, WritingSystemOverride> {
  const result: Record<string, WritingSystemOverride> = {};
  for (const [tag, props] of Object.entries(overrides)) {
    result[tag.toLowerCase()] = { ...props };
  }
  if (!scales || typeof scales !== 'object') return result;

  for (const [tag, rawScale] of Object.entries(scales)) {
    const scale = cleanScale(rawScale);
    if (scale === undefined) continue;
    const key = tag.toLowerCase();
    result[key] = { ...result[key], fontSizeScale: scale };
  }
  return result;
}

/**
 * Pure registry of companion writing-system overrides.
 * Providers are merged in registration order (later entries override earlier ones per property),
 * and the preview uses this snapshot below front matter in ADR 0005 resolution order.
 */
export class WsRegistry {
  readonly #providers = new Set<ProviderEntry>();
  readonly #listeners = new Set<() => void>();

  onDidChange(listener: () => void): DisposableLike {
    this.#listeners.add(listener);
    return {
      dispose: () => {
        this.#listeners.delete(listener);
      },
    };
  }

  registerWritingSystems(provider: WritingSystemProvider): DisposableLike {
    const entry: ProviderEntry = { provider };
    if (typeof provider.onDidChange === 'function') {
      entry.subscription = provider.onDidChange(() => this.#emitChange());
    }
    this.#providers.add(entry);
    this.#emitChange();

    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        entry.subscription?.dispose();
        this.#providers.delete(entry);
        this.#emitChange();
      },
    };
  }

  getOverrides(documentUri?: string): Record<string, WritingSystemOverride> {
    const merged: Record<string, WritingSystemOverride> = {};
    for (const entry of this.#providers) {
      let map: WritingSystemMap | undefined;
      try {
        map = entry.provider.getWritingSystems(documentUri);
      } catch {
        continue;
      }
      if (!map) continue;
      for (const [tag, raw] of Object.entries(map)) {
        if (!raw || typeof raw !== 'object') continue;
        const key = tag.toLowerCase();
        const prev = merged[key] ?? {};
        const name = cleanStr(raw.name) ?? prev.name;
        const font = cleanStr(raw.font) ?? prev.font;
        const direction =
          raw.direction === 'ltr' || raw.direction === 'rtl' ? raw.direction : prev.direction;
        const fontSizeScale = cleanScale(raw.fontSizeScale) ?? prev.fontSizeScale;
        const keyboard = cleanStr(raw.keyboard) ?? prev.keyboard;
        const next: WritingSystemOverride = {};
        if (name !== undefined) next.name = name;
        if (font !== undefined) next.font = font;
        if (direction !== undefined) next.direction = direction;
        if (fontSizeScale !== undefined) next.fontSizeScale = fontSizeScale;
        if (keyboard !== undefined) next.keyboard = keyboard;
        merged[key] = next;
      }
    }
    return merged;
  }

  dispose(): void {
    for (const entry of this.#providers) {
      entry.subscription?.dispose();
    }
    this.#providers.clear();
    this.#listeners.clear();
  }

  #emitChange(): void {
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}
