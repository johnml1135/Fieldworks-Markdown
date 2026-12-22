// Records, while markdown-it parses inline content, where in that content each text character came from.
// Nothing is matched up afterwards. It depends on markdown-it internals (StateInline, the delimiter rules and
// fragments_join), so test/runs.test.js checks positions against the source over generated documents.
import type MarkdownIt from 'markdown-it';
type Token = MarkdownIt.Token;

export interface Tracked extends Token {
  at?: number; // the parser position when the token was pushed
  // Triples (contentStart, contentLength, textLength) covering the text the inline rules produced, in order.
  // contentStart is -1 when the position is not known.
  seg?: number[];
  cut?: number; // characters markdown-it-attrs removed from the front of the content
  lost?: boolean; // content was changed in a way that cannot be followed
}

interface State extends MarkdownIt.StateInline {
  held: string;
  segs?: number[];
  step: number; // where the rule now running started
}

function append(segs: number[], start: number, length: number): void {
  const n = segs.length;
  // Only literal stretches merge: content length equals text length.
  if (n && start >= 0 && segs[n - 3] >= 0 && segs[n - 2] === segs[n - 1] && segs[n - 3] + segs[n - 2] === start) {
    segs[n - 2] += length;
    segs[n - 1] += length;
  } else segs.push(start, length, length);
}

function truncate(segs: number[], count: number): void {
  while (count > 0 && segs.length) {
    const n = segs.length;
    if (segs[n - 1] <= count) {
      count -= segs[n - 1];
      segs.length = n - 3;
    } else {
      segs[n - 1] -= count;
      segs[n - 2] -= count;
      count = 0;
    }
  }
}

// Gives every text and break token its segments, before the delimiter rules empty or retype any of them.
function place(state: MarkdownIt.StateInline): void {
  let at = -1;
  let used = 0;
  for (const t of state.tokens as Tracked[]) {
    if (t.seg || t.at === undefined) continue;
    if (t.type === 'text_special') {
      t.seg = [t.at, t.markup.length, t.content.length];
    } else if (t.type === 'text') {
      // a delimiter run pushes several tokens from one position
      if (t.at !== at) { at = t.at; used = 0; }
      t.seg = [t.at + used, t.content.length, t.content.length];
      used += t.content.length;
    } else if (t.type === 'softbreak' || t.type === 'hardbreak') {
      t.seg = [state.src.charCodeAt(t.at) === 0x0a ? t.at : t.at + 1, 1, 1]; // `\` before the newline
    }
  }
}

// fragments_join adds each text token's content to the next one; do the same to the segments first.
function join(state: MarkdownIt.StateInline): void {
  const tokens = state.tokens as Tracked[];
  // the delimiter rules leave the unused marker of a pair as an empty text token
  for (const t of tokens) if (t.type === 'text' && !t.content) t.seg = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i].type !== 'text' || tokens[i + 1].type !== 'text') continue;
    const into = tokens[i].seg || [];
    for (const v of tokens[i + 1].seg || []) into.push(v);
    tokens[i + 1].seg = into;
  }
}

/** Makes `md`'s inline parser record positions on its tokens. Use it on a parser of its own. */
export function trackPositions(md: MarkdownIt): void {
  const Base = md.inline.State as unknown as new (...args: unknown[]) => State;
  class PositionState extends Base {
    push(type: string, tag: string, nesting: MarkdownIt.Token.Nesting): Token {
      const t = super.push(type, tag, nesting) as Tracked;
      t.at = this.pos;
      return t;
    }
    pushPending(): Token {
      const segs = this.segs;
      this.segs = [];
      const t = super.pushPending() as Tracked;
      t.seg = segs;
      return t;
    }
  }
  Object.defineProperty(PositionState.prototype, 'pending', {
    get(this: State) { return this.held; },
    set(this: State, value: string) {
      const before = this.held === undefined ? 0 : this.held.length;
      this.held = value;
      const segs = this.segs || (this.segs = []);
      const added = value.length - before; // only lengths: comparing the strings here would be quadratic
      if (added > 0) {
        const s = this.step;
        append(segs, this.pos === s || this.pos === s + added ? s : -1, added);
      } else if (added < 0) truncate(segs, -added);
    },
  });
  md.inline.State = PositionState as unknown as typeof md.inline.State;
  md.inline.ruler.before('text', 'runs_step', (state, silent) => {
    if (!silent) (state as State).step = state.pos;
    return false;
  });
  md.inline.ruler2.before('balance_pairs', 'runs_place', (state) => { place(state); return false; });
  md.inline.ruler2.before('fragments_join', 'runs_join', (state) => { join(state); return false; });
}

/**
 * markdown-it-attrs cuts `{...}` blocks off text tokens after the inline parse; this follows each cut.
 * Call it on the children of an inline token once they are parsed.
 */
export function followCuts(children: Tracked[]): void {
  for (let i = 0; i < children.length; i++) {
    const t = children[i];
    if (t.type !== 'text' && t.type !== 'text_special') continue;
    let total = 0;
    for (let k = 2; t.seg && k < t.seg.length; k += 3) total += t.seg[k];
    if (total !== t.content.length) t.lost = true; // segments that do not add up are not to be trusted
    if (t.type !== 'text' || !t.content.includes('{')) continue;
    const prev = children[i - 1];
    const afterElement = !!prev && (prev.nesting === -1 || prev.type === 'image' || prev.type === 'code_inline');
    let content = t.content;
    Object.defineProperty(t, 'content', {
      enumerable: true,
      get: () => content,
      set: (value: string) => {
        const gone = content.length - value.length;
        if (gone > 0) {
          const block = content.indexOf('}') + 1;
          // An element's attributes are cut from the front, a block's from the end.
          const front = afterElement && content[0] === '{' && value === content.slice(block);
          if (front || (!content.startsWith(value) && content.endsWith(value))) t.cut = (t.cut || 0) + gone;
          else if (!content.startsWith(value)) t.lost = true;
        }
        content = value;
      },
    });
  }
}
