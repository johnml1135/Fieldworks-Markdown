// A change the webview made on a text the host has replaced since must reach neither the file nor the other side (#244).
import assert from 'node:assert/strict';
import test from 'node:test';
import { twoSides } from './_two-sides.mjs';

const T = '---\nfwmd: 1\n---\n\nAlpha one.\n\nBravo two.\n';
const insertBefore = (t) => t.replace('Alpha one.', 'Outside. Alpha one.');
const agree = (s, text) => {
  assert.equal(s.doc.text, text, 'the file');
  assert.equal(s.editor.getText(), text, 'the editor');
};

test('an outside edit survives two keystrokes that were on their way', () =>
  twoSides(T, async (s) => {
    s.type('X', 'two');
    s.type('Y', 'twoX');
    await s.outside(insertBefore);
    await s.drain();
    agree(s, insertBefore(T));
  }));

test('a keystroke that crosses an insert before it puts no text in the wrong place', () =>
  twoSides(T, async (s) => {
    s.type(' TYPED', 'two');
    await s.outside(insertBefore);
    await s.drain();
    agree(s, insertBefore(T));
  }));

test('a keystroke that crosses a text sent after a refused edit, with nothing else thrown away', () =>
  twoSides(T, async (s) => {
    s.type('x', 'two');
    await s.host();
    await s.timers();
    assert.equal(s.applies.length, 1);
    s.type('', 'two', 1); // deleted again while VS Code is still busy
    await s.host(s.toHost.length);
    await s.settleApply({ refuse: true });
    assert.ok(s.toWeb.some((m) => m.type === 'setText'));
    s.type('y', 'two'); // before that text has arrived
    await s.drain();
    agree(s, T);
  }));

test('an outside edit while an edit is being applied survives keystrokes sent before and after it', () =>
  twoSides(T, async (s) => {
    s.type('X', 'two');
    await s.host();
    await s.timers();
    assert.equal(s.applies.length, 1);
    s.type('Y', 'twoX');
    await s.outside(insertBefore);
    s.type('Z', 'twoXY');
    await s.host(s.toHost.length);
    await s.drain();
    agree(s, insertBefore(T));
  }));

test('a remount with a keystroke on its way keeps the keystroke', () => {
  const fenced = `${T}\n\`\`\`mermaid\ngraph\n\`\`\`\n`;
  return twoSides(fenced, async (s) => {
    s.type('X', 'two');
    s.changeLanguages();
    await s.web(s.toWeb.length);
    s.type('Y', 'twoX');
    await s.drain();
    agree(s, fenced.replace('two', 'twoXY'));
  });
});

test('a keystroke from before the webview was sent the file again is dropped', () =>
  twoSides(T, async (s) => {
    s.panel.send({ type: 'ready' });
    s.type('X', 'two');
    await s.drain();
    agree(s, T);
    s.type('Y', 'two');
    await s.drain();
    agree(s, T.replace('two', 'twoY'));
  }));

test('a save reply made on a replaced text is not written over the outside edit', () =>
  twoSides(T, async (s) => {
    s.type('X', 'two');
    await s.host();
    await s.timers();
    await s.outside(insertBefore);
    const saved = s.save();
    await s.web(); // the request for the text, before the new text has been sent
    await s.settleApply();
    await s.drain();
    await saved;
    agree(s, insertBefore(T));
  }));

test('a caret measured on a replaced text is not published, and the next one is', () =>
  twoSides(T, async (s) => {
    s.type('X', 'two');
    await s.timers(); // the caret report, after the keystroke
    assert.equal(s.toHost.at(-1).type, 'viewState');
    await s.outside(insertBefore);
    s.carets.length = 0;
    await s.host(s.toHost.length);
    assert.deepEqual(s.carets, [], 'its offsets were measured on the old text');
    await s.drain();
    assert.ok(s.carets.length > 0);
  }));

