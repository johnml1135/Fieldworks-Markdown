import { type Meta, parseFrontMatter } from 'markdown-it-fwmd/ws';
import type { Mark, Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { languageOf } from '../attrs.js';
import { markedBlocks } from '../line-attrs.js';
import type { ActiveSpanInfo, WritingSystemOverride } from '../host.js';
import { createWsResolver, type WsResolver } from '../ws-resolve.js';

export interface WsDecorationsState {
  meta: Meta | null;
  hostWs: Record<string, WritingSystemOverride>;
  resolver: WsResolver;
  baseDecorations: DecorationSet;
  /** The language each `{...}` line gives the block below it, by the block's position. */
  lined: ReadonlyMap<number, NonNullable<ReturnType<typeof languageOf>>>;
  lineDecorations: Decoration[];
  activeDecorations: Decoration[];
  decorations: DecorationSet;
  activeInfo: ActiveSpanInfo | null;
}

export const wsDecorationsPluginKey = new PluginKey<WsDecorationsState>('fwmd-ws-decorations');
export const setWritingSystemsMeta = 'fwmd-set-writing-systems';

function readMetaFromDoc(doc: PmNode): Meta | null {
  if (doc.childCount > 0 && doc.child(0).type.name === 'front_matter') {
    const raw = String(doc.child(0).attrs.raw || '');
    return parseFrontMatter(raw).frontMatter;
  }
  return null;
}

/** Same character set markdown-it-fwmd's cssFont and fwmd.lua's css_font strip: a font name can only set font-family. */
export function escapeCssFontName(font: string): string {
  return font.replace(/[\u0000-\u001f\u007f'"\\;<>&{}]/g, '');
}

function buildStyleAttr(font?: string, fontSizeScale?: number): string {
  const parts: string[] = ['unicode-bidi: isolate'];
  if (font) {
    parts.push(`font-family: '${escapeCssFontName(font)}'`);
  }
  if (fontSizeScale !== undefined && fontSizeScale !== 1) {
    parts.push(`font-size: ${fontSizeScale}em`);
  }
  return parts.join('; ');
}

function buildWsAttrs(
  attrs: { lang?: string | null; via?: 'v' | 'a' | null; dir?: string | null },
  resolver: WsResolver,
  baseClass: string,
): Record<string, string> | null {
  const { resolved, active, effectiveDir } = resolver.resolveElement(attrs);
  if (!active && !resolved && !effectiveDir) return null;

  const domAttrs: Record<string, string> = { class: baseClass };
  if (active?.lang) domAttrs.lang = active.lang;
  if (effectiveDir) domAttrs.dir = effectiveDir;
  domAttrs.style = buildStyleAttr(resolved?.font, resolved?.fontSizeScale);
  return domAttrs;
}

function buildFencedDivAttrs(
  node: PmNode,
  resolver: WsResolver,
): Record<string, string> | null {
  const classes = (node.attrs.classes as readonly string[] | undefined) ?? [];
  const extraAttrs = (node.attrs.extraAttrs as readonly [string, string][] | undefined) ?? [];
  const lang = node.attrs.lang as string | null;
  const via = node.attrs.via as 'v' | 'a' | null;
  const dir = node.attrs.dir as string | null;

  if (classes.includes('example')) {
    return { class: 'fwmd-div-example' };
  }

  if (lang || via || dir) {
    const { resolved, active, effectiveDir } = resolver.resolveElement({ lang, via, dir });
    const clsList = ['fwmd-ws-div', 'fwmd-div-lang'];
    if (effectiveDir === 'rtl') clsList.push('is-rtl');

    const domAttrs: Record<string, string> = { class: clsList.join(' ') };
    if (active?.lang) domAttrs.lang = active.lang;
    if (effectiveDir) domAttrs.dir = effectiveDir;
    domAttrs.style = buildStyleAttr(resolved?.font, resolved?.fontSizeScale);

    const tagPart = active?.lang
      ? active.lang.toUpperCase()
      : via
        ? `.${via.toUpperCase()}`
        : '';
    const namePart = active?.name ? active.name.toUpperCase() : '';
    const dirPart = effectiveDir === 'rtl' ? 'RTL' : '';
    const labelParts = [namePart, tagPart, dirPart].filter(Boolean);
    if (labelParts.length > 0) {
      domAttrs['data-fwmd-label'] = labelParts.join(' · ');
    }
    return domAttrs;
  }

  const fieldEntry = extraAttrs.find(([k]) => k === 'field');
  if (fieldEntry) {
    const fieldName = fieldEntry[1].trim();
    const lowerField = fieldName.toLowerCase();
    const isEmpty = node.textContent.trim() === '';
    const clsList = ['fwmd-div-field'];
    if (lowerField === 'title') clsList.push('fwmd-div-field-title');
    if (isEmpty) clsList.push('fwmd-div-empty');

    const domAttrs: Record<string, string> = {
      class: clsList.join(' '),
      'data-fwmd-label': fieldName || 'field',
    };
    if (isEmpty) {
      domAttrs['data-fwmd-placeholder'] =
        lowerField === 'description' ? 'Add a description…' : 'Empty';
    }
    return domAttrs;
  }

  const customStyle = extraAttrs.find(([k]) => k === 'custom-style');
  if (customStyle && customStyle[1].trim()) {
    return {
      class: 'fwmd-div-generic fwmd-div-custom-style',
      'data-fwmd-label': customStyle[1].trim(),
    };
  }

  const firstClass = classes.find((c) => c.length > 0);
  const firstExtra = extraAttrs[0];
  const genericLabel =
    firstClass || (firstExtra ? `${firstExtra[0]}=${firstExtra[1]}` : 'section');
  return {
    class: 'fwmd-div-generic',
    'data-fwmd-label': genericLabel,
  };
}

type Lined = WsDecorationsState['lined'];

/** A block's own language wins over that of the line above it. On a heading, table or code block `.v` and `.a` say nothing there. */
function linedLanguages(doc: PmNode): Lined {
  const out = new Map<number, NonNullable<ReturnType<typeof languageOf>>>();
  for (const { pos, node, attrs } of markedBlocks(doc)) {
    if (languageOf(node.attrs)) continue;
    const literal = /^(heading|table|code_block)$/.test(node.type.name);
    const found = languageOf(literal ? { ...attrs, classes: [] } : { ...attrs });
    if (found) out.set(pos, found);
  }
  return out;
}

function lineDecorations(doc: PmNode, lined: Lined, resolver: WsResolver): Decoration[] {
  return [...lined].flatMap(([pos, language]) => {
    const attrs = buildWsAttrs(language, resolver, 'fwmd-ws-block');
    return attrs ? [Decoration.node(pos, pos + doc.nodeAt(pos)!.nodeSize, attrs)] : [];
  });
}

/** The mark whose language applies to the text: the innermost of those that set one. */
function languageMark(marks: readonly Mark[]): Mark | null {
  let found: Mark | null = null;
  for (const m of marks) {
    if (languageOf(m.attrs) && (!found || (m.attrs.nest ?? 0) >= (found.attrs.nest ?? 0))) found = m;
  }
  return found;
}

function collectWsDecorations(
  doc: PmNode,
  from: number,
  to: number,
  resolver: WsResolver,
): Decoration[] {
  const decos: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'front_matter' || node.type.name === 'gloss_block') {
      return false;
    }
    if (node.type.name === 'fenced_div') {
      const attrs = buildFencedDivAttrs(node, resolver);
      if (attrs) {
        decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
      }
      return true;
    }
    // A picture's own language is inside any around it.
    const own = languageOf(node.attrs);
    if (own) {
      const attrs = buildWsAttrs(own, resolver, node.isInline ? 'fwmd-ws-span' : 'fwmd-ws-block');
      if (attrs) {
        decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
      }
    }
    if (node.isInline) {
      const mark = languageMark(node.marks);
      if (mark) {
        const attrs = buildWsAttrs(languageOf(mark.attrs)!, resolver, 'fwmd-ws-span');
        if (attrs) {
          decos.push(Decoration.inline(pos, pos + node.nodeSize, attrs));
        }
      }
      return false;
    }
    return true;
  });
  return decos;
}

