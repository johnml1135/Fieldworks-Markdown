/**
 * A three-way text merge: applies the change from `base` to `theirs` onto `ours`. An edited block is
 * written by applying what the edit changed in our canonical Markdown onto the author's own text, so
 * that everything the edit did not touch stays as the author wrote it.
 */

/** `a[from, to)` becomes `insert`. */
interface Hunk {
  from: number;
  to: number;
  insert: string;
}

/** Beyond this many differing tokens the texts are too far apart to merge. */
const MAX_DISTANCE = 1500;

function tokens(text: string): string[] {
  return text.match(/[\p{L}\p{M}\p{N}]+|[^]/gu) ?? [];
}

/** Myers' shortest edit script, as the token ranges of `a` that are replaced by ranges of `b`. */
function tokenDiff(a: readonly string[], b: readonly string[]): [number, number, number, number][] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [[start, endA, start, endB]];

  const max = Math.min(n + m, MAX_DISTANCE);
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  const mid = max + 1;
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      v[mid + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    trace.push(v.slice(mid - d, mid + d + 1));
  }
  if (found < 0) return null;

  const out: [number, number, number, number][] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const before = trace[d - 1];
    const at = (k: number) => before[k + d - 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    const fromX = down ? prevX : prevX + 1;
    const fromY = fromX - k;
    const last = out[out.length - 1];
    // Edits with no common token between them are one replacement.
    if (last && last[0] === start + fromX && last[2] === start + fromY) {
      last[0] = start + prevX;
      last[2] = start + prevY;
    } else {
      out.push([start + prevX, start + fromX, start + prevY, start + fromY]);
    }
    x = prevX;
    y = prevY;
  }
  return out.reverse();
}

function diff(a: string, b: string): Hunk[] | null {
  const ta = tokens(a);
  const tb = tokens(b);
  const ops = tokenDiff(ta, tb);
  if (!ops) return null;
  const offsets = (list: readonly string[]): number[] => {
    const out = [0];
    for (const t of list) out.push(out[out.length - 1] + t.length);
    return out;
  };
  const oa = offsets(ta);
  const ob = offsets(tb);
  return ops.map(([a0, a1, b0, b1]) => {
    let from = oa[a0];
    let to = oa[a1];
    let insert = b.slice(ob[b0], ob[b1]);
    let head = 0;
    while (from + head < to && head < insert.length && a[from + head] === insert[head]) head++;
    from += head;
    insert = insert.slice(head);
    let tail = 0;
    while (to - tail > from && tail < insert.length && a[to - tail - 1] === insert[insert.length - tail - 1]) tail++;
    return { from, to: to - tail, insert: insert.slice(0, insert.length - tail) };
  });
}

/**
 * `ours` with the change from `base` to `theirs`, or null when the texts are too far apart. Where an
 * edit falls on text that `ours` writes differently from `base`, the edit's version wins. An edit at
 * the edge of such a difference goes before or after it according to `side`.
 */
export function mergeEdit(base: string, ours: string, theirs: string, side: 'before' | 'after'): string | null {
  if (base === ours) return theirs;
  const style = diff(base, ours);
  const edit = diff(base, theirs);
  if (!style || !edit) return null;

  // Where a position of `base` is in `ours`, for a position outside every difference in style.
  const shift = (pos: number): number => {
    let delta = 0;
    for (const s of style) {
      const insertion = s.from === s.to;
      const passed = insertion ? s.from < pos || (s.from === pos && side === 'after') : s.to <= pos;
      if (!passed) break;
      delta += s.insert.length - (s.to - s.from);
    }
    return pos + delta;
  };

  let out = '';
  let done = 0;
  for (let i = 0; i < edit.length; i++) {
    let { from, to, insert } = edit[i];
    // Grow the edit over every difference in style it overlaps.
    for (let grown = true; grown; ) {
      grown = false;
      for (const s of style) {
        const overlaps = s.from < to && from < s.to && s.from !== s.to;
        const inside = from === to && s.from < from && from < s.to;
        const contains = s.from === s.to && from < s.from && s.from < to;
        if ((overlaps || inside || contains) && (s.from < from || s.to > to)) {
          const start = Math.min(from, s.from);
          const end = Math.max(to, s.to);
          insert = base.slice(start, from) + insert + base.slice(to, end);
          from = start;
          to = end;
          grown = true;
        }
      }
      while (i + 1 < edit.length && edit[i + 1].from < to) {
        const next = edit[++i];
        insert = insert.slice(0, insert.length - (to - next.from)) + next.insert;
        to = Math.max(to, next.to);
        grown = true;
      }
    }
    const a = Math.max(done, shift(from));
    const b = from === to ? a : Math.max(a, shift(to));
    out += ours.slice(done, a) + insert;
    done = b;
  }
  return out + ours.slice(done);
}
