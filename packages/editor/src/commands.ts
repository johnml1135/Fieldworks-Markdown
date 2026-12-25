import type { Meta } from 'markdown-it-fwmd/ws';
import type { Mark, MarkType, NodeType, Node as PmNode } from 'prosemirror-model';
import { lift, toggleMark, wrapIn } from 'prosemirror-commands';
import { liftListItem, wrapInList } from 'prosemirror-schema-list';
import {
  type Command,
  type EditorState,
  NodeSelection,
  TextSelection,
  type Transaction,
} from 'prosemirror-state';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
  toggleHeaderRow,
} from 'prosemirror-tables';
import type {
  AvailableWritingSystem,
  ToggleWritingSystemOptions,
  WritingSystemOverride,
} from './host.js';
import { languageOf, mergeElementAttrs, pickElementAttrs } from './attrs.js';
import { parseAttrLine } from './parse.js';
import { attrsChangedOnPurpose } from './plugins/keep-attrs.js';
import { getWsResolverFromState } from './plugins/ws-decorations.js';
import { fwmdSchema } from './schema.js';
import { createWsResolver, getMetaDefaults } from './ws-resolve.js';

export {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
  toggleHeaderRow,
};

export type ActiveBlockType =
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  | 'blockquote'
  | 'code_block';

function wsAttrsMatch(mark: Mark, opts: ToggleWritingSystemOptions): boolean {
  const lang = opts.lang ?? null;
  const via = opts.via ?? null;
  const dir = opts.dir ?? null;
  return (
    (mark.attrs.lang ?? null) === lang &&
    (mark.attrs.via ?? null) === via &&
    (mark.attrs.dir ?? null) === dir
  );
}

function findAncestorDepth(state: EditorState, typeName: string): number {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 1; d--) {
    if ($from.node(d).type.name === typeName) return d;
  }
  return -1;
}

function insertBlockAtSelection(
  state: EditorState,
  node: PmNode,
): { tr: ReturnType<EditorState['tr']['insert']>; pos: number } {
  const { $from } = state.selection;
  if ($from.depth >= 1) {
    const parent = $from.node($from.depth);
    if (parent.type.name === 'paragraph' && parent.content.size === 0) {
      const start = $from.before($from.depth);
      const end = $from.after($from.depth);
      return { tr: state.tr.replaceWith(start, end, node), pos: start };
    }
    const insertPos = $from.after(1);
    return { tr: state.tr.insert(insertPos, node), pos: insertPos };
  }
  const insertPos = state.doc.content.size;
  return { tr: state.tr.insert(insertPos, node), pos: insertPos };
}

function buildStarterGlossNode(state: EditorState): PmNode {
  const resolver = getWsResolverFromState(state);
  const vSuffix = resolver.defaults.vernacular ? `-${resolver.defaults.vernacular}` : '';
  const aSuffix = resolver.defaults.analysis ? `-${resolver.defaults.analysis}` : '';
  const col = Math.max(`\\tx${vSuffix}`.length, `\\ge${aSuffix}`.length) + 2;

  const raw = [
    `${`\\tx${vSuffix}`.padEnd(col)}word`,
    `${`\\mb${vSuffix}`.padEnd(col)}word`,
    `${`\\ge${aSuffix}`.padEnd(col)}gloss`,
    `${`\\ft${aSuffix}`.padEnd(col)}''`,
  ].join('\n');

  return fwmdSchema.nodes.gloss_block.create({
    id: null,
    classes: ['gloss'],
    extraAttrs: [],
    info: '',
    fence: '```',
    raw,
  });
}