function getChangedTopLevelRanges(tr: Transaction, oldDoc: PmNode): [number, number][] {
  const ranges: [number, number][] = [];
  const newDoc = tr.doc;
  const docSize = newDoc.content.size;
  const add = (from: number, to: number): void => {
    const mFrom = Math.max(0, Math.min(docSize, from));
    const mTo = Math.max(mFrom, Math.min(docSize, to));
    const $from = newDoc.resolve(mFrom);
    const $to = newDoc.resolve(mTo);
    // At the top level a position is already a block boundary.
    ranges.push([$from.depth >= 1 ? $from.before(1) : mFrom, $to.depth >= 1 ? $to.after(1) : mTo]);
  };
  for (let i = 0; i < tr.mapping.maps.length; i++) {
    const slice = tr.mapping.slice(i + 1);
    tr.mapping.maps[i].forEach((_oldFrom, _oldTo, newFrom, newTo) => add(slice.map(newFrom, -1), slice.map(newTo, 1)));
  }
  // A step that only adds or removes a mark, or sets an attribute, moves nothing and so has no map.
  const diffStart = oldDoc.content.findDiffStart(newDoc.content);
  if (diffStart !== null) add(diffStart, oldDoc.content.findDiffEnd(newDoc.content)!.b);
  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    if (ranges[i][0] <= prev[1]) {
      prev[1] = Math.max(prev[1], ranges[i][1]);
    } else {
      merged.push(ranges[i]);
    }
  }
  return merged;
}