test('after a dropped keystroke, findings and caret reports still follow', () =>
  twoSides(T, async (s) => {
    s.type('X', 'two');
    s.type('Y', 'twoX');
    await s.outside(insertBefore);
    let webviewVersion;
    let findingsVersion;
    const note = () => {
      for (const m of s.toHost) if (m.version !== undefined) webviewVersion = m.version;
      for (const m of s.toWeb) if (m.type === 'setDiagnostics') findingsVersion = m.version;
    };
    for (let i = 0; i < 20; i++) {
      note();
      await s.web();
      note();
      await s.host();
    }
    await s.drain();
    assert.equal(findingsVersion, webviewVersion, 'the findings are for the text the webview has');
    s.carets.length = 0;
    s.type('Z', 'two');
    await s.drain();
    agree(s, insertBefore(T).replace('two', 'twoZ'));
    assert.ok(s.carets.length > 0, 'the caret after typing is published');
  }));

test('a quick fix whose edit was dropped does not run its command', () =>
  twoSides(T, async (s) => {
    const ran = [];
    s.fake.commands.set('learn', () => ran.push('learn'));
    s.fake.commands.set('vscode.executeCodeActionProvider', (uri) => {
      const edit = new s.fake.vscode.WorkspaceEdit();
      edit.replace(uri, new s.fake.vscode.Range(s.doc.positionAt(T.indexOf('two')), s.doc.positionAt(T.indexOf('two') + 3)), '2');
      return [{ title: 'Use a digit', edit, command: { command: 'learn' } }];
    });
    s.toHost.push({ type: 'codeActionsRequest', id: 99, menu: 1, from: T.indexOf('two'), to: T.indexOf('two') });
    await s.drain();
    // VS Code refuses an edit, so the file's text is sent again, with the document unchanged.
    s.type('x', 'one');
    await s.host(s.toHost.length);
    await s.timers();
    await s.settleApply({ refuse: true });
    // Before that text arrives the writer picks the fix: the webview changes its text, then asks for the rest.
    s.type('2', 'Bravo ', 3);
    s.toHost.push({ type: 'runCodeAction', id: s.actionId() });
    await s.drain();
    agree(s, T);
    assert.deepEqual(ran, []);
    assert.equal(s.fake.log.warnings.length, 1, 'the writer is told');
  }));

test('a remount while a keystroke waits to be applied does not stop caret reports', () => {
  const fenced = `${T}\n\`\`\`mermaid\ngraph\n\`\`\`\n`;
  return twoSides(fenced, async (s) => {
    s.type('X', 'two');
    s.type('Y', 'twoX');
    await s.host(s.toHost.length);
    s.changeLanguages();
    await s.drain();
    s.carets.length = 0;
    s.type('Z', 'Bravo');
    await s.drain();
    assert.ok(s.carets.length > 0);
    agree(s, fenced.replace('two', 'twoXY').replace('Bravo', 'BravoZ'));
  });
});

test('an open fix menu closes when an outside edit only moves the text', () =>
  twoSides(T, async (s) => {
    const range = () => {
      const at = s.doc.text.indexOf('two');
      return new s.fake.vscode.Range(s.doc.positionAt(at), s.doc.positionAt(at + 3));
    };
    s.fake.vscode.languages.getDiagnostics = () => [{ range: range(), message: 'bad', severity: 0, source: 'x' }];
    s.fake.commands.set('vscode.executeCodeActionProvider', (uri) => {
      const edit = new s.fake.vscode.WorkspaceEdit();
      edit.replace(uri, range(), '2');
      return [{ title: 'Use a digit', edit }];
    });
    s.panel.send({ type: 'ready' });
    await s.drain();
    const at = T.indexOf('two') + 1;
    s.editor.revealRange(at, at);
    const key = { key: '.', code: 'Period', ctrlKey: true, bubbles: true, cancelable: true };
    document.querySelector('.fwmd-pm').dispatchEvent(new window.KeyboardEvent('keydown', key));
    await s.drain();
    const item = () => [...document.querySelectorAll('.fwmd-quickfix-item')].find((el) => !el.closest('[hidden]'));
    assert.ok(item(), 'the menu is open');
    // One more blank line: the editor shows the same document, and every later offset has moved.
    const spaced = T.replace('Alpha one.\n\n', 'Alpha one.\n\n\n');
    await s.outside(() => spaced);
    await s.drain();
    item()?.click();
    await s.drain();
    agree(s, spaced);
  }));
