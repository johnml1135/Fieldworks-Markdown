import type {
  PickerContext,
  PickerKind,
  PickerProvider,
  PickerRequest,
  PickerResult,
} from '@fwmd/editor/vscode-api';
import type { DisposableLike } from './ws-registry.js';

export type { PickerContext, PickerProvider };

export class PickerRegistry {
  readonly #entries = new Map<PickerKind, PickerProvider[]>();
  readonly #listeners = new Set<() => void>();

  onDidChange(listener: () => void): DisposableLike {
    this.#listeners.add(listener);
    return {
      dispose: () => {
        this.#listeners.delete(listener);
      },
    };
  }

  /** The kinds with a provider. */
  kinds(): PickerKind[] {
    return [...this.#entries.keys()];
  }

  #emitChange(): void {
    for (const listener of this.#listeners) listener();
  }

  register(kind: PickerKind, provider: PickerProvider): DisposableLike {
    const list = this.#entries.get(kind) ?? [];
    list.push(provider);
    this.#entries.set(kind, list);
    this.#emitChange();

    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        const cur = this.#entries.get(kind);
        if (!cur) return;
        const idx = cur.lastIndexOf(provider);
        if (idx !== -1) cur.splice(idx, 1);
        if (cur.length === 0) this.#entries.delete(kind);
        this.#emitChange();
      },
    };
  }

  has(kind: PickerKind): boolean {
    return (this.#entries.get(kind)?.length ?? 0) > 0;
  }

  async resolve(request: PickerRequest, context: PickerContext): Promise<PickerResult | null> {
    const list = this.#entries.get(request.kind);
    if (!list || list.length === 0) return null;
    const provider = list[list.length - 1];
    // A failed lookup is not a cancelled one: the caller shows the provider's error.
    const result = await provider(request, context);
    return result ?? null;
  }

  dispose(): void {
    this.#entries.clear();
    this.#listeners.clear();
  }
}

export interface LineCharPos {
  readonly line: number;
  readonly character: number;
}

export interface LineCharRange {
  readonly start: LineCharPos;
  readonly end: LineCharPos;
}

export type DiagnosticRangeLike = LineCharRange | { readonly range: LineCharRange };

function extractRange(item: DiagnosticRangeLike): LineCharRange {
  return 'range' in item ? item.range : item;
}

function samePos(a: LineCharPos, b: LineCharPos): boolean {
  return a.line === b.line && a.character === b.character;
}

export function isDiagnosticRevealSelection(
  selection: LineCharRange,
  diagnostics: readonly DiagnosticRangeLike[],
): boolean {
  if (samePos(selection.start, selection.end)) return false;
  return diagnostics.some((item) => {
    const r = extractRange(item);
    return samePos(r.start, selection.start) && samePos(r.end, selection.end);
  });
}

export const FWMD_LIVE_VIEW_TYPE = 'fwmd.liveEditor';
export const FWMD_LIVE_MARKDOWN_VIEW_TYPE = 'fwmd.liveEditorMarkdown';

export function isFwmdCustomViewType(viewType: unknown): boolean {
  return viewType === FWMD_LIVE_VIEW_TYPE || viewType === FWMD_LIVE_MARKDOWN_VIEW_TYPE;
}

export function pickLiveViewType(uri: { path?: string; fsPath?: string }): string {
  const pathStr = (uri.path || uri.fsPath || '').toLowerCase();
  return pathStr.endsWith('.fw.md') ? FWMD_LIVE_VIEW_TYPE : FWMD_LIVE_MARKDOWN_VIEW_TYPE;
}

export function getCustomTabUri(
  input: unknown,
  expectedViewType: string | readonly string[],
): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const candidate = input as { viewType?: unknown; uri?: { toString(): string } };
  const matches = Array.isArray(expectedViewType)
    ? typeof candidate.viewType === 'string' && expectedViewType.includes(candidate.viewType)
    : candidate.viewType === expectedViewType;
  if (matches && candidate.uri) {
    return candidate.uri.toString();
  }
  return undefined;
}
