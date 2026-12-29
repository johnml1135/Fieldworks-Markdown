/**
 * What Copy puts on the clipboard for other programs: a gloss as an aligned table in HTML, and as plain text
 * aligned words, lists with their markers and tables with a row per line. The table also holds the gloss's
 * source, so that this editor reads it back exactly (schema.ts).
 */
import { DOMSerializer, type Fragment, type Node as PmNode, Slice } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { type GlossModel, parseGlossTiers } from '../gloss-model.js';
import { applyTierStyle, FREE_LABELS, isRtlGloss } from '../nodeviews/gloss-nodeview.js';
import { fwmdSchema } from '../schema.js';
import { isBlank, serializeBlock } from '../write.js';
import type { WsResolver } from '../ws-resolve.js';
import { getExampleNumber } from './example-numbers.js';
import { getWsResolverFromState } from './ws-decorations.js';

/**
 * The number shown beside this gloss: that of the first in the selection with its source, which copying may have
 * rebuilt with the language around it.
 */
function exampleNumber(view: EditorView, node: PmNode, used: Set<number>): string | null {
  const { from, to } = view.state.selection;
  let found: number | null = null;
  view.state.doc.nodesBetween(from, to, (child, pos) => {
    if (found === null && child.type === node.type && child.attrs.raw === node.attrs.raw && !used.has(pos)) found = pos;
    return found === null;
  });
  if (found === null) return null;
  used.add(found);
  return getExampleNumber(view.state, found);
}

/** The free translation as it is; the others say which they are, as the editor's labels do. */
const freeLabel = (marker: GlossModel['freeTiers'][number]['marker']): string =>
  marker === 'ft' ? '' : `${FREE_LABELS[marker]}: `;

const CELL = 'border: none; padding: 0 0.8em 0 0; text-align: start; vertical-align: top';

/**
 * A column per word, or per morpheme where the gloss divides words, and a row per tier, then a row for each free
 * translation and note. Styles are inline: Word and Google Docs drop style sheets. Every text goes in as a text node.
 */
function glossTable(
  doc: Document,
  node: PmNode,
  model: GlossModel,
  resolver: WsResolver,
  label: string | null,
): HTMLElement {
  // The attributes that carry the block back into an editor are those of its `<pre>`.
  const [, attrs] = node.type.spec.toDOM!(node) as unknown as [string, Record<string, string>];
  const table = doc.createElement('table');
  for (const [name, value] of Object.entries(attrs)) table.setAttribute(name, value);
  table.setAttribute('data-fwmd-gloss-raw', String(node.attrs.raw));
  table.setAttribute('border', '0');
  let style = 'border-collapse: collapse; border: none';
  const rtl = isRtlGloss(model, resolver);
  if (rtl) {
    table.setAttribute('dir', 'rtl');
    style += '; direction: rtl';
  }
  table.setAttribute('style', style);
  const body = table.appendChild(doc.createElement('tbody'));
  const spans = model.words.map((word) => Math.max(1, word.morphs.length));
  const columns = spans.reduce((sum, n) => sum + n, 0);

  const cell = (row: HTMLTableRowElement, text: string, span = 1): HTMLTableCellElement => {
    const td = row.appendChild(doc.createElement('td'));
    if (span > 1) td.setAttribute('colspan', String(span));
    td.textContent = text;
    td.setAttribute('style', CELL);
    return td;
  };
  const tierCell = (
    row: HTMLTableRowElement,
    text: string,
    kind: 'vernacular' | 'analysis',
    tag: string | null,
    invalid: boolean | undefined,
    span = 1,
  ): void => {
    const td = cell(row, text, span);
    // Setting a style through the DOM rewrites all of it, `border: none` too: ours goes in front, as written.
    td.removeAttribute('style');
    applyTierStyle(td, resolver, kind, tag, invalid);
    const ofTier = td.getAttribute('style');
    td.setAttribute('style', ofTier ? `${CELL}; ${ofTier}` : CELL);
    // In a right-to-left table, a cell of another language would otherwise take the table's direction.
    if (rtl && td.lang && !td.dir) td.dir = 'ltr';
  };
  const addRow = () => body.appendChild(doc.createElement('tr'));

  const blankPunct = (word: GlossModel['words'][number], value: string): string =>
    word.ap === '*' && value === '*' ? '' : value;
  const words = addRow();
  model.words.forEach((word, i) => tierCell(words, word.tx, 'vernacular', model.txTag, model.txInvalidTag, spans[i]));
  const morphRow = (
    of: 'mb' | 'lc' | 'ge' | 'ps',
    kind: 'vernacular' | 'analysis',
    tag: string | null,
    invalid: boolean | undefined,
  ) => {
    const row = addRow();
    for (const word of model.words) {
      for (const morph of word.morphs) tierCell(row, blankPunct(word, morph[of] ?? ''), kind, tag, invalid);
    }
  };
  const wordRow = (
    of: 'wg' | 'wc' | 'wt',
    kind: 'vernacular' | 'analysis',
    tag: string | null,
    invalid: boolean | undefined,
  ) => {
    const row = addRow();
    model.words.forEach((word, i) => tierCell(row, blankPunct(word, word[of] ?? ''), kind, tag, invalid, spans[i]));
  };
  if (model.hasMorphemes) {
    morphRow('mb', 'vernacular', model.mbTag, model.mbInvalidTag);
    if (model.hasLc) morphRow('lc', 'vernacular', model.lcTag, model.lcInvalidTag);
    morphRow('ge', 'analysis', model.geTag, model.geInvalidTag);
  }
  if (model.hasPs) morphRow('ps', 'analysis', model.psTag, model.psInvalidTag);
  if (model.hasWg) wordRow('wg', 'analysis', model.wgTag, model.wgInvalidTag);
  if (model.hasWc) wordRow('wc', 'analysis', model.wcTag, model.wcInvalidTag);
  if (model.hasWt) wordRow('wt', 'analysis', model.wtTag, model.wtInvalidTag);
  if (model.hasAp && model.words.some((w) => w.ap !== 'approved' && w.ap !== '*')) {
    const row = addRow();
    model.words.forEach((word, i) => {
      const text = word.ap === 'approved' || word.ap === '*' ? '' : (word.ap ?? '');
      cell(row, text, spans[i]);
    });
  }
  for (const free of model.freeTiers) {
    tierCell(addRow(), freeLabel(free.marker) + free.text, 'analysis', free.tag, free.invalidTag, columns);
  }

  if (label) {
    const number = doc.createElement('td');
    number.setAttribute('style', CELL);
    number.setAttribute('rowspan', String(body.childElementCount));
    number.textContent = label;
    // On the left, as in the editor: that is the end of a right-to-left row.
    if (rtl) words.append(number);
    else words.prepend(number);
  }
  return table;
}