export function findContiguousMarkRange(
  state: EditorState,
  markType: MarkType,
): { from: number; to: number; mark: Mark } | null {
  const { $from } = state.selection;
  const parent = $from.parent;
  if (!parent.isTextblock) return null;

  const marks = state.storedMarks ?? $from.marks();
  const target = marks.find((m) => m.type === markType);
  if (!target) return null;

  const parentStart = $from.start();
  const targetOffset = $from.parentOffset;
  let curOffset = 0;
  let runStart = -1;
  let runEnd = -1;
  let found = false;

  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    const nextOffset = curOffset + child.nodeSize;
    if (target.isInSet(child.marks)) {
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
  return { from: parentStart + runStart, to: parentStart + runEnd, mark: target };
}

/** `setBlockType` that leaves each block its attributes. */
function changeBlockType(type: NodeType, attrs: Record<string, unknown> = {}): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    let applies = false;
    /** The blocks to change. A footnote definition is source: as any other block it would no longer be one. */
    const blocks: number[] = [];
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      if (node.type === fwmdSchema.nodes.note_def) return false;
      blocks.push(pos);
      if (applies) return false;
      if (node.type === type && Object.entries(attrs).every(([k, v]) => node.attrs[k] === v)) return false;
      const $pos = state.doc.resolve(pos);
      applies = node.type === type || $pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, type);
      return false;
    });
    if (!applies) return false;
    if (dispatch) {
      const tr = state.tr;
      // From the end, so the positions before stay good.
      for (const pos of blocks.reverse()) {
        tr.setBlockType(pos + 1, pos + 1, type, (node) => {
          let merged = pickElementAttrs(node.attrs);
          let lineAbove = Boolean(node.attrs.lineAbove);
          if (type.spec.code) {
            const raws: string[] = [];
            node.forEach((child) => {
              if (child.type.name === 'attr_space') raws.push(String(child.attrs.raw).trim());
            });
            if (raws.length) {
              const fromSpace = parseAttrLine(raws.join(' '));
              if (fromSpace) {
                merged = mergeElementAttrs(merged, fromSpace);
                lineAbove = true;
              }
            }
          }
          return { ...merged, lineAbove, ...attrs };
        });
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function setParagraph(): Command {
  return changeBlockType(fwmdSchema.nodes.paragraph);
}

export function setHeading(level: 1 | 2 | 3 | 4 | 5 | 6): Command {
  return changeBlockType(fwmdSchema.nodes.heading, { level });
}

export function toggleBlockquote(): Command {
  return (state, dispatch, view) => {
    if (findAncestorDepth(state, 'blockquote') >= 1) {
      return lift(state, dispatch, view);
    }
    return wrapIn(fwmdSchema.nodes.blockquote)(state, dispatch, view);
  };
}

export function toggleCodeBlock(): Command {
  return (state, dispatch, view) => {
    if (findAncestorDepth(state, 'code_block') >= 1) {
      return changeBlockType(fwmdSchema.nodes.paragraph)(state, dispatch, view);
    }
    return changeBlockType(fwmdSchema.nodes.code_block, { info: '', fence: '```' })(
      state,
      dispatch,
      view,
    );
  };
}

function toggleListType(targetName: 'bullet_list' | 'ordered_list'): Command {
  const otherName = targetName === 'bullet_list' ? 'ordered_list' : 'bullet_list';
  return (state, dispatch, view) => {
    const targetType = fwmdSchema.nodes[targetName];
    const targetDepth = findAncestorDepth(state, targetName);
    const otherDepth = findAncestorDepth(state, otherName);

    if (targetDepth >= 1 && (otherDepth < 0 || targetDepth > otherDepth)) {
      return liftListItem(fwmdSchema.nodes.list_item)(state, dispatch, view);
    }
    if (otherDepth >= 1 && (targetDepth < 0 || otherDepth > targetDepth)) {
      if (dispatch) {
        const listPos = state.selection.$from.before(otherDepth);
        const listNode = state.selection.$from.node(otherDepth);
        const attrs = {
          ...pickElementAttrs(listNode.attrs),
          lineAbove: Boolean(listNode.attrs.lineAbove),
          ...(targetName === 'ordered_list' ? { order: 1 } : { bullet: '-' }),
          tight: listNode.attrs.tight !== false,
        };
        dispatch(state.tr.setNodeMarkup(listPos, targetType, attrs));
      }
      return true;
    }
    return wrapInList(targetType)(state, dispatch, view);
  };
}

export function toggleBulletList(): Command {
  return toggleListType('bullet_list');
}

export function toggleOrderedList(): Command {
  return toggleListType('ordered_list');
}

export function insertHorizontalRule(): Command {
  return (state, dispatch) => {
    const hrType = fwmdSchema.nodes.horizontal_rule;
    if (!hrType) return false;
    if (dispatch) {
      const hrNode = hrType.create();
      const { $from } = state.selection;
      const table = findAncestorDepth(state, 'table');
      if (table >= 1) {
        // A cell holds one line of text, so the rule goes below the table.
        const after = $from.after(table);
        const tr = state.tr.insert(after, [hrNode, fwmdSchema.nodes.paragraph.create()]);
        dispatch(tr.setSelection(TextSelection.create(tr.doc, after + hrNode.nodeSize + 1)).scrollIntoView());
      } else if (
        $from.depth >= 1 &&
        $from.node($from.depth).type.name === 'paragraph' &&
        $from.node($from.depth).content.size === 0
      ) {
        const start = $from.before($from.depth);
        const end = $from.after($from.depth);
        const para = fwmdSchema.nodes.paragraph.create();
        let tr = state.tr.replaceWith(start, end, [hrNode, para]);
        const caretPos = start + hrNode.nodeSize + 1;
        if (caretPos <= tr.doc.content.size) {
          tr = tr.setSelection(TextSelection.create(tr.doc, caretPos));
        }
        dispatch(tr.scrollIntoView());
      } else {
        dispatch(state.tr.replaceSelectionWith(hrNode).scrollIntoView());
      }
    }
    return true;
  };
}

/** Toggles bold, italic or strikethrough. It can come off code, but is not put onto it. */
function toggleEmphasis(type: MarkType): Command {
  const { code } = fwmdSchema.marks;
  return (state, dispatch, view) => {
    const { from, to, empty, $from } = state.selection;
    const onCode: [number, number][] = [];
    let other = false;
    if (empty) {
      const marks = state.storedMarks ?? $from.marks();
      if (code.isInSet(marks) && !type.isInSet(marks)) return false;
    } else {
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isInline) return true;
        if (code.isInSet(node.marks) && !type.isInSet(node.marks)) {
          onCode.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize)]);
        } else other = true;
        return false;
      });
      if (onCode.length > 0 && !other) return false;
    }
    return toggleMark(type)(
      state,
      dispatch &&
        ((tr) => {
          for (const [a, b] of onCode) tr.removeMark(a, b, type);
          dispatch(tr);
        }),
      view,
    );
  };
}

