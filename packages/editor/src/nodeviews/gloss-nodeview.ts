import type { Node as PmNode } from 'prosemirror-model';
import type { Decoration, EditorView, NodeView } from 'prosemirror-view';
import {
  type FreeTier,
  type GlossApproval,
  type GlossModel,
  editMorphCell,
  editWordCell,
  glossFreeText,
  isSenseGuid,
  parseGlossTiers,
  setMorphSense,
  splitMorphCell,
  writeGlossTiers,
} from '../gloss-model.js';
import { createSourceTextarea, type SourceTextarea } from '../source-textarea.js';
import type { FwmdEditorHost, PickerKind, PickerResult } from '../host.js';
import { getExampleNumber } from '../plugins/example-numbers.js';
import { escapeCssFontName, getWsResolverFromState } from '../plugins/ws-decorations.js';
import type { WsResolver } from '../ws-resolve.js';
import { diagClass } from '../plugins/diagnostics.js';
import {
  type GlossCellKey,
  type GlossCellKind,
  type GlossDivision,
  type GlossMark,
  cellToModelMorph,
  clearGlossCells,
  glossBody,
  isCellMarked,
  markedSpans,
  registerGlossCells,
  setGlossDivision,
} from '../gloss-cells.js';
import type { EditorDiagnostic } from '../host.js';

interface SavedFocus {
  mode: 'raw' | 'cell';
  selStart?: number;
  selEnd?: number;
  kind?: CellEntry['kind'];
  wordIdx?: number;
  morphIdx?: number;
  freeIdx?: number;
  caretOffset?: number;
  /** The caret was in a divided cell: where it was, as letters typed, whatever columns they land in. */
  pieces?: { count: number; letters: number; next: boolean };
}

/** The letters of a morpheme's text: not the joiners, nor the spaces and the periods that replace them. */
const lettersIn = (text: string): number => text.match(/[^-=.\s]/gu)?.length ?? 0;

/** The offset in `text` just after its `count`th letter. */
function offsetAfterLetters(text: string, count: number): number {
  let offset = 0;
  let seen = 0;
  for (const ch of text) {
    if (seen >= count) break;
    seen += lettersIn(ch);
    offset += ch.length;
  }
  return offset;
}

function getCaretOffsetIn(el: HTMLElement, doc: Document): number {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) {
    return (el.textContent ?? '').length;
  }
  const range = doc.createRange();
  range.selectNodeContents(el);
  range.setEnd(sel.anchorNode!, sel.anchorOffset);
  return range.toString().length;
}