function htmlSerializer(view: () => EditorView): DOMSerializer {
  const base = DOMSerializer.fromSchema(fwmdSchema);
  let used = new Set<number>();
  const serializer = new DOMSerializer(
    {
      ...base.nodes,
      gloss_block: (node) => {
        const { state } = view();
        const resolver = getWsResolverFromState(state);
        const model = parseGlossTiers(String(node.attrs.raw), resolver.defaults);
        // A gloss that cannot be read shows its source in the editor too.
        if (!model.ok || model.words.length === 0) return base.nodes.gloss_block(node);
        const doc = view().dom.ownerDocument;
        return glossTable(doc, node, model, resolver, exampleNumber(view(), node, used));
      },
    },
    base.marks,
  );
  const fragment = serializer.serializeFragment.bind(serializer);
  let depth = 0;
  serializer.serializeFragment = (content, options, target) => {
    if (depth++ === 0) used = new Set();
    try {
      return fragment(content, options, target);
    } finally {
      depth--;
    }
  };
  return serializer;
}

/** Terminal columns a text takes: one for each letter with its marks. */
const segmenter = new Intl.Segmenter();
const width = (text: string): number => [...segmenter.segment(text)].length;

/** A word's morphemes as one token, the `-` or `=` between two said once. */
const joinMorphs = (morphs: readonly string[]): string =>
  morphs.reduce((out, m) => {
    if (!out) return m;
    const before = /[-=]$/.test(out);
    const after = /^[-=]/.test(m);
    return out + (before && after ? m.slice(1) : before || after ? m : `-${m}`);
  }, '');

/**
 * Words above their glosses, aligned with spaces: unlike tabs they line up whatever the tab width, in an e-mail
 * or a text editor. The alignment holds in a fixed-width font.
 */
function glossText(model: GlossModel, label: string | null): string {
  const rows: string[][] = [model.words.map((w) => w.tx)];
  if (model.hasMorphemes) {
    rows.push(model.words.map((w) => joinMorphs(w.morphs.map((m) => m.mb))));
    if (model.hasLc) rows.push(model.words.map((w) => w.morphs.map((m) => m.lc ?? '').join(' ')));
    rows.push(model.words.map((w) => joinMorphs(w.morphs.map((m) => m.ge))));
  }
  if (model.hasPs) rows.push(model.words.map((w) => joinMorphs(w.morphs.map((m) => m.ps ?? ''))));
  if (model.hasWg) rows.push(model.words.map((w) => w.wg ?? ''));
  if (model.hasWc) rows.push(model.words.map((w) => w.wc ?? ''));
  if (model.hasWt) rows.push(model.words.map((w) => w.wt ?? ''));
  const widths = model.words.map((_, i) => Math.max(...rows.map((row) => width(row[i]))));
  const lines = rows.map((row) =>
    row.map((text, i) => text + ' '.repeat(widths[i] - width(text) + 2)).join('').trimEnd(),
  );
  for (const free of model.freeTiers) lines.push(freeLabel(free.marker) + free.text);
  const margin = label ? ' '.repeat(label.length + 2) : '';
  return lines.map((line, i) => (i === 0 && label ? `${label}  ` : margin) + line).join('\n');
}