export function toggleBold(): Command {
  return toggleEmphasis(fwmdSchema.marks.strong);
}

export function toggleItalic(): Command {
  return toggleEmphasis(fwmdSchema.marks.em);
}

export function toggleStrike(): Command {
  return toggleEmphasis(fwmdSchema.marks.strike);
}

/** Code takes no emphasis of its own, so turning it on removes bold, italic and strikethrough. */
export function toggleCode(): Command {
  const { code, em, strong, strike } = fwmdSchema.marks;
  return (state, dispatch, view) =>
    toggleMark(code)(
      state,
      dispatch &&
        ((tr) => {
          if (!isMarkActive(state, code)) {
            const { from, to } = state.selection;
            for (const type of [em, strong, strike]) tr.removeMark(from, to, type).removeStoredMark(type);
          }
          dispatch(tr);
        }),
      view,
    );
}

/**
 * Removes bold, italic, strikethrough and code from the selection, and keeps links and writing systems.
 * Always true, so that the host does not get the key when there is nothing to clear.
 */
export function clearFormatting(): Command {
  const { code, em, strong, strike } = fwmdSchema.marks;
  return (state, dispatch) => {
    if (dispatch) {
      const tr = state.tr;
      for (const type of [code, em, strong, strike]) {
        if (state.selection.empty) tr.removeStoredMark(type);
        else for (const { $from, $to } of state.selection.ranges) tr.removeMark($from.pos, $to.pos, type);
      }
      dispatch(tr);
    }
    return true;
  };
}

export function getActiveLinkAttrs(
  state: EditorState,
): { href: string; title?: string; guid?: string } | null {
  const linkType = fwmdSchema.marks.link;
  if (!linkType) return null;
  const { from, to, empty, $from } = state.selection;
  if (empty) {
    const m = (state.storedMarks ?? $from.marks()).find((x) => x.type === linkType);
    if (!m) return null;
    return {
      href: String(m.attrs.href || ''),
      ...(m.attrs.title ? { title: String(m.attrs.title) } : {}),
      ...(m.attrs.guid ? { guid: String(m.attrs.guid) } : {}),
    };
  }
  let found: Mark | null = null;
  state.doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (node.isInline) {
      const m = node.marks.find((x) => x.type === linkType);
      if (m) found = m;
    }
    return true;
  });
  if (!found) return null;
  const mark = found as Mark;
  return {
    href: String(mark.attrs.href || ''),
    ...(mark.attrs.title ? { title: String(mark.attrs.title) } : {}),
    ...(mark.attrs.guid ? { guid: String(mark.attrs.guid) } : {}),
  };
}

