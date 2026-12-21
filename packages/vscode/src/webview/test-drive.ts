import type { TestDriveStep } from '../webview-protocol.js';

function textNodeWith(root: Element, needle: string): Text {
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue?.includes(needle)) return node as Text;
  }
  throw new Error(`No text "${needle}"`);
}

function placeCaretAfter(root: Element, needle: string): Element {
  const node = textNodeWith(root, needle);
  const parent = node.parentElement!;
  (parent.closest('[contenteditable="true"]') as HTMLElement | null)?.focus();
  const at = node.nodeValue!.indexOf(needle) + needle.length;
  root.ownerDocument.getSelection()?.setBaseAndExtent(node, at, node, at);
  return parent;
}

/** Performs one gesture the way a user would, for the smoke test. */
export async function testDrive(root: Element, step: TestDriveStep): Promise<void> {
  const doc = root.ownerDocument;
  if ('caretAfter' in step) {
    placeCaretAfter(root, step.caretAfter);
  } else if ('type' in step) {
    doc.execCommand('insertText', false, step.type);
  }
}