function setCaretOffsetIn(el: HTMLElement, offset: number, doc: Document): void {
  const textLen = (el.textContent ?? '').length;
  const targetOffset = Math.max(0, Math.min(textLen, offset));
  const sel = doc.getSelection();
  if (!sel) return;
  const range = doc.createRange();
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let remaining = targetOffset;
  let placed = false;
  let textNode = walker.nextNode() as Text | null;
  while (textNode) {
    const len = textNode.data.length;
    if (remaining <= len) {
      range.setStart(textNode, remaining);
      range.collapse(true);
      placed = true;
      break;
    }
    remaining -= len;
    textNode = walker.nextNode() as Text | null;
  }
  if (!placed) {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

type EditableGlossCellKind = Extract<GlossCellKind, 'tx' | 'mb' | 'ge' | 'ps' | 'wg' | 'wc' | 'wt' | 'free'>;

interface CellEntry {
  el: HTMLElement;
  key: GlossCellKey;
  kind: EditableGlossCellKind;
  wordIdx: number;
  morphIdx: number;
  freeIdx: number;
  container: HTMLElement;
  wordEl: HTMLElement | null;
  /** The finding classes on the cell. */
  painted?: string;
  /**
   * The model when typing in this cell began: each keystroke divides an `mb` morpheme from there, and a cell
   * left blank goes back to it.
   */
  base?: GlossModel;
  /** The `-` or `=` the cell ended with when the person entered it; empty once they type a mark or remove it. */
  joiner?: string;
  /** The same for the one it started with. */
  lead?: string;
}

const isApShown = (model: GlossModel): boolean =>
  model.hasAp && model.words.some((w) => w.ap !== 'approved' && w.ap !== '*');

function getGlossJudgement(node: PmNode): string | null {
  const extra = (node.attrs.extraAttrs as readonly [string, string][] | undefined) ?? [];
  let found: string | null = null;
  for (const [k, v] of extra) {
    if (k === 'judgement') found = v;
  }
  return found !== null && /^\S+$/.test(found) ? found : null;
}

const apDisplayText = (ap: GlossApproval | undefined): string =>
  !ap || ap === 'approved' || ap === '*' ? '' : ap;

const setApElement = (el: HTMLElement, ap: GlossApproval | undefined, hidden: boolean): void => {
  el.hidden = hidden;
  el.textContent = apDisplayText(ap);
  el.className = 'fwmd-flex-ap';
  if (ap && ap !== 'approved' && ap !== '*') el.classList.add(`is-${ap}`);
};

export const FREE_LABELS: Record<FreeTier['marker'], string> = {
  ft: 'Free',
  lt: 'Lit',
  nt: 'Note',
};

/** Gives an element the language, direction and font of a tier; returns the tag, or none when there is none. */
export function applyTierStyle(
  el: HTMLElement,
  resolver: WsResolver,
  kind: 'vernacular' | 'analysis',
  explicitTag: string | null,
  invalidTag?: boolean,
): string | undefined {
  const tag = invalidTag
    ? null
    : explicitTag || (kind === 'vernacular' ? resolver.defaults.vernacular : resolver.defaults.analysis) || null;
  if (!tag) return undefined;
  const ws = resolver.resolve(tag);
  el.setAttribute('lang', tag);
  if (ws.direction) el.setAttribute('dir', ws.direction);
  if (ws.font) el.style.fontFamily = `'${escapeCssFontName(ws.font)}'`;
  if (ws.fontSizeScale !== undefined && ws.fontSizeScale !== 1) {
    el.style.fontSize = `${ws.fontSizeScale}em`;
  }
  return tag;
}

/** Whether the words run right to left, as the `\\tx` writing system says. */
export function isRtlGloss(model: GlossModel, resolver: WsResolver): boolean {
  const tag = model.txInvalidTag ? null : model.txTag || resolver.defaults.vernacular || null;
  return !!tag && resolver.resolve(tag).direction === 'rtl';
}

function formatTierTag(marker: string, tag: string | null): string {
  return tag !== null ? `\\${marker}-${tag}` : `\\${marker}`;
}

export class GlossNodeView implements NodeView {
  readonly dom: HTMLElement;
  private readonly numEl: HTMLSpanElement;
  private readonly rawToggleBtn: HTMLButtonElement;
  private readonly bodyEl: HTMLDivElement;

  private node: PmNode;
  private rawMode = false;
  private lastCommittedRaw: string;
  private lastJudgement: string | null;
  private lastEditable: boolean;
  private lastResolver: WsResolver;
  private rendering = false;
  private destroyed = false;
  private model: GlossModel | null = null;
  private rawBox: SourceTextarea | null = null;
  private invalidNoteEl: HTMLDivElement | null = null;
  private judgementEl: HTMLSpanElement | null = null;
  private cells: CellEntry[] = [];
  private lcEls = new Map<string, HTMLElement>();
  private apEls: HTMLElement[] = [];
  private apLabelEl: HTMLElement | null = null;
  /** Set while the text has more morphemes in one column than the grid shows, until the cell is left. */
  private divided: GlossDivision | null = null;
  private unsubscribeEditable?: () => void;
  private decorations: readonly Decoration[];
  /** What the underlines on screen were drawn from; empty when there are none. */
  private paintedFor = '';
  private renders = 0;

  constructor(
    node: PmNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly host: FwmdEditorHost,
    private readonly isEditable: () => boolean,
    decorations: readonly Decoration[],
    subscribeEditable?: (cb: () => void) => () => void,
    private readonly hasPicker: (kind: PickerKind) => boolean = () => true,
  ) {
    this.node = node;
    this.decorations = decorations;
    this.lastCommittedRaw = String(node.attrs.raw || '');
    this.lastJudgement = getGlossJudgement(node);
    this.lastEditable = isEditable();
    this.lastResolver = getWsResolverFromState(view.state);
    this.unsubscribeEditable = subscribeEditable?.(() => {
      if (this.isEditable() !== this.lastEditable) {
        this.renderBody();
        return;
      }
      for (const btn of this.bodyEl.querySelectorAll<HTMLButtonElement>('.fwmd-flex-picker-btn')) {
        btn.hidden = !this.hasPicker(btn.getAttribute('data-kind') as PickerKind);
      }
    });

    const doc = view.dom.ownerDocument;
    this.dom = doc.createElement('div');
    this.dom.className = 'fwmd-gloss';
    this.dom.setAttribute('data-fwmd-gloss', 'true');
    Object.assign(this.dom, { fwmdGetPos: getPos });

    this.numEl = doc.createElement('span');
    this.numEl.className = 'fwmd-gloss-num';
    this.numEl.contentEditable = 'false';

    this.rawToggleBtn = doc.createElement('button');
    this.rawToggleBtn.type = 'button';
    this.rawToggleBtn.className = 'fwmd-gloss-raw-toggle';
    this.rawToggleBtn.contentEditable = 'false';
    this.rawToggleBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    this.rawToggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.rawMode = this.rawBox === null;
      this.renderBody();
    });

    this.bodyEl = doc.createElement('div');
    this.bodyEl.className = 'fwmd-gloss-body';

    this.dom.appendChild(this.numEl);
    this.dom.appendChild(this.rawToggleBtn);
    this.dom.appendChild(this.bodyEl);

    this.updateNumber(decorations);
    this.renderBody();
  }

  /**
   * Underlines the cells the findings are on, by class alone, so the cell being typed in is not redrawn. The
   * block is underlined when a finding's cells are not on screen.
   */
  private paintMarks(): void {
    const marks: { severity: EditorDiagnostic['severity']; gloss: GlossMark }[] = [];
    for (const d of this.decorations) {
      const { diagnostic, gloss } = d.spec as { diagnostic?: EditorDiagnostic; gloss?: GlossMark };
      if (diagnostic && gloss) marks.push({ severity: diagnostic.severity, gloss });
    }
    if (marks.length === 0 && !this.paintedFor) return;
    const raw = String(this.node.attrs.raw || '');
    const at = marks.map((m) => [m.severity, m.gloss.raw === raw ? m.gloss.at : null] as const);
    // Findings sent again, or a second call for one edit, leave the page alone.
    const key = marks.length > 0 ? JSON.stringify([this.renders, this.divided, raw, at]) : '';
    if (key === this.paintedFor) return;
    this.paintedFor = key;

    const body = glossBody(raw);
    const classes = this.cells.map(() => new Set<string>());
    const block = new Set<EditorDiagnostic['severity']>();
    for (const [severity, stretch] of at) {
      const marked = stretch ? markedSpans(body, stretch) : [];
      let shown = false;
      this.cells.forEach((c, i) => {
        if (!isCellMarked(marked, c.key, this.divided)) return;
        classes[i].add(diagClass(severity));
        shown = true;
      });
      if (!shown) block.add(severity);
    }
    this.cells.forEach((cell, i) => {
      const wanted = [...classes[i]].sort().join(' ');
      if (wanted === (cell.painted ?? '')) return;
      if (cell.painted) cell.el.classList.remove(...cell.painted.split(' '));
      if (wanted) cell.el.classList.add(...classes[i]);
      cell.painted = wanted;
    });
    // Not the classes themselves, which ProseMirror puts on the block for its own findings.
    const worst = (['error', 'warning', 'info'] as const).find((s) => block.has(s));
    if ((this.dom.getAttribute('data-fwmd-diag') ?? undefined) === worst) return;
    if (worst) this.dom.setAttribute('data-fwmd-diag', worst);
    else this.dom.removeAttribute('data-fwmd-diag');
  }

  private updateNumber(decorations: readonly Decoration[]): void {
    let label: string | null = null;
    for (const d of decorations) {
      const attrs = (d as unknown as { type?: { attrs?: Record<string, string> } }).type?.attrs;
      if (attrs && attrs['data-example-number']) {
        label = attrs['data-example-number'];
        break;
      }
    }
    if (label === null) {
      const pos = this.getPos();
      if (pos !== undefined) {
        label = getExampleNumber(this.view.state, pos);
      }
    }
    // An update that only brings findings writes nothing.
    if (this.numEl.textContent !== (label ?? '')) this.numEl.textContent = label ?? '';
    if (this.numEl.hidden !== !label) this.numEl.hidden = !label;
  }

  private applyTierStyle(
    el: HTMLElement,
    kind: 'vernacular' | 'analysis',
    explicitTag: string | null,
    invalidTag?: boolean,
  ): string | undefined {
    return applyTierStyle(el, this.lastResolver, kind, explicitTag, invalidTag);
  }

  private syncRawValidity(
    raw: string,
    reparsed = parseGlossTiers(raw, this.lastResolver.defaults),
  ): void {
    if (!this.rawBox) return;
    if (reparsed.ok) {
      this.dom.classList.remove('is-invalid');
      this.invalidNoteEl?.remove();
      this.invalidNoteEl = null;
      this.rawToggleBtn.hidden = !this.isEditable();
      this.rawToggleBtn.textContent = 'Grid';
      this.rawToggleBtn.title = 'Switch to interlinear grid view';
    } else {
      this.dom.classList.add('is-invalid');
      this.rawToggleBtn.hidden = true;
      if (!this.invalidNoteEl) {
        const note = this.view.dom.ownerDocument.createElement('div');
        note.className = 'fwmd-gloss-invalid-note';
        this.bodyEl.insertBefore(note, this.rawBox.textarea);
        this.invalidNoteEl = note;
      }
      this.invalidNoteEl.textContent = reparsed.message;
    }
  }

  private commitRaw(newRaw: string): void {
    const pos = this.getPos();
    if (pos === undefined) return;
    if (newRaw !== this.node.attrs.raw) {
      this.lastCommittedRaw = newRaw;
      const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        raw: newRaw,
      });
      this.view.dispatch(tr);
    }

    this.syncRawValidity(newRaw);
  }

  /** Edits a copy of the model and commits it only if the result reads back; else the example stays as it was. */
  private applyEdit(edit: (model: GlossModel) => void, from = this.model): boolean {
    if (!from) return false;
    const next = structuredClone(from);
    edit(next);
    const written = writeGlossTiers(next, this.lastResolver.defaults);
    this.bodyEl.querySelector('.fwmd-gloss-refused-note')?.remove();
    if (!written.ok) {
      this.showRefusal(`Not changed: ${written.message}`);
      return false;
    }
    this.model = next;
    this.commitRaw(written.raw);
    return true;
  }

  private showRefusal(message: string): void {
    this.bodyEl.querySelector('.fwmd-gloss-refused-note')?.remove();
    const note = this.view.dom.ownerDocument.createElement('div');
    note.className = 'fwmd-gloss-invalid-note fwmd-gloss-refused-note';
    note.setAttribute('role', 'alert');
    note.textContent = message;
    this.bodyEl.prepend(note);
  }

  /**
   * What has to be unchanged for a pick to be written: the example's words, the morphemes of the clicked word
   * and the clicked morpheme itself, as the source has them now.
   */
  private pickTarget(wordIdx: number, morphIdx: number): { model: GlossModel; key: string } | null {
    const model = parseGlossTiers(String(this.node.attrs.raw || ''), this.lastResolver.defaults);
    const word = model.ok ? model.words[wordIdx] : undefined;
    if (!model.ok || !word?.morphs[morphIdx]) return null;
    const key = JSON.stringify([
      { ...this.node.attrs, raw: null },
      model.words.map((w) => w.tx),
      wordIdx,
      morphIdx,
      word.morphs.map((m) => m.mb),
      word.morphs[morphIdx],
    ]);
    return { model, key };
  }

  private takePick(result: PickerResult, wordIdx: number, morphIdx: number, clicked: string | undefined): void {
    const now = this.pickTarget(wordIdx, morphIdx);
    // The view is hidden while the whole document is open as source: a change there would be lost.
    const open = !this.destroyed && this.isEditable() && this.view.dom.style.display !== 'none';
    if (!open || !now || now.key !== clicked) {
      const message = 'The picked entry was not written: the example changed while the list was open.';
      if (!this.destroyed) this.showRefusal(message);
      this.host.onPickNotApplied?.(message);
      return;
    }
    const applied = this.applyEdit((model) => {
      if (typeof result.text === 'string') editMorphCell(model, wordIdx, morphIdx, 'mb', result.text);
      if (typeof result.gloss === 'string') editMorphCell(model, wordIdx, morphIdx, 'ge', result.gloss);
      if (typeof result.pos === 'string' && model.hasPs) editMorphCell(model, wordIdx, morphIdx, 'ps', result.pos);
      // A pick that returns only a guid, with no gloss or text, is ignored: the sense would then disagree with
      // the visible morpheme and gloss.
      if (typeof result.gloss === 'string' || typeof result.text === 'string') {
        setMorphSense(model, wordIdx, morphIdx, result.guid);
      }
    }, now.model);
    if (applied) this.renderBody();
  }

  /** The language of a tier's text, or none when its tag is not one. */
  private tierLang(tag: string | null, invalid: boolean | undefined): string | undefined {
    return invalid ? undefined : tag || this.lastResolver.defaults.vernacular || undefined;
  }

  /** Where the morpheme of a grid column is in the model. */
  private modelMorph(wordIdx: number, morphIdx: number): number {
    return cellToModelMorph({ kind: 'mb', word: wordIdx, morph: morphIdx, free: -1 }, this.divided);
  }

  /** Records how far the grid is behind the text with the single cell owner. */
  private setDivided(entry: CellEntry, added: number): void {
    this.divided = added > 0 ? { word: entry.wordIdx, morph: entry.morphIdx, added } : null;
    setGlossDivision(this.dom, this.divided);
    this.paintMarks();
  }

  private captureFocus(doc: Document): SavedFocus | null {
    const activeEl = doc.activeElement;
    if (!activeEl || !this.bodyEl.contains(activeEl)) return null;
    const raw = this.rawBox?.textarea;
    if (raw && activeEl === raw) {
      return {
        mode: 'raw',
        selStart: raw.selectionStart ?? 0,
        selEnd: raw.selectionEnd ?? 0,
      };
    }
    const entry = this.cells.find((c) => c.el === activeEl || c.el.contains(activeEl));
    if (!entry) return null;
    const caretOffset = getCaretOffsetIn(entry.el, doc);
    const d = this.divided;
    let pieces: SavedFocus['pieces'];
    if (d && entry.kind === 'mb' && entry.wordIdx === d.word && entry.morphIdx === d.morph) {
      const text = entry.el.textContent ?? '';
      const before = text.slice(0, caretOffset);
      pieces = {
        count: d.added + 1,
        letters: lettersIn(before),
        // After a joiner the caret is at the start of the next morpheme.
        next: /[-=]\s*$/u.test(before) && lettersIn(text.slice(caretOffset)) > 0,
      };
    }
    return {
      mode: 'cell',
      kind: entry.kind,
      wordIdx: entry.wordIdx,
      morphIdx: this.modelMorph(entry.wordIdx, entry.morphIdx),
      freeIdx: entry.freeIdx,
      // From a cell left empty, as before an Undo, the caret goes to the end of what comes back.
      caretOffset: (entry.el.textContent ?? '').trim() ? caretOffset : undefined,
      ...(pieces ? { pieces } : {}),
    };
  }

  private restoreFocus(saved: SavedFocus | null, doc: Document): void {
    if (!saved) return;
    const raw = this.rawBox?.textarea;
    if (saved.mode === 'raw' && raw) {
      raw.focus();
      const len = raw.value.length;
      const start = Math.max(0, Math.min(len, saved.selStart ?? len));
      const end = Math.max(start, Math.min(len, saved.selEnd ?? start));
      raw.setSelectionRange(start, end);
      return;
    }
    if (saved.mode === 'cell' && this.cells.length > 0) {
      const target =
        this.cells.find(
          (c) =>
            c.kind === saved.kind &&
            c.wordIdx === saved.wordIdx &&
            c.morphIdx === saved.morphIdx &&
            c.freeIdx === saved.freeIdx,
        ) ??
        this.cells.find((c) => c.kind === saved.kind && c.wordIdx === saved.wordIdx) ??
        this.cells[0];
      if (saved.pieces) {
        this.restoreInPieces(saved, saved.pieces, doc);
        return;
      }
      target.el.focus();
      setCaretOffsetIn(target.el, saved.caretOffset ?? (target.el.textContent ?? '').length, doc);
    }
  }

  /** Puts the caret after the same letter, in whichever of the divided cell's columns now holds it. */
  private restoreInPieces(saved: SavedFocus, pieces: NonNullable<SavedFocus['pieces']>, doc: Document): void {
    const columns = this.cells.filter(
      (c) =>
        c.kind === 'mb' &&
        c.wordIdx === saved.wordIdx &&
        c.morphIdx >= saved.morphIdx! &&
        c.morphIdx < saved.morphIdx! + pieces.count,
    );
    let { letters, next } = pieces;
    for (const [i, cell] of columns.entries()) {
      const text = cell.el.textContent ?? '';
      const here = lettersIn(text);
      if (i === columns.length - 1 || letters < here || (letters === here && !next)) {
        cell.el.focus();
        setCaretOffsetIn(cell.el, offsetAfterLetters(text, letters), doc);
        return;
      }
      if (letters === here) next = false;
      letters -= here;
    }
  }

  private syncReadOnlyRows(): void {
    const model = this.model;
    if (!model) return;
    if (model.hasAp) {
      const showAp = isApShown(model);
      if (this.apLabelEl) this.apLabelEl.hidden = !showAp;
      this.apEls.forEach((el, wIdx) => setApElement(el, model.words[wIdx]?.ap, !showAp));
    }
    if (model.hasLc) {
      model.words.forEach((word, wIdx) => {
        word.morphs.forEach((morph, mIdx) => {
          const el = this.lcEls.get(`${wIdx}:${mIdx}`);
          if (el) el.textContent = morph.lc ?? '';
        });
      });
    }
  }

  private renderBody(): void {
    const doc = this.view.dom.ownerDocument;
    const savedFocus = this.captureFocus(doc);
    const editable = this.isEditable();
    this.lastEditable = editable;
    this.divided = null;
    this.cells = [];
    this.lcEls = new Map();
    this.apEls = [];
    this.apLabelEl = null;
    this.renders++;
    this.rawBox?.destroy();
    this.rawBox = null;
    this.invalidNoteEl = null;
    this.judgementEl = null;
    // Removing the focused cell fires its `blur`, which is not the person leaving it.
    this.rendering = true;
    this.bodyEl.textContent = '';
    this.rendering = false;

    const raw = String(this.node.attrs.raw || '');
    const judgement = getGlossJudgement(this.node);
    const prevJudgement = this.lastJudgement;
    this.lastJudgement = judgement;
    if (judgement) {
      if (judgement !== prevJudgement || this.dom.getAttribute?.('data-judgement') !== judgement) {
        this.dom.setAttribute('data-judgement', judgement);
      }
    } else if (prevJudgement) {
      this.dom.removeAttribute('data-judgement');
    }
    const parsed = parseGlossTiers(raw, this.lastResolver.defaults);

    this.rawToggleBtn.hidden = !editable || !parsed.ok;
    this.rawToggleBtn.textContent = this.rawMode ? 'Grid' : 'Source';
    this.rawToggleBtn.title = this.rawMode
      ? 'Switch to interlinear grid view'
      : 'Edit gloss Markdown source';

    if (!parsed.ok || this.rawMode) {
      this.model = null;
      this.dom.classList.toggle('is-invalid', !parsed.ok);
      this.dom.classList.toggle('is-raw', true);
      this.dom.classList.remove('is-rtl');

      if (!parsed.ok) {
        const note = doc.createElement('div');
        note.className = 'fwmd-gloss-invalid-note';
        note.textContent = parsed.message;
        this.invalidNoteEl = note;
        this.bodyEl.appendChild(note);
      }

      const box = createSourceTextarea({
        doc,
        className: 'fwmd-gloss-raw',
        readOnly: !editable,
        minRows: 2,
        onInput: (val) => this.commitRaw(val),
        onFocus: () => this.dom.classList.add('is-focused'),
        onBlur: () => {
          this.dom.classList.remove('is-focused');
          if (!this.rawMode) {
            const p = parseGlossTiers(String(this.node.attrs.raw || ''), this.lastResolver.defaults);
            if (p.ok) {
              this.renderBody();
            }
          }
        },
      });
      this.bodyEl.appendChild(box.textarea);
      // After it is in the page, where its height can be measured.
      box.setValue(raw);
      this.rawBox = box;
      registerGlossCells(this.dom, []);
      this.paintMarks();
      this.restoreFocus(savedFocus, doc);
      return;
    }

    this.dom.classList.remove('is-invalid', 'is-raw');
    this.model = parsed;

    const wrap = doc.createElement('div');
    wrap.className = 'fwmd-flex-wrap';

    const showAp = isApShown(parsed);
    const legendParts = ['Word'];
    if (parsed.hasMorphemes) {
      legendParts.push('Morphemes');
      if (parsed.hasLc) legendParts.push('Lex. Entries');
      legendParts.push('Lex. Gloss');
    }
    if (parsed.hasPs) legendParts.push('Category');
    if (parsed.hasWg) legendParts.push('Word Gloss');
    if (parsed.hasWc) legendParts.push('Word Cat.');
    if (parsed.hasWt) legendParts.push('Word Trans.');
    const legend = doc.createElement('div');
    legend.className = 'fwmd-flex-legend';
    legend.textContent = legendParts.join(' · ');
    wrap.appendChild(legend);

    const line = doc.createElement('div');
    line.className = 'fwmd-flex-line';

    const isRtl = isRtlGloss(parsed, this.lastResolver);
    if (isRtl) line.setAttribute('dir', 'rtl');
    this.dom.classList.toggle('is-rtl', isRtl);

    // Left tier-label gutter
    const labels = doc.createElement('div');
    labels.className = 'fwmd-flex-labels';

    const addLabel = (text: string, title: string, extraCls?: string): HTMLElement => {
      const el = doc.createElement('div');
      el.className = extraCls ? `fwmd-flex-lbl ${extraCls}` : 'fwmd-flex-lbl';
      el.textContent = text;
      el.title = title;
      labels.appendChild(el);
      return el;
    };

    addLabel('Word', formatTierTag('tx', parsed.txTag), 'tx');
    if (parsed.hasMorphemes) {
      addLabel('Morphemes', formatTierTag('mb', parsed.mbTag));
      if (parsed.hasLc) addLabel('Lex. Entries', formatTierTag('lc', parsed.lcTag));
      addLabel('Lex. Gloss', formatTierTag('ge', parsed.geTag));
    }
    if (parsed.hasPs) {
      addLabel('Category', formatTierTag('ps', parsed.psTag));
    }
    if (parsed.hasWg) {
      addLabel('Word Gloss', formatTierTag('wg', parsed.wgTag));
    }
    if (parsed.hasWc) {
      addLabel('Word Cat.', formatTierTag('wc', parsed.wcTag));
    }
    if (parsed.hasWt) {
      addLabel('Word Trans.', formatTierTag('wt', parsed.wtTag));
    }
    if (parsed.hasAp) {
      this.apLabelEl = addLabel('Approval', '\\ap', 'ap');
      this.apLabelEl.hidden = !showAp;
    }
    line.appendChild(labels);

    if (judgement) {
      const badge = doc.createElement('span');
      badge.className = 'fwmd-gloss-judgement';
      badge.contentEditable = 'false';
      badge.textContent = judgement;
      this.judgementEl = badge;
      line.appendChild(badge);
    }

    const wordsWrap = doc.createElement('div');
    wordsWrap.className = 'fwmd-flex-words';
    line.appendChild(wordsWrap);

    // Word bundles
    parsed.words.forEach((word, wIdx) => {
      const wordEl = doc.createElement('div');
      wordEl.className = 'fwmd-flex-word';

      const txCell = doc.createElement('div');
      txCell.className = 'fwmd-flex-tx fwmd-flex-cell';
      const txInput = this.createEditableCell(
        word.tx,
        editable,
        'tx',
        wIdx,
        -1,
        -1,
        txCell,
        wordEl,
      );
      this.applyTierStyle(txInput, 'vernacular', parsed.txTag, parsed.txInvalidTag);
      txCell.appendChild(txInput);
      wordEl.appendChild(txCell);

      if (parsed.hasMorphemes) {
        const morphsEl = doc.createElement('div');
        morphsEl.className = 'fwmd-flex-morphs';

        word.morphs.forEach((morph, mIdx) => {
          const mcol = doc.createElement('div');
          mcol.className = 'fwmd-flex-mcol';

          // mb
          const mbCell = doc.createElement('div');
          mbCell.className = 'fwmd-flex-mb fwmd-flex-cell';
          const mbInput = this.createEditableCell(
            morph.mb,
            editable,
            'mb',
            wIdx,
            mIdx,
            -1,
            mbCell,
            wordEl,
          );
          const mbLang = this.applyTierStyle(
            mbInput,
            'vernacular',
            parsed.mbTag,
            parsed.mbInvalidTag,
          );
          mbCell.appendChild(mbInput);
          if (editable && this.host.openPicker) {
            mbCell.appendChild(this.createPickerButton('morpheme', wIdx, mIdx, mbLang));
          }
          mcol.appendChild(mbCell);

          // lc (read-only display row)
          if (parsed.hasLc) {
            const lcCell = doc.createElement('div');
            lcCell.className = 'fwmd-flex-lc';
            lcCell.contentEditable = 'false';
            lcCell.textContent = morph.lc ?? '';
            this.applyTierStyle(lcCell, 'vernacular', parsed.lcTag, parsed.lcInvalidTag);
            this.lcEls.set(`${wIdx}:${mIdx}`, lcCell);
            mcol.appendChild(lcCell);
          }

          // ge
          const geCell = doc.createElement('div');
          geCell.className = 'fwmd-flex-ge fwmd-flex-cell';
          const geInput = this.createEditableCell(
            morph.ge,
            editable,
            'ge',
            wIdx,
            mIdx,
            -1,
            geCell,
            wordEl,
          );
          const geLang = this.applyTierStyle(
            geInput,
            'analysis',
            parsed.geTag,
            parsed.geInvalidTag,
          );
          geCell.appendChild(geInput);
          if (editable && this.host.openPicker) {
            geCell.appendChild(this.createPickerButton('gloss', wIdx, mIdx, geLang));
          }
          mcol.appendChild(geCell);

          // ps
          if (parsed.hasPs) {
            const psCell = doc.createElement('div');
            psCell.className = 'fwmd-flex-ps fwmd-flex-cell';
            const psInput = this.createEditableCell(
              morph.ps ?? '',
              editable,
              'ps',
              wIdx,
              mIdx,
              -1,
              psCell,
              wordEl,
            );
            const psLang = this.applyTierStyle(
              psInput,
              'analysis',
              parsed.psTag,
              parsed.psInvalidTag,
            );
            psCell.appendChild(psInput);
            if (editable && this.host.openPicker) {
              psCell.appendChild(this.createPickerButton('gloss', wIdx, mIdx, psLang));
            }
            mcol.appendChild(psCell);
          }

          morphsEl.appendChild(mcol);
        });

        wordEl.appendChild(morphsEl);
      }

      // wg (editable word-level cell)
      if (parsed.hasWg) {
        const wgCell = doc.createElement('div');
        wgCell.className = 'fwmd-flex-wg fwmd-flex-cell';
        const wgInput = this.createEditableCell(
          word.wg ?? '',
          editable,
          'wg',
          wIdx,
          -1,
          -1,
          wgCell,
          wordEl,
        );
        this.applyTierStyle(wgInput, 'analysis', parsed.wgTag, parsed.wgInvalidTag);
        wgCell.appendChild(wgInput);
        wordEl.appendChild(wgCell);
      }

      // wc (editable word-level cell)
      if (parsed.hasWc) {
        const wcCell = doc.createElement('div');
        wcCell.className = 'fwmd-flex-wc fwmd-flex-cell';
        const wcInput = this.createEditableCell(
          word.wc ?? '',
          editable,
          'wc',
          wIdx,
          -1,
          -1,
          wcCell,
          wordEl,
        );
        this.applyTierStyle(wcInput, 'analysis', parsed.wcTag, parsed.wcInvalidTag);
        wcCell.appendChild(wcInput);
        wordEl.appendChild(wcCell);
      }

      // wt (editable word-level free translation)
      if (parsed.hasWt) {
        const wtCell = doc.createElement('div');
        wtCell.className = 'fwmd-flex-wt fwmd-flex-cell';
        const wtInput = this.createEditableCell(
          word.wt ?? '',
          editable,
          'wt',
          wIdx,
          -1,
          -1,
          wtCell,
          wordEl,
        );
        this.applyTierStyle(wtInput, 'analysis', parsed.wtTag, parsed.wtInvalidTag);
        wtCell.appendChild(wtInput);
        wordEl.appendChild(wtCell);
      }

      // ap (read-only indicator, shown only when any word is not approved/*)
      if (parsed.hasAp) {
        const apEl = doc.createElement('div');
        apEl.contentEditable = 'false';
        setApElement(apEl, word.ap, !showAp);
        this.apEls.push(apEl);
        wordEl.appendChild(apEl);
      }

      wordsWrap.appendChild(wordEl);
    });

    wrap.appendChild(line);

    // Free translation / literal / note rows
    if (parsed.freeTiers.length > 0) {
      const freeBlock = doc.createElement('div');
      freeBlock.className = 'fwmd-flex-free-block';

      parsed.freeTiers.forEach((ft, fIdx) => {
        const row = doc.createElement('div');
        row.className = 'fwmd-flex-free-row';

        const lbl = doc.createElement('span');
        lbl.className = 'fwmd-flex-free-lbl';
        lbl.textContent = FREE_LABELS[ft.marker];
        lbl.title = formatTierTag(ft.marker, ft.tag);

        const val = this.createEditableCell(
          ft.text,
          editable,
          'free',
          -1,
          -1,
          fIdx,
          row,
          null,
        );
        val.classList.add('fwmd-flex-free-val');
        this.applyTierStyle(val, 'analysis', ft.tag, ft.invalidTag);

        row.appendChild(lbl);
        row.appendChild(val);
        freeBlock.appendChild(row);
      });

      wrap.appendChild(freeBlock);
    }

    this.bodyEl.appendChild(wrap);
    registerGlossCells(this.dom, this.cells, this.divided);
    this.paintMarks();
    this.restoreFocus(savedFocus, doc);
  }

  private createPickerButton(
    kind: 'morpheme' | 'gloss',
    wordIdx: number,
    morphIdx: number,
    lang?: string,
  ): HTMLButtonElement {
    const doc = this.view.dom.ownerDocument;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'fwmd-flex-picker-btn';
    btn.tabIndex = -1;
    btn.contentEditable = 'false';
    btn.title = kind === 'morpheme' ? 'Pick morpheme' : 'Pick gloss';
    btn.textContent = '▾';
    btn.setAttribute('data-kind', kind);
    btn.hidden = !this.hasPicker(kind);
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.host.openPicker || !this.model) return;
      const at = this.modelMorph(wordIdx, morphIdx);
      const word = this.model.words[wordIdx];
      const morph = word?.morphs[at];
      if (!word || !morph) return;
      const clicked = this.pickTarget(wordIdx, at)?.key;
      const { mbTag, mbInvalidTag, txTag, txInvalidTag } = this.model;
      const exampleLang = this.tierLang(mbTag, mbInvalidTag) ?? this.tierLang(txTag, txInvalidTag);
      const result = await this.host.openPicker({
        kind,
        word: word.tx,
        morpheme: morph.mb,
        lang,
        ...(exampleLang ? { exampleLang } : {}),
        ...(morph.sn && isSenseGuid(morph.sn) ? { currentGuid: morph.sn } : {}),
      });
      if (result) this.takePick(result, wordIdx, at, clicked);
    });
    return btn;
  }

  private createEditableCell(
    value: string,
    editable: boolean,
    kind: CellEntry['kind'],
    wordIdx: number,
    morphIdx: number,
    freeIdx: number,
    container: HTMLElement,
    wordEl: HTMLElement | null,
  ): HTMLSpanElement {
    const doc = this.view.dom.ownerDocument;
    const span = doc.createElement('span');
    span.className = 'fwmd-flex-cell-input';
    span.contentEditable =
      editable && !this.view.dom.classList?.contains('fwmd-block-selected') ? 'true' : 'false';
    span.spellcheck = false;
    span.textContent = value;
    span.setAttribute('data-fwmd-cell', kind);
    span.setAttribute('data-word', String(wordIdx));
    span.setAttribute('data-morph', String(morphIdx));
    span.setAttribute('data-free', String(freeIdx));

    const entry: CellEntry = {
      el: span,
      key: { kind, word: wordIdx, morph: morphIdx, free: freeIdx },
      kind,
      wordIdx,
      morphIdx,
      freeIdx,
      container,
      wordEl,
    };
    this.cells.push(entry);

    span.addEventListener('focus', () => {
      this.dom.classList.add('is-focused');
      this.dom.querySelectorAll('.is-sandbox').forEach((el) => el.classList.remove('is-sandbox'));
      this.dom.querySelectorAll('.is-active').forEach((el) => el.classList.remove('is-active'));
      if (wordEl) wordEl.classList.add('is-sandbox');
      container.classList.add('is-active');
      // Kept when the window gives the focus back.
      if (kind === 'mb' || kind === 'ge' || kind === 'ps') {
        entry.joiner ??= /[-=]$/.exec(span.textContent ?? '')?.[0] ?? '';
        entry.lead ??= /^[-=]/.exec(span.textContent ?? '')?.[0] ?? '';
      }
    });

    span.addEventListener('blur', () => {
      // The window lost the focus, not the cell: the text, the caret and what typing started from all stay.
      if (doc.activeElement === span || this.rendering || this.destroyed) return;
      if (entry.base && (span.textContent ?? '').trim() === '' && this.applyEdit(() => {}, entry.base)) {
        this.setDivided(entry, 0);
      }
      entry.base = undefined;
      entry.joiner = undefined;
      entry.lead = undefined;
      if (this.divided) {
        // Not now: rebuilding the grid here would take away the cell that is getting the focus.
        setTimeout(() => {
          if (this.divided) this.renderBody();
        }, 0);
      }
      // Show what was written: the joined form of what was typed, or the previous value of a cell left blank.
      if (kind !== 'free' && this.model) {
        const word = this.model.words[wordIdx];
        const written =
          kind === 'tx'
            ? word?.tx
            : kind === 'wg'
              ? word?.wg
              : kind === 'wc'
                ? word?.wc
                : kind === 'wt'
                  ? word?.wt
                  : word?.morphs[morphIdx]?.[kind];
        if (span.textContent !== (written ?? '?')) span.textContent = written ?? '?';
      }
      setTimeout(() => {
        const active = doc.activeElement;
        if (!active || !this.dom.contains(active)) {
          this.dom.classList.remove('is-focused');
          this.dom.querySelectorAll('.is-sandbox').forEach((el) => el.classList.remove('is-sandbox'));
          this.dom.querySelectorAll('.is-active').forEach((el) => el.classList.remove('is-active'));
        }
      }, 0);
    });

    span.addEventListener('paste', (e) => {
      e.preventDefault();
      const plain = (e.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, ' ');
      // A pasted mark on the side facing the joiner divides the morpheme.
      this.stepInsideJoiners(entry, !/[-=]\s*$/u.test(plain), !/^\s*[-=]/u.test(plain));
      const sel = doc.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const tn = doc.createTextNode(plain);
        range.insertNode(tn);
        range.setStartAfter(tn);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        span.textContent = (span.textContent ?? '') + plain;
      }
      this.handleCellInput(entry, span.textContent ?? '');
    });

    span.addEventListener('input', () => {
      this.handleCellInput(entry, span.textContent ?? '');
    });

    span.addEventListener('compositionstart', () => this.stepInsideJoiners(entry));

    span.addEventListener('keydown', (e) => {
      const shortcut = e.metaKey || (e.ctrlKey && !e.altKey);
      if (e.key === '-' || e.key === '=') {
        if (!shortcut && entry.joiner !== undefined) {
          const before = (span.textContent ?? '').slice(0, getCaretOffsetIn(span, doc));
          if (before.trim()) entry.joiner = '';
          else entry.lead = '';
        }
      } else if (e.key.length === 1 && e.key !== ' ' && !shortcut) {
        this.stepInsideJoiners(entry);
      }
      // Leaving a divided morpheme builds its columns first, then moves on from the same cell.
      let from = entry;
      if (this.divided && ['Enter', 'Tab', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
        this.renderBody();
        from =
          this.cells.find((c) => c.kind === kind && c.wordIdx === wordIdx && c.morphIdx === morphIdx) ?? entry;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        span.blur();
        this.view.focus();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        this.moveVertical(from, 1);
        return;
      }
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const nextIdx = this.cells.indexOf(from) + (e.shiftKey ? -1 : 1);
        if (nextIdx >= 0 && nextIdx < this.cells.length) {
          e.preventDefault();
          this.focusCell(this.cells[nextIdx]);
        }
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.moveVertical(from, e.key === 'ArrowDown' ? 1 : -1);
      }
    });

    return span;
  }

  /**
   * A cell can start or end with a joiner (`-FV`, `go=`). What a person types outside it, without typing a
   * mark, belongs to the morpheme, so the caret moves inside the joiner, and so does any space typed since.
   */
  private stepInsideJoiners(entry: CellEntry, atStart = true, atEnd = true): void {
    const { el, joiner, lead } = entry;
    const doc = this.view.dom.ownerDocument;
    const text = el.textContent ?? '';
    if (!doc.getSelection()?.isCollapsed) return;
    const caret = getCaretOffsetIn(el, doc);
    const inner = text.trimStart();
    const kept = text.trimEnd();
    if (atEnd && joiner && kept.endsWith(joiner) && caret === text.length) {
      const head = kept.slice(0, -joiner.length) + text.slice(kept.length);
      el.textContent = head + joiner;
      setCaretOffsetIn(el, head.length, doc);
    } else if (atStart && lead && inner.startsWith(lead) && !text.slice(0, caret).trim() && caret <= text.length - inner.length) {
      const spaces = text.slice(0, text.length - inner.length);
      el.textContent = lead + spaces + inner.slice(lead.length);
      setCaretOffsetIn(el, lead.length + spaces.length, doc);
    }
  }

  private handleCellInput(entry: CellEntry, rawValue: string): void {
    const { kind, wordIdx, morphIdx, freeIdx } = entry;
    if (entry.joiner && !rawValue.trimEnd().endsWith(entry.joiner)) entry.joiner = '';
    if (entry.lead && !rawValue.trimStart().startsWith(entry.lead)) entry.lead = '';
    // A blank free translation is kept: it is a line a person may empty.
    if (kind !== 'free') entry.base ??= this.model ?? undefined;
    if (kind !== 'free' && rawValue.trim() === '') {
      // Leaving puts back what the cell held; a morpheme divided on the way here is made whole at once.
      if (this.divided && entry.base && this.applyEdit(() => {}, entry.base)) {
        this.setDivided(entry, 0);
        this.syncReadOnlyRows();
      }
      return;
    }
    if (kind === 'mb') {
      const { base } = entry;
      if (!base) return;
      if (this.applyEdit((model) => splitMorphCell(model, wordIdx, morphIdx, rawValue), base)) {
        this.setDivided(entry, this.model!.words[wordIdx].morphs.length - base.words[wordIdx].morphs.length);
        this.syncReadOnlyRows();
      }
      return;
    }
    const applied = this.applyEdit((model) => {
      if (kind === 'free') {
        const ft = model.freeTiers[freeIdx];
        if (ft) ft.text = glossFreeText(rawValue);
      } else if (kind === 'tx' || kind === 'wg' || kind === 'wc' || kind === 'wt') {
        editWordCell(model, wordIdx, kind, rawValue);
      } else {
        editMorphCell(model, wordIdx, morphIdx, kind, rawValue);
      }
    });
    if (applied) this.syncReadOnlyRows();
  }

  private focusCell(entry: CellEntry | undefined): void {
    if (!entry) return;
    entry.el.focus();
    const doc = this.view.dom.ownerDocument;
    const sel = doc.getSelection();
    if (sel) {
      const range = doc.createRange();
      range.selectNodeContents(entry.el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  private moveVertical(entry: CellEntry, delta: 1 | -1): void {
    const tiers: CellEntry['kind'][] = ['tx'];
    if (this.model?.hasMorphemes) tiers.push('mb', 'ge');
    if (this.model?.hasPs) tiers.push('ps');
    if (this.model?.hasWg) tiers.push('wg');
    if (this.model?.hasWc) tiers.push('wc');
    if (this.model?.hasWt) tiers.push('wt');
    if (this.model && this.model.freeTiers.length > 0) tiers.push('free');

    if (entry.kind === 'free') {
      const nextFree = entry.freeIdx + delta;
      if (nextFree >= 0 && nextFree < (this.model?.freeTiers.length ?? 0)) {
        const target = this.cells.find((c) => c.kind === 'free' && c.freeIdx === nextFree);
        this.focusCell(target);
        return;
      }
      if (delta < 0) {
        const prevKind = tiers[tiers.length - 2];
        const target = [...this.cells].reverse().find((c) => c.kind === prevKind);
        this.focusCell(target);
      }
      return;
    }

    const curTierIdx = tiers.indexOf(entry.kind);
    const nextTierIdx = curTierIdx + delta;
    if (nextTierIdx < 0 || nextTierIdx >= tiers.length) return;
    const nextKind = tiers[nextTierIdx];

    if (nextKind === 'free') {
      this.focusCell(this.cells.find((c) => c.kind === 'free' && c.freeIdx === 0));
      return;
    }
    if (nextKind === 'tx' || nextKind === 'wg' || nextKind === 'wc' || nextKind === 'wt') {
      this.focusCell(this.cells.find((c) => c.kind === nextKind && c.wordIdx === entry.wordIdx));
      return;
    }
    const targetMorph = entry.morphIdx >= 0 ? entry.morphIdx : 0;
    const target = this.cells.find(
      (c) =>
        c.kind === nextKind &&
        c.wordIdx === entry.wordIdx &&
        c.morphIdx === targetMorph,
    );
    this.focusCell(target);
  }

  update(node: PmNode, decorations: readonly Decoration[]): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.decorations = decorations;
    this.updateNumber(decorations);

    const editable = this.isEditable();
    const resolver = getWsResolverFromState(this.view.state);
    const nextRaw = String(node.attrs.raw || '');
    const nextJudgement = getGlossJudgement(node);
    const judgementChanged = nextJudgement !== this.lastJudgement;
    const editableChanged = editable !== this.lastEditable;
    const resolverChanged = resolver !== this.lastResolver;
    this.lastResolver = resolver;

    if (nextRaw !== this.lastCommittedRaw || judgementChanged || editableChanged || resolverChanged) {
      this.lastCommittedRaw = nextRaw;
      if (this.rawBox && !editableChanged && !judgementChanged && nextRaw !== this.rawBox.textarea.value) {
        const reparsed = parseGlossTiers(nextRaw, this.lastResolver.defaults);
        if (!this.rawMode && reparsed.ok) {
          this.renderBody();
        } else {
          this.divided = null;
          this.rawBox.setValue(nextRaw);
          this.syncRawValidity(nextRaw, reparsed);
        }
      } else {
        this.renderBody();
      }
    }
    this.paintMarks();
    return true;
  }

  stopEvent(event: Event): boolean {
    if (
      event.type === 'keydown' &&
      event instanceof KeyboardEvent &&
      (event.ctrlKey || event.metaKey) &&
      (event.key === 'z' || event.key === 'y' || event.key === 'Z')
    ) {
      return false;
    }
    const target = event.target as Node | null;
    if (!target) return false;
    if (target === this.numEl || target === this.dom) return false;
    if (this.judgementEl?.contains(target)) return false;
    return this.bodyEl.contains(target) || target === this.rawToggleBtn;
  }

  ignoreMutation(): boolean {
    return true;
  }

  selectNode(): void {
    this.dom.classList.add('ProseMirror-selectednode');
  }

  deselectNode(): void {
    this.dom.classList.remove('ProseMirror-selectednode');
  }

  destroy(): void {
    this.destroyed = true;
    clearGlossCells(this.dom);
    this.rawBox?.destroy();
    this.rawBox = null;
    this.unsubscribeEditable?.();
    this.unsubscribeEditable = undefined;
  }
}
