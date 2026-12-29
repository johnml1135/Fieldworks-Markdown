import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { parseGlossTiers } from '../gloss-model.js';

export interface ExampleNumbersState {
  numbers: Map<number, string>;
  groupNumbers: Map<number, string>;
  decorations: DecorationSet;
}

export const exampleNumbersPluginKey = new PluginKey<ExampleNumbersState>('fwmd-example-numbers');

function letter(i: number): string {
  let s = '';
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(97 + r) + s;
    i = (i - r - 1) / 26;
  }
  return s;
}

export function isExampleDiv(node: PmNode): boolean {
  if (node.type.name !== 'fenced_div') return false;
  const classes = node.attrs.classes as readonly string[] | undefined;
  return Array.isArray(classes) && classes.includes('example');
}

function computeExampleNumbers(doc: PmNode): ExampleNumbersState {
  const numbers = new Map<number, string>();
  const groupNumbers = new Map<number, string>();
  const handledGlossPos = new Set<number>();
  const decos: Decoration[] = [];
  let n = 0;

  const walkChildren = (container: PmNode, contentStart: number) => {
    let pos = contentStart;
    for (let i = 0; i < container.childCount; i++) {
      const child = container.child(i);
      visit(child, pos);
      pos += child.nodeSize;
    }
  };

  const visit = (node: PmNode, pos: number) => {
    if (isExampleDiv(node)) {
      const directGlosses: { pos: number; node: PmNode; valid: boolean }[] = [];
      let gPos = pos + 1;
      for (let j = 0; j < node.childCount; j++) {
        const gc = node.child(j);
        if (gc.type.name === 'gloss_block') {
          const valid = parseGlossTiers(String(gc.attrs.raw || '')).ok;
          directGlosses.push({ pos: gPos, node: gc, valid });
          handledGlossPos.add(gPos);
        }
        gPos += gc.nodeSize;
      }

      if (directGlosses.some((g) => g.valid)) {
        const groupNum = String(++n);
        const groupLabel = `(${groupNum})`;
        groupNumbers.set(pos, groupLabel);
        decos.push(
          Decoration.node(pos, pos + node.nodeSize, {
            'data-example-group-number': groupLabel,
          }),
        );
        let k = 0;
        for (const g of directGlosses) {
          if (g.valid) {
            const label = `(${groupNum}${letter(++k)})`;
            numbers.set(g.pos, label);
            decos.push(
              Decoration.node(g.pos, g.pos + g.node.nodeSize, {
                'data-example-number': label,
              }),
            );
          }
        }
      }

      // Recurse into non-gloss children (including nested .example divs) in document order
      let subPos = pos + 1;
      for (let j = 0; j < node.childCount; j++) {
        const gc = node.child(j);
        if (gc.type.name !== 'gloss_block' && !gc.isLeaf) {
          visit(gc, subPos);
        }
        subPos += gc.nodeSize;
      }
      return;
    }

    if (node.type.name === 'gloss_block') {
      if (!handledGlossPos.has(pos) && parseGlossTiers(String(node.attrs.raw || '')).ok) {
        const label = `(${++n})`;
        numbers.set(pos, label);
        decos.push(
          Decoration.node(pos, pos + node.nodeSize, {
            'data-example-number': label,
          }),
        );
      }
      return;
    }

    if (!node.isLeaf) {
      walkChildren(node, pos + 1);
    }
  };

  walkChildren(doc, 0);
  return {
    numbers,
    groupNumbers,
    decorations: DecorationSet.create(doc, decos),
  };
}

export function getExampleNumber(state: EditorState, pos: number): string | null {
  return exampleNumbersPluginKey.getState(state)?.numbers.get(pos) ?? null;
}

export function getExampleGroupNumber(state: EditorState, pos: number): string | null {
  return exampleNumbersPluginKey.getState(state)?.groupNumbers.get(pos) ?? null;
}

export function exampleNumbersPlugin(): Plugin<ExampleNumbersState> {
  return new Plugin<ExampleNumbersState>({
    key: exampleNumbersPluginKey,
    state: {
      init(_config, instance) {
        return computeExampleNumbers(instance.doc);
      },
      apply(tr, prev) {
        if (!tr.docChanged) return prev;
        return computeExampleNumbers(tr.doc);
      },
    },
    props: {
      decorations(state) {
        return exampleNumbersPluginKey.getState(state)?.decorations ?? null;
      },
    },
  });
}