function findContiguousMarkSpan(
  doc: PmNode,
  pos: number,
  wsMark: Mark,
): { from: number; to: number } | null {
  const $pos = doc.resolve(pos);
  const parent = $pos.parent;
  if (!parent.isTextblock) return null;
  const parentStart = $pos.start();
  const targetOffset = $pos.parentOffset;

  let curOffset = 0;
  let runStart = -1;
  let runEnd = -1;
  let found = false;

  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    const nextOffset = curOffset + child.nodeSize;
    const hasMark = wsMark.isInSet(child.marks) !== undefined;
    if (hasMark) {
      if (runStart < 0) runStart = curOffset;
      runEnd = nextOffset;
      if (targetOffset >= curOffset && targetOffset <= nextOffset) {
        found = true;
      }
    } else {
      if (found) break;
      runStart = -1;
      runEnd = -1;
    }
    curOffset = nextOffset;
  }

  if (!found || runStart < 0 || runEnd <= runStart) return null;
  return { from: parentStart + runStart, to: parentStart + runEnd };
}

function sameLanguage(a: Mark | PmNode, b: Mark | PmNode): boolean {
  return JSON.stringify(languageOf(a.attrs)) === JSON.stringify(languageOf(b.attrs));
}

function computeActiveWs(
  doc: PmNode,
  selection: EditorState['selection'],
  storedMarks: readonly Mark[] | null,
  resolver: WsResolver,
  lined: Lined,
): { activeInfo: ActiveSpanInfo | null; activeDecorations: Decoration[] } {
  const $from = selection.$from;

  if (!selection.empty) {
    let firstWs: Mark | PmNode | null = null;
    let uniform = true;
    let sawInline = false;
    doc.nodesBetween(selection.from, selection.to, (node) => {
      if (!uniform) return false;
      if (node.isInline) {
        sawInline = true;
        const m = languageOf(node.attrs) ? node : languageMark(node.marks);
        if (!m) {
          uniform = false;
          return false;
        }
        if (!firstWs) firstWs = m;
        else if (!sameLanguage(firstWs, m)) {
          uniform = false;
          return false;
        }
        return false;
      }
      return true;
    });
    if (sawInline && uniform && firstWs) {
      const { active } = resolver.resolveElement(languageOf((firstWs as { attrs: Record<string, unknown> }).attrs)!);
      return { activeInfo: active, activeDecorations: [] };
    }
  } else {
    const wsMark = languageMark(storedMarks ?? $from.marks());

    if (wsMark) {
      const { active } = resolver.resolveElement(languageOf(wsMark.attrs)!);
      const activeDecorations: Decoration[] = [];
      const span = findContiguousMarkSpan(doc, selection.from, wsMark);
      if (span && span.from < span.to) {
        activeDecorations.push(
          Decoration.inline(span.from, span.to, { class: 'fwmd-ws-active' }),
        );
      }
      return { activeInfo: active, activeDecorations };
    }
  }

  for (let d = $from.depth; d >= 1; d--) {
    const own = languageOf($from.node(d).attrs) ?? lined.get($from.before(d));
    if (own) {
      const { active } = resolver.resolveElement(own);
      return { activeInfo: active, activeDecorations: [] };
    }
  }

  return { activeInfo: null, activeDecorations: [] };
}

export function activeSpanInfoEquals(
  a: ActiveSpanInfo | null,
  b: ActiveSpanInfo | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.lang === b.lang &&
    a.via === b.via &&
    a.dir === b.dir &&
    a.name === b.name &&
    a.font === b.font &&
    a.keyboard === b.keyboard
  );
}

export function getMetaFromState(state: EditorState): Meta | null {
  return wsDecorationsPluginKey.getState(state)?.meta ?? readMetaFromDoc(state.doc);
}

export function getWsResolverFromState(state: EditorState): WsResolver {
  return (
    wsDecorationsPluginKey.getState(state)?.resolver ??
    createWsResolver(readMetaFromDoc(state.doc))
  );
}

export function getActiveWritingSystemFromState(state: EditorState): ActiveSpanInfo | null {
  return wsDecorationsPluginKey.getState(state)?.activeInfo ?? null;
}