/**
 * A slice as plain text. ProseMirror's own leaves out what a node holds in its attributes: a gloss is its aligned
 * words, raw HTML and front matter their source, a rule `---` and a hard break a new line. Lists keep their markers
 * and a table row is one line. Text from inside one block is only that text.
 *
 * Below, `cut` is the depth of a node that the start of the slice is on, or 0: there the selection in the view
 * says whether an item is copied from its start, and which number it has.
 */
function plainText(slice: Slice, view: EditorView): string {
  const { $from } = view.state.selection;
  const used = new Set<number>();
  const inline = (node: PmNode): string => {
    if (node.isText) return node.text!;
    if (node.type.name === 'hard_break') return '\n';
    return node.type.spec.leafText?.(node) ?? '';
  };
  const blocks = (fragment: Fragment, between = '\n\n', cut = 0): string => {
    let out = '';
    let started = false;
    fragment.forEach((node) => {
      const text = node.isInline ? inline(node) : block(node, started || cut > slice.openStart ? 0 : cut);
      // A block that is not text, such as a `{...}` line, takes no line of its own.
      if (text === null) return;
      out += (started && !node.isInline ? between : '') + text;
      started = true;
    });
    return out;
  };
  const list = (node: PmNode, cut: number): string => {
    const items: string[] = [];
    const first = Number(node.attrs.order) + (cut ? $from.index(cut) : 0);
    node.forEach((item, _offset, i) => {
      const depth = cut && i === 0 && cut < slice.openStart ? cut + 1 : 0;
      const partly = depth > 0 && $from.pos > $from.start(depth) + $from.depth - depth;
      const marker = partly ? '' : node.type.name === 'ordered_list' ? `${first + i}. ` : '- ';
      const text = blocks(item.content, node.attrs.tight ? '\n' : '\n\n', depth && depth + 1);
      items.push(marker + text.replace(/\n(?!\n)/g, `\n${' '.repeat(marker.length)}`));
    });
    return items.join(node.attrs.tight ? '\n' : '\n\n');
  };
  const block = (node: PmNode, cut: number): string | null => {
    switch (node.type.name) {
      case 'gloss_block': {
        const model = parseGlossTiers(String(node.attrs.raw), getWsResolverFromState(view.state).defaults);
        if (!model.ok || model.words.length === 0) return serializeBlock(node);
        return glossText(model, exampleNumber(view, node, used));
      }
      case 'raw_html_block':
      case 'front_matter':
        return String(node.attrs.raw);
      case 'horizontal_rule':
        return '---';
      case 'bullet_list':
      case 'ordered_list':
        return list(node, cut);
      case 'table':
        return blocks(node.content, '\n');
      case 'table_row': {
        const cells: string[] = [];
        node.forEach((cell) => cells.push(blocks(cell.content, ' ').replace(/[\t\n]+/g, ' ')));
        return cells.join('\t');
      }
      default:
        if (node.isTextblock) return blocks(node.content);
        return node.isLeaf ? null : blocks(node.content, '\n\n', cut && cut + 1);
    }
  };

  // Open on both sides with one block all the way down: the selection is inside that block.
  let inside = slice.content;
  for (let depth = 1; depth <= Math.min(slice.openStart, slice.openEnd); depth++) {
    const nodes = inside.content.filter((node) => node.type.name !== 'attr_line');
    if (nodes.length !== 1) break;
    if (nodes[0].isTextblock) return blocks(nodes[0].content);
    inside = nodes[0].content;
  }
  return blocks(slice.content, '\n\n', 1);
}



/** Whether `content` is the metadata block and something more; an empty paragraph beside it is nothing. */
const metadataAndMore = ({ content }: Fragment): boolean =>
  content[0]?.type.name === 'front_matter' && content.slice(1).some((node) => !isBlank(node));

/**
 * The metadata block belongs to its document. A copy of it along with text leaves it behind, so other programs
 * never get it and another document never gets a second one; and a cut, paste or drop over everything does not
 * take it away. Selected by itself, it is copied and cut like anything else.
 */
export function clipboardPlugin(): Plugin {
  let view: EditorView;
  return new Plugin({
    view(editorView) {
      view = editorView;
      return {};
    },
    props: {
      clipboardSerializer: htmlSerializer(() => view),
      clipboardTextSerializer: (slice) => plainText(slice, view),
      transformCopied: (slice) =>
        metadataAndMore(slice.content)
          ? new Slice(slice.content.cut(slice.content.firstChild!.nodeSize), 0, slice.openEnd)
          : slice,
    },
    appendTransaction(transactions, before, after) {
      const metadata = before.doc.firstChild!;
      if (metadata.type.name !== 'front_matter' || after.doc.firstChild!.type.name === 'front_matter') return null;
      const events = transactions.map((tr) => tr.getMeta('uiEvent'));
      const keep =
        events.includes('paste') ||
        events.includes('drop') ||
        (events.includes('cut') && metadataAndMore(before.selection.content().content));
      return keep ? after.tr.insert(0, metadata) : null;
    },
  });
}
