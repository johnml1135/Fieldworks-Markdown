import type { Node as PmNode } from 'prosemirror-model';
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { ExternalDecoration } from '../host.js';
import type { SourceMap } from '../source-map.js';

export interface ExternalDecorationsState {
  decorations: DecorationSet;
}

export interface SetExternalDecorationsPayload {
  owner: string;
  decorations: readonly ExternalDecoration[];
  sourceMap?: SourceMap | null;
}

export const externalDecorationsPluginKey = new PluginKey<ExternalDecorationsState>(
  'fwmd-external-decorations',
);
export const setExternalDecorationsMeta = 'fwmd-set-external-decorations';

const THEME_COLOR_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+$/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Sanitizes an external decoration color to prevent CSS injection.
 * Allows VS Code ThemeColor ids (dotted identifiers such as `charts.blue`) mapped to
 * `var(--vscode-...)` or strict CSS hex colors (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`).
 */
export function sanitizeDecorationColor(color?: string): string | undefined {
  if (typeof color !== 'string') return undefined;
  const trimmed = color.trim();
  if (!trimmed) return undefined;
  if (HEX_COLOR_RE.test(trimmed)) return trimmed;
  if (THEME_COLOR_ID_RE.test(trimmed)) {
    return `var(--vscode-${trimmed.replace(/\./g, '-')})`;
  }
  return undefined;
}

function buildOwnerDecorations(
  doc: PmNode,
  owner: string,
  items: readonly ExternalDecoration[],
  sourceMap: SourceMap,
): Decoration[] {
  const max = doc.content.size;
  if (max === 0 || items.length === 0) return [];

  const decos: Decoration[] = [];
  for (const item of items) {
    if (
      !item ||
      !Number.isFinite(item.start) ||
      !Number.isFinite(item.end) ||
      item.end <= item.start
    ) {
      continue;
    }
    const range = sourceMap.mdRangeToPm(item.start, item.end);
    const pmFrom = Math.max(0, Math.min(max, range.from));
    const pmTo = Math.max(0, Math.min(max, range.to));
    if (!(pmFrom < pmTo)) continue;

    const attrs: Record<string, string> = {
      class:
        item.style === 'box'
          ? 'fwmd-ext-deco fwmd-ext-deco-box'
          : 'fwmd-ext-deco fwmd-ext-deco-underline',
    };
    const safeColor = sanitizeDecorationColor(item.color);
    if (safeColor) {
      attrs.style = `--fwmd-ext-deco-color: ${safeColor}`;
    }
    if (typeof item.hoverMessage === 'string' && item.hoverMessage.length > 0) {
      attrs.title = item.hoverMessage;
    }
    decos.push(Decoration.inline(pmFrom, pmTo, attrs, { owner }));
  }
  return decos;
}

export interface ExternalDecorationsPluginOptions {
  getSourceMap?: () => SourceMap | null;
}

export function externalDecorationsPlugin(
  options: ExternalDecorationsPluginOptions = {},
): Plugin<ExternalDecorationsState> {
  return new Plugin<ExternalDecorationsState>({
    key: externalDecorationsPluginKey,
    state: {
      init() {
        return {
          decorations: DecorationSet.empty,
        };
      },
      apply(tr, prev) {
        let decorations =
          tr.docChanged && prev.decorations !== DecorationSet.empty
            ? prev.decorations.map(tr.mapping, tr.doc)
            : prev.decorations;

        const payload = tr.getMeta(setExternalDecorationsMeta) as
          | SetExternalDecorationsPayload
          | undefined;
        if (!payload || typeof payload.owner !== 'string' || !payload.owner) {
          return decorations === prev.decorations ? prev : { decorations };
        }

        const existing = decorations.find(
          undefined,
          undefined,
          (spec) => spec?.owner === payload.owner,
        );
        if (existing.length > 0) {
          decorations = decorations.remove(existing);
        }

        if (Array.isArray(payload.decorations) && payload.decorations.length > 0) {
          const sourceMap = payload.sourceMap ?? options.getSourceMap?.() ?? null;
          if (sourceMap) {
            const added = buildOwnerDecorations(
              tr.doc,
              payload.owner,
              payload.decorations,
              sourceMap,
            );
            if (added.length > 0) {
              decorations = decorations.add(tr.doc, added);
            }
          }
        }

        return decorations === prev.decorations ? prev : { decorations };
      },
    },
    props: {
      decorations(state) {
        return externalDecorationsPluginKey.getState(state)?.decorations ?? null;
      },
    },
  });
}