export function wsDecorationsPlugin(options: {
  initialHostWs?: Record<string, WritingSystemOverride>;
  onActiveWritingSystemChange?: (info: ActiveSpanInfo | null) => void;
} = {}): Plugin<WsDecorationsState> {
  return new Plugin<WsDecorationsState>({
    key: wsDecorationsPluginKey,
    state: {
      init(_config, instance) {
        const meta = readMetaFromDoc(instance.doc);
        const hostWs = { ...(options.initialHostWs || {}) };
        const resolver = createWsResolver(meta, hostWs);
        const decos = collectWsDecorations(instance.doc, 0, instance.doc.content.size, resolver);
        const baseDecorations = DecorationSet.create(instance.doc, decos);
        const lined = linedLanguages(instance.doc);
        const lines = lineDecorations(instance.doc, lined, resolver);
        const { activeInfo, activeDecorations } = computeActiveWs(
          instance.doc,
          instance.selection,
          instance.storedMarks,
          resolver,
          lined,
        );
        const decorations = baseDecorations.add(instance.doc, [...lines, ...activeDecorations]);
        return {
          meta,
          hostWs,
          resolver,
          baseDecorations,
          lined,
          lineDecorations: lines,
          activeDecorations,
          decorations,
          activeInfo,
        };
      },
      apply(tr, prev, _oldState, newState) {
        const nextHostWs = tr.getMeta(setWritingSystemsMeta) as
          | Record<string, WritingSystemOverride>
          | undefined;
        const hostWsChanged = nextHostWs !== undefined;
        const hostWs = hostWsChanged ? { ...nextHostWs } : prev.hostWs;

        if (
          !hostWsChanged &&
          !tr.docChanged &&
          !tr.selectionSet &&
          !tr.storedMarksSet
        ) {
          return prev;
        }

        let meta = prev.meta;
        let metaChanged = false;
        if (tr.docChanged) {
          const newMeta = readMetaFromDoc(tr.doc);
          const prevFmRaw =
            _oldState.doc.childCount > 0 && _oldState.doc.child(0).type.name === 'front_matter'
              ? _oldState.doc.child(0).attrs.raw
              : null;
          const nextFmRaw =
            tr.doc.childCount > 0 && tr.doc.child(0).type.name === 'front_matter'
              ? tr.doc.child(0).attrs.raw
              : null;
          if (prevFmRaw !== nextFmRaw) {
            meta = newMeta;
            metaChanged = true;
          }
        }

        const resolver =
          hostWsChanged || metaChanged ? createWsResolver(meta, hostWs) : prev.resolver;

        let baseDecorations = prev.baseDecorations;
        if (hostWsChanged || metaChanged) {
          baseDecorations = DecorationSet.create(
            tr.doc,
            collectWsDecorations(tr.doc, 0, tr.doc.content.size, resolver),
          );
        } else if (tr.docChanged) {
          baseDecorations = baseDecorations.map(tr.mapping, tr.doc);
          const ranges = getChangedTopLevelRanges(tr, _oldState.doc);
          for (const [bFrom, bTo] of ranges) {
            const existing = baseDecorations
              .find(bFrom, bTo)
              .filter((d) => d.from >= bFrom && d.to <= bTo);
            if (existing.length > 0) {
              baseDecorations = baseDecorations.remove(existing.slice());
            }
            const added = collectWsDecorations(tr.doc, bFrom, bTo, resolver);
            if (added.length > 0) {
              baseDecorations = baseDecorations.add(tr.doc, added.slice());
            }
          }
        }

        let { lined, lineDecorations: lines } = prev;
        if (tr.docChanged || hostWsChanged || metaChanged) {
          lined = linedLanguages(tr.doc);
          lines = lineDecorations(tr.doc, lined, resolver);
        }

        const needActiveRecompute =
          hostWsChanged ||
          metaChanged ||
          tr.docChanged ||
          tr.selectionSet ||
          tr.storedMarksSet;

        const { activeInfo, activeDecorations } = needActiveRecompute
          ? computeActiveWs(tr.doc, newState.selection, newState.storedMarks, resolver, lined)
          : { activeInfo: prev.activeInfo, activeDecorations: prev.activeDecorations };

        const decorations = baseDecorations.add(tr.doc, [...lines, ...activeDecorations]);

        return {
          meta,
          hostWs,
          resolver,
          baseDecorations,
          lined,
          lineDecorations: lines,
          activeDecorations,
          decorations,
          activeInfo,
        };
      },
    },
    props: {
      decorations(state) {
        return wsDecorationsPluginKey.getState(state)?.decorations ?? null;
      },
    },
    view() {
      return {
        update(view, prevState) {
          if (!options.onActiveWritingSystemChange) return;
          const prevInfo = wsDecorationsPluginKey.getState(prevState)?.activeInfo ?? null;
          const nextInfo = wsDecorationsPluginKey.getState(view.state)?.activeInfo ?? null;
          if (!activeSpanInfoEquals(prevInfo, nextInfo)) {
            options.onActiveWritingSystemChange(nextInfo);
          }
        },
      };
    },
  });
}
