import type { TestDriveStep } from '../webview-protocol.js';

const WAIT_MS = 5_000;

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
  } else if ('sourceButton' in step) {
    root.querySelector<HTMLElement>('.fwmd-tb-source')!.click();
  } else if ('contextMenuOn' in step) {
    // The caret is left where it is: a synthetic event does not move it, so only the editor's handler can.
    const node = textNodeWith(root, step.contextMenuOn);
    const at = node.nodeValue!.indexOf(step.contextMenuOn) + step.contextMenuOn.length;
    const range = doc.createRange();
    range.setStart(node, at);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    const target = node.parentElement!;
    target.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left,
        clientY: rect.top + rect.height / 2,
      }),
    );
  } else {
    root
      .querySelector('.ProseMirror')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true, cancelable: true }));
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const item = [...doc.querySelectorAll<HTMLElement>('.fwmd-quickfix-item')].find(
        // A closed popover keeps its old items, hidden.
        (el) => el.textContent === step.quickFix && !el.closest('[hidden]'),
      );
      if (item) {
        item.click();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`No quick fix "${step.quickFix}"`);
  }
}
