// Just enough of the VS Code API to run the live editor's host side under `node --test`.

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
  isEqual(o) {
    return this.line === o.line && this.character === o.character;
  }
}

class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
  isEqual(o) {
    return this.start.isEqual(o.start) && this.end.isEqual(o.end);
  }
}

class Selection extends Range {
  constructor(anchor, active) {
    super(anchor, active);
    this.anchor = anchor;
    this.active = active;
  }
  isEqual(o) {
    return this.anchor.isEqual(o.anchor) && this.active.isEqual(o.active);
  }
}

class EventEmitter {
  #listeners = new Set();
  event = (listener) => {
    this.#listeners.add(listener);
    return { dispose: () => this.#listeners.delete(listener) };
  };
  fire(value) {
    for (const l of [...this.#listeners]) l(value);
  }
  dispose() {
    this.#listeners.clear();
  }
}

class Uri {
  constructor(path) {
    this.path = this.fsPath = path;
    this.scheme = 'file';
  }
  toString() {
    return `file://${this.path}`;
  }
  static file(path) {
    return new Uri(path);
  }
  static joinPath(base, ...parts) {
    return new Uri([base.path, ...parts].join('/'));
  }
}

class WorkspaceEdit {
  #edits = [];
  replace(uri, range, newText) {
    this.#edits.push({ uri, range, newText });
  }
  set(uri, edits) {
    if (!edits) this.#edits = this.#edits.filter((e) => e.uri.toString() !== uri.toString());
    else for (const e of edits) this.replace(uri, e.range, e.newText);
  }
  get(uri) {
    return this.#edits.filter((e) => e.uri.toString() === uri.toString());
  }
  get size() {
    return new Set(this.#edits.map((e) => e.uri.toString())).size;
  }
  all() {
    return this.#edits;
  }
}

export class Document {
  version = 1;
  constructor(uri, text, changed) {
    this.uri = uri;
    this.text = text;
    this.changed = changed;
  }
  getText() {
    return this.text;
  }
  positionAt(offset) {
    const before = this.text.slice(0, Math.max(0, Math.min(offset, this.text.length))).split('\n');
    return new Position(before.length - 1, before.at(-1).length);
  }
  offsetAt(position) {
    const lines = this.text.split('\n');
    const head = lines.slice(0, position.line).reduce((n, l) => n + l.length + 1, 0);
    return Math.min(this.text.length, head + position.character);
  }
  validateRange(range) {
    return new Range(this.positionAt(this.offsetAt(range.start)), this.positionAt(this.offsetAt(range.end)));
  }
  /** `edits` are offset replacements against the current text, like one WorkspaceEdit. */
  edit(edits) {
    const contentChanges = [...edits]
      .sort((a, b) => b.from - a.from)
      .map((e) => ({ rangeOffset: e.from, rangeLength: e.to - e.from, text: e.insert }));
    for (const c of contentChanges) {
      this.text = this.text.slice(0, c.rangeOffset) + c.text + this.text.slice(c.rangeOffset + c.rangeLength);
    }
    this.version++;
    this.changed.fire({ document: this, contentChanges });
  }
}

export function fakeVscode() {
  const changed = new EventEmitter();
  const documents = new Map();
  const log = { errors: [], commands: [], applied: [], contentChanges: [] };
  const commands = new Map();
  changed.event((e) => log.contentChanges.push(e.contentChanges));

  const vscode = {
    Position,
    Range,
    Selection,
    EventEmitter,
    Uri,
    WorkspaceEdit,
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    version: '1.120.0',
    TabInputCustom: class {},
    TabInputText: class {},
    languages: { getDiagnostics: () => [], onDidChangeDiagnostics: () => ({ dispose() {} }) },
    window: {
      visibleTextEditors: [],
      onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
      tabGroups: { all: [], activeTabGroup: {} },
      showErrorMessage: (m) => log.errors.push(m),
    },
    workspace: {
      fs: { isWritableFileSystem: () => true },
      workspaceFolders: [],
      onDidChangeTextDocument: changed.event,
      onWillSaveTextDocument: () => ({ dispose() {} }),
      async applyEdit(edit) {
        await Promise.resolve();
        const byDoc = new Map();
        for (const e of edit.all()) {
          const doc = documents.get(e.uri.toString());
          const list = byDoc.get(doc) ?? [];
          list.push({ from: doc.offsetAt(e.range.start), to: doc.offsetAt(e.range.end), insert: e.newText });
          byDoc.set(doc, list);
        }
        for (const [doc, edits] of byDoc) {
          log.applied.push({ path: doc.uri.path, edits });
          doc.edit(edits);
        }
        return true;
      },
    },
    commands: {
      async executeCommand(id, ...args) {
        log.commands.push(id);
        return commands.get(id)?.(...args);
      },
    },
  };

  const open = (path, text) => {
    const doc = new Document(Uri.file(path), text, changed);
    documents.set(doc.uri.toString(), doc);
    return doc;
  };

  const panel = ({ active = true, visible = true, column = 1 } = {}) => {
    const message = new EventEmitter();
    const viewState = new EventEmitter();
    const disposed = new EventEmitter();
    const p = {
      active,
      visible,
      viewColumn: column,
      posted: [],
      reveals: [],
      webview: {
        cspSource: 'x',
        asWebviewUri: (u) => u,
        onDidReceiveMessage: message.event,
        postMessage: (m) => p.posted.push(m),
      },
      onDidChangeViewState: viewState.event,
      onDidDispose: disposed.event,
      reveal(c, preserveFocus) {
        p.reveals.push(preserveFocus);
      },
      send: (m) => message.fire(m),
      setState(next) {
        Object.assign(p, next);
        viewState.fire({ webviewPanel: p });
      },
      close: () => disposed.fire(),
    };
    return p;
  };

  return { vscode, log, commands, open, panel };
}