export interface SetLinkOptions {
  title?: string | null;
  guid?: string | null;
}

function normalizeLinkOptions(titleOrOptions?: string | SetLinkOptions): SetLinkOptions {
  if (typeof titleOrOptions === 'string') return { title: titleOrOptions };
  return titleOrOptions ?? {};
}

function resolveLinkMark(
  linkType: MarkType,
  cleanHref: string,
  existingMark: Mark | null,
  options: SetLinkOptions = {},
): Mark {
  const title =
    options.title !== undefined ? options.title : existingMark ? (existingMark.attrs.title ?? null) : null;
  const guid =
    options.guid !== undefined ? options.guid : existingMark ? (existingMark.attrs.guid ?? null) : null;
  const baseAttrs: Record<string, unknown> = existingMark
    ? {
        ...existingMark.attrs,
        href: cleanHref,
        title,
        guid,
      }
    : {
        href: cleanHref,
        title,
        id: null,
        classes: [],
        guid,
        extraAttrs: [],
      };
  return linkType.create(baseAttrs);
}

function findFirstLinkMark(
  state: EditorState,
  linkType: MarkType,
  from: number,
  to: number,
): Mark | null {
  let existingMark: Mark | null = null;
  state.doc.nodesBetween(from, to, (node) => {
    if (existingMark) return false;
    const found = node.marks.find((m) => m.type === linkType);
    if (found) {
      existingMark = found;
      return false;
    }
    return true;
  });
  return existingMark;
}

