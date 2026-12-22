import * as vscode from 'vscode';

/**
 * VS Code turns `[label](url)` in a notification into a link, and a `command:` link runs a command.
 * A message can quote a file or another extension, so a word joiner, which shows as nothing, goes
 * between every `]` and `(`: the text reads as it was written and none of it is a link.
 */
const plain = (message: string): string => message.replace(/\](?=\()/g, ']\u2060');

/** Shows a notification that may hold text we did not write. */
export function notify(kind: 'error' | 'warning', message: string): void {
  const text = plain(message);
  if (kind === 'error') void vscode.window.showErrorMessage(text);
  else void vscode.window.showWarningMessage(text);
}