export function setLink(href: string, titleOrOptions?: string | SetLinkOptions): Command {
  return (state, dispatch, view) => {
    const linkType = fwmdSchema.marks.link;
    if (!linkType) return false;
    const cleanHref = href.trim();
    if (!cleanHref) {
      return removeLink()(state, dispatch, view);
    }

    const { from, to, empty } = state.selection;
    if (!isMarkAllowedAtSelection(state, linkType)) return false;

    const existingRange = empty ? findContiguousMarkRange(state, linkType) : null;
    const existingMark = existingRange?.mark ?? (!empty ? findFirstLinkMark(state, linkType, from, to) : null);
    const mark = resolveLinkMark(linkType, cleanHref, existingMark, normalizeLinkOptions(titleOrOptions));
    if (dispatch) {
      let tr = state.tr;
      if (!empty) {
        tr = tr.removeMark(from, to, linkType).addMark(from, to, mark);
      } else if (existingRange) {
        tr = tr
          .removeMark(existingRange.from, existingRange.to, linkType)
          .addMark(existingRange.from, existingRange.to, mark);
      } else {
        tr = tr
          .insertText(cleanHref, from, from)
          .addMark(from, from + cleanHref.length, mark)
          .removeStoredMark(linkType);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Inserts or updates a link with explicit display text, keeping non-link marks shared across the
 * replaced range (such as `strong` or `ws`) and all attributes on an existing link mark (such as `guid`).
 */
export function setLinkWithText(text: string, href: string, titleOrOptions?: string | SetLinkOptions): Command {
  return (state, dispatch, view) => {
    const linkType = fwmdSchema.marks.link;
    if (!linkType) return false;
    const cleanHref = href.trim();
    if (!cleanHref) {
      return removeLink()(state, dispatch, view);
    }

    const { from, to, empty, $from } = state.selection;
    if (!isMarkAllowedAtSelection(state, linkType)) return false;

    const nextText = text.trim() ? text : cleanHref;
    const existingRange = empty ? findContiguousMarkRange(state, linkType) : null;
    const rangeFrom = !empty ? from : existingRange ? existingRange.from : from;
    const rangeTo = !empty ? to : existingRange ? existingRange.to : to;
    const existingMark =
      existingRange?.mark ?? (rangeTo > rangeFrom ? findFirstLinkMark(state, linkType, rangeFrom, rangeTo) : null);
    const linkMark = resolveLinkMark(linkType, cleanHref, existingMark, normalizeLinkOptions(titleOrOptions));

    let preserved: Mark[];
    if (rangeTo > rangeFrom) {
      let common: Mark[] | null = null;
      state.doc.nodesBetween(rangeFrom, rangeTo, (node) => {
        if (!node.isInline) return true;
        const marks = node.marks.filter((m) => m.type !== linkType);
        common = common === null ? marks : common.filter((m) => marks.some((other) => other.eq(m)));
        return false;
      });
      preserved = common ?? [];
    } else {
      preserved = (state.storedMarks ?? $from.marks()).filter((m) => m.type !== linkType);
    }

    const marks = linkMark.addToSet(preserved);
    if (dispatch) {
      const node = state.schema.text(nextText, marks);
      let tr = state.tr.replaceWith(rangeFrom, rangeTo, node);
      const end = rangeFrom + nextText.length;
      if (empty && !existingRange) {
        tr = tr.setSelection(TextSelection.create(tr.doc, end)).removeStoredMark(linkType);
      } else {
        tr = tr.removeStoredMark(linkType);
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function removeLink(): Command {
  return (state, dispatch) => {
    const linkType = fwmdSchema.marks.link;
    if (!linkType) return false;
    const { from, to, empty } = state.selection;
    if (!empty) {
      if (dispatch) {
        dispatch(state.tr.removeMark(from, to, linkType));
      }
      return true;
    }
    const existingRange = findContiguousMarkRange(state, linkType);
    if (!existingRange) return false;
    if (dispatch) {
      dispatch(
        state.tr
          .removeMark(existingRange.from, existingRange.to, linkType)
          .removeStoredMark(linkType),
      );
    }
    return true;
  };
}

export function insertTable(rows = 3, cols = 3): Command {
  return (state, dispatch) => {
    const { table, table_row, table_header, table_cell, paragraph } = fwmdSchema.nodes;
    if (!table || !table_row || !table_header || !table_cell || !paragraph) return false;

    const rCount = Math.max(1, Math.floor(rows));
    const cCount = Math.max(1, Math.floor(cols));
    const tableRows: PmNode[] = [];

    for (let r = 0; r < rCount; r++) {
      const cells: PmNode[] = [];
      const cellType = r === 0 ? table_header : table_cell;
      for (let c = 0; c < cCount; c++) {
        cells.push(cellType.create(null, paragraph.create()));
      }
      tableRows.push(table_row.create(null, cells));
    }

    const tableNode = table.create(null, tableRows);
    if (dispatch) {
      const { tr, pos } = insertBlockAtSelection(state, tableNode);
      const firstCellCaret = pos + 4; // table(+1) > row(+1) > header(+1) > paragraph(+1)
      let finalTr = tr;
      if (firstCellCaret <= finalTr.doc.content.size) {
        finalTr = finalTr.setSelection(TextSelection.create(finalTr.doc, firstCellCaret));
      }
      dispatch(finalTr.scrollIntoView());
    }
    return true;
  };
}

export function isMarkAllowedAtSelection(state: EditorState, markType: MarkType): boolean {
  const { from, to, empty, $from } = state.selection;
  if (empty) return $from.parent.inlineContent && $from.parent.type.allowsMarkType(markType);
  let allowed = false;
  state.doc.nodesBetween(from, to, (node) => !(allowed ||= node.inlineContent && node.type.allowsMarkType(markType)));
  return allowed;
}

/**
 * Removes the language from bold, italic, links and the like that lie wholly inside the range,
 * so that the writing system chosen for the range is the one that shows. Returns how many
 * languages still set around the range a new span has to go inside.
 */
export function clearLanguageWithin(tr: EditorState['tr'], from: number, to: number): number {
  let outer = 0;
  const inside: { from: number; to: number; mark: Mark }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos, parent, index) => {
    if (!node.isInline || !parent) return true;
    for (const mark of node.marks) {
      if (mark.type === fwmdSchema.marks.ws || !languageOf(mark.attrs)) continue;
      let start = pos;
      let end = pos + node.nodeSize;
      for (let i = index - 1; i >= 0 && mark.isInSet(parent.child(i).marks); i--) start -= parent.child(i).nodeSize;
      for (let i = index + 1; i < parent.childCount && mark.isInSet(parent.child(i).marks); i++) end += parent.child(i).nodeSize;
      if (start >= from && end <= to) inside.push({ from: pos, to: pos + node.nodeSize, mark });
      else outer = Math.max(outer, Number(mark.attrs.nest ?? 0) + 1);
    }
    return false;
  });
  for (const { from: a, to: b, mark } of inside) {
    const classes = (mark.attrs.classes as string[]).filter((c) => c !== 'v' && c !== 'a');
    tr.removeMark(a, b, mark).addMark(a, b, mark.type.create({ ...mark.attrs, lang: null, dir: null, classes, nest: 0 }));
  }
  return outer;
}

/**
 * Toggles a `ws` mark on the current selection or stored marks.
 * If an identical `ws` mark is already active, removes it; if a different `ws` mark
 * is active, replaces it.
 */
export function toggleWritingSystem(opts: ToggleWritingSystemOptions): Command {
  return (state, dispatch) => {
    const wsType = fwmdSchema.marks.ws;
    if (!wsType) return false;

    const { from, to, empty, $from } = state.selection;
    // As the other marks, only where text can carry it: not in a code block.
    if (!isMarkAllowedAtSelection(state, wsType)) return false;

    const newMark = wsType.create({
      lang: opts.lang ?? null,
      via: opts.via ?? null,
      dir: opts.dir ?? null,
      id: null,
      classes: [],
      extraAttrs: [],
    });

    if (empty) {
      const currentMarks = state.storedMarks ?? $from.marks();
      const existing = currentMarks.find((m) => m.type === wsType);
      if (dispatch) {
        let tr = state.tr;
        if (existing && wsAttrsMatch(existing, opts)) {
          tr = tr.removeStoredMark(wsType);
        } else {
          if (existing) tr = tr.removeStoredMark(wsType);
          tr = tr.addStoredMark(newMark);
        }
        dispatch(tr);
      }
      return true;
    }

    let allHaveExact = true;
    let sawTextOrInline = false;
    state.doc.nodesBetween(from, to, (node) => {
      if (node.isInline) {
        sawTextOrInline = true;
        const m = node.marks.find((x) => x.type === wsType);
        if (!m || !wsAttrsMatch(m, opts)) {
          allHaveExact = false;
        }
      }
    });

    if (dispatch) {
      let tr = state.tr.removeMark(from, to, wsType);
      const outer = clearLanguageWithin(tr, from, to);
      if (!(sawTextOrInline && allHaveExact)) {
        // `nest` puts the new span inside any bold or link that keeps a language of its own.
        tr = tr.addMark(from, to, outer ? wsType.create({ ...newMark.attrs, nest: outer }) : newMark);
      }
      dispatch(tr.setMeta(attrsChangedOnPurpose, true));
    }
    return true;
  };
}

/**
 * Exits the active writing-system mark by clearing `ws` from `storedMarks`
 * so subsequent typing continues outside the span.
 */
export function exitWritingSystem(): Command {
  return (state, dispatch) => {
    const wsType = fwmdSchema.marks.ws;
    if (!wsType) return false;

    const activeMarks = state.storedMarks ?? state.selection.$from.marks();
    const hasWs = activeMarks.some((m) => m.type === wsType);
    if (!hasWs) return false;

    if (dispatch) {
      dispatch(state.tr.removeStoredMark(wsType));
    }
    return true;
  };
}

/**
 * Inserts a new valid `gloss_block` template at the current block position
 * using the document's `vernacular` and `analysis` defaults when present.
 */
export function insertGlossExample(): Command {
  return (state, dispatch) => {
    const glossType = fwmdSchema.nodes.gloss_block;
    if (!glossType) return false;
    const node = buildStarterGlossNode(state);

    if (dispatch) {
      const { tr, pos } = insertBlockAtSelection(state, node);
      let finalTr = tr;
      if (finalTr.doc.nodeAt(pos)?.type === glossType) {
        finalTr = finalTr.setSelection(NodeSelection.create(finalTr.doc, pos));
      }
      dispatch(finalTr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Inserts a `.example` `fenced_div` wrapping a starter `gloss_block`.
 */
export function insertExampleGroup(): Command {
  return (state, dispatch) => {
    const divType = fwmdSchema.nodes.fenced_div;
    const glossType = fwmdSchema.nodes.gloss_block;
    if (!divType || !glossType) return false;

    const glossNode = buildStarterGlossNode(state);
    const divNode = divType.create(
      {
        id: null,
        classes: ['example'],
        lang: null,
        via: null,
        dir: null,
        extraAttrs: [],
        fence: ':::',
      },
      [glossNode],
    );

    if (dispatch) {
      const { tr, pos } = insertBlockAtSelection(state, divNode);
      let finalTr = tr;
      const glossPos = pos + 1;
      if (finalTr.doc.nodeAt(glossPos)?.type === glossType) {
        finalTr = finalTr.setSelection(NodeSelection.create(finalTr.doc, glossPos));
      }
      dispatch(finalTr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Inserts a language-tagged `fenced_div` wrapping an empty paragraph and places the caret inside.
 */
export function insertLanguageSection(opts: {
  lang?: string | null;
  via?: 'v' | 'a' | null;
  dir?: 'ltr' | 'rtl' | null;
}): Command {
  return (state, dispatch) => {
    const divType = fwmdSchema.nodes.fenced_div;
    const paraType = fwmdSchema.nodes.paragraph;
    if (!divType || !paraType) return false;

    const divNode = divType.create(
      {
        id: null,
        classes: [],
        lang: opts.lang ?? null,
        via: opts.via ?? null,
        dir: opts.dir ?? null,
        extraAttrs: [],
        fence: ':::',
      },
      [paraType.create()],
    );

    if (dispatch) {
      const { tr, pos } = insertBlockAtSelection(state, divNode);
      const caretPos = pos + 2; // fenced_div(+1) > paragraph(+1)
      let finalTr = tr;
      if (caretPos <= finalTr.doc.content.size) {
        finalTr = finalTr.setSelection(TextSelection.create(finalTr.doc, caretPos));
      }
      dispatch(finalTr.scrollIntoView());
    }
    return true;
  };
}

/**
 * Returns deduplicated writing systems declared in front matter (`vernacular`, `analysis`,
 * `writing-systems`) and host overrides, resolved via `resolveWritingSystem`.
 */
export function getAvailableWritingSystems(
  meta?: Meta | null,
  overrides?: Record<string, WritingSystemOverride>,
): AvailableWritingSystem[] {
  const defaults = getMetaDefaults(meta);
  const resolver = createWsResolver(meta, overrides);
  const seen = new Map<string, AvailableWritingSystem>();

  const addTag = (rawTag: string, via?: 'v' | 'a') => {
    const tag = rawTag.trim();
    if (!tag) return;
    const lower = tag.toLowerCase();
    const existing = seen.get(lower);
    if (existing) {
      if (via && !existing.via) existing.via = via;
      return;
    }
    const resolved = resolver.resolve(tag);
    seen.set(lower, {
      tag,
      ...(via ? { via } : {}),
      ...(resolved.name ? { name: resolved.name } : {}),
      ...(resolved.direction ? { direction: resolved.direction } : {}),
      ...(resolved.font ? { font: resolved.font } : {}),
      ...(resolved.keyboard ? { keyboard: resolved.keyboard } : {}),
    });
  };

  if (defaults.vernacular) addTag(defaults.vernacular, 'v');
  if (defaults.analysis) addTag(defaults.analysis, 'a');

  if (meta && typeof meta === 'object') {
    const wsMap = meta['writing-systems'];
    if (wsMap && typeof wsMap === 'object') {
      for (const tag of Object.keys(wsMap)) {
        addTag(tag);
      }
    }
  }

  if (overrides) {
    for (const tag of Object.keys(overrides)) {
      addTag(tag);
    }
  }

  return [...seen.values()];
}

export function getActiveBlockType(state: EditorState): ActiveBlockType {
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 1; d--) {
    const node = $from.node(d);
    if (node.type.name === 'heading') {
      const lvl = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
      return `heading${lvl}` as ActiveBlockType;
    }
    if (node.type.name === 'code_block') return 'code_block';
    if (node.type.name === 'blockquote') return 'blockquote';
  }
  return 'paragraph';
}

export function isMarkActive(state: EditorState, markType: MarkType): boolean {
  const { from, to, empty, $from } = state.selection;
  if (empty) {
    const marks = state.storedMarks ?? $from.marks();
    return marks.some((m) => m.type === markType);
  }
  return state.doc.rangeHasMark(from, to, markType);
}
