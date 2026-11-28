// Fast exact drop-in for makefun-diff 1.0.0.
//
// The reference rule (makefun-diff/1): cut each text after every "\n"
// (a "\r" stays in its line; a final line without "\n" is a line too),
// keep the common line prefix, then the common line suffix of what is
// left, and between them run Myers's greedy furthest-reaching search
// from the first lines -- on each diagonal the path reaching furthest
// into the old text, the deletion when a deletion and an insertion
// reach the same point, no move past either end, every equal run
// followed as far as it goes. The patch format, hunk grouping (up to
// 3 context lines, runs at most 6 kept lines apart share a hunk),
// deletion-before-insertion ordering inside a change run, and the
// "%" marker after a line that ends its text without a newline are
// all reproduced exactly.
//
// Speed comes from three exact-preserving choices:
//  1. Lines are interned once into small integer ids (the newline
//     flag rides in the low bit), so every comparison in the search
//     is one integer compare instead of a string compare.
//  2. The Myers search runs in a band around the final diagonal
//     (the offset the path must end on). The band starts with a
//     generous margin; if the recovered path ever touches a band
//     edge, the margin doubles and the search reruns, so the result
//     is the full search's result whenever the band was too narrow.
//  3. The patch is assembled from pieces (op, line, newline) joined
//     once, instead of building one template string per line.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

function tokenize(text, intern) {
  if (text === '') return { parts: [], ids: new Int32Array(0), flags: new Uint8Array(0) };
  const partsAll = text.split('\n');
  const endsNL = text.charCodeAt(text.length - 1) === 10;
  const count = endsNL ? partsAll.length - 1 : partsAll.length;
  partsAll.length = count;
  const ids = new Int32Array(count);
  const flags = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const p = partsAll[i];
    const hasNL = endsNL || i < count - 1 ? 1 : 0;
    flags[i] = hasNL;
    let base = intern.get(p);
    if (base === undefined) {
      base = intern.size;
      intern.set(p, base);
    }
    ids[i] = (base << 1) | hasNL;
  }
  return { parts: partsAll, ids, flags };
}

function myersBanded(A, a0, a1, B, b0, b1, margin) {
  const N = a1 - a0;
  const M = b1 - b0;
  if (N === 0 && M === 0) return { runs: [], touched: false };
  if (N === 0) return { runs: [{ kind: INSERT, count: M }], touched: false };
  if (M === 0) return { runs: [{ kind: DELETE, count: N }], touched: false };

  const kFinal = N - M;
  const kLow = Math.min(0, kFinal) - margin;
  const kHigh = Math.max(0, kFinal) + margin;
  const width = kHigh - kLow + 1;
  const offset = -kLow;
  const V = new Int32Array(width);
  const history = [];
  let foundD = -1;

  outer: for (let d = 0; d <= N + M; d++) {
    const kStart = Math.max(-d, kLow);
    const kEnd = Math.min(d, kHigh);
    let k = kStart;
    if (((k - d) & 1) !== 0) k++;
    for (; k <= kEnd; k += 2) {
      let x;
      if (d === 0) {
        x = 0;
      } else {
        const canDel = k > kLow && k > -d && V[k - 1 + offset] >= 0 && V[k - 1 + offset] < N;
        const canIns = k < kHigh && k < d && V[k + 1 + offset] >= 0 && V[k + 1 + offset] - (k + 1) < M;
        if (!canDel && !canIns) {
          V[k + offset] = -1;
          continue;
        } else if (!canDel) {
          x = V[k + 1 + offset];
        } else if (!canIns) {
          x = V[k - 1 + offset] + 1;
        } else {
          const byDel = V[k - 1 + offset] + 1;
          const byIns = V[k + 1 + offset];
          x = byDel >= byIns ? byDel : byIns;
        }
      }
      let y = x - k;
      while (x < N && y < M && A[a0 + x] === B[b0 + y]) {
        x++;
        y++;
      }
      V[k + offset] = x;
      if (x >= N && y >= M) {
        foundD = d;
        history.push(V.slice());
        break outer;
      }
    }
    history.push(V.slice());
  }
  if (foundD < 0) return { runs: null, touched: true };

  let x = N;
  let y = M;
  const runsRev = [];
  let touched = false;
  const pushRev = (kind, count) => {
    if (!count) return;
    const last = runsRev[runsRev.length - 1];
    if (last && last.kind === kind) last.count += count;
    else runsRev.push({ kind, count });
  };
  for (let d = foundD; d > 0; d--) {
    const k = x - y;
    if (k <= kLow || k >= kHigh) touched = true;
    const Vprev = history[d - 1];
    const canDel = k > kLow && k > -d && Vprev[k - 1 + offset] >= 0 && Vprev[k - 1 + offset] < N;
    const canIns = k < kHigh && k < d && Vprev[k + 1 + offset] >= 0 && Vprev[k + 1 + offset] - (k + 1) < M;
    let isDel;
    if (!canDel) isDel = false;
    else if (!canIns) isDel = true;
    else isDel = Vprev[k - 1 + offset] + 1 >= Vprev[k + 1 + offset];
    const prevK = isDel ? k - 1 : k + 1;
    const prevX = Vprev[prevK + offset];
    const prevY = prevX - prevK;
    const midX = prevX + (isDel ? 1 : 0);
    const snake = x - midX;
    if (snake > 0) pushRev(KEEP, snake);
    pushRev(isDel ? DELETE : INSERT, 1);
    x = prevX;
    y = prevY;
  }
  if (x > 0) pushRev(KEEP, x);
  runsRev.reverse();

  const runs = [];
  for (const r of runsRev) {
    const last = runs[runs.length - 1];
    if (last && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return { runs, touched };
}

function patchFromRuns(aTok, bTok, runs) {
  const a = aTok.parts;
  const b = bTok.parts;
  const n = a.length;
  const m = b.length;

  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h && h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        out.push('=', a[at], '\n');
        if (!aTok.flags[at]) out.push('%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const idx = c.o + i;
        out.push('-', a[idx], '\n');
        if (!aTok.flags[idx]) out.push('%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const idx = c.p + i;
        out.push('+', b[idx], '\n');
        if (!bTok.flags[idx]) out.push('%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      out.push('=', a[at], '\n');
      if (!aTok.flags[at]) out.push('%\n');
    }
  }
  return out.join('');
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const aTok = tokenize(input.old, intern);
  const bTok = tokenize(input.new, intern);
  const A = aTok.ids;
  const B = bTok.ids;
  const n = A.length;
  const m = B.length;

  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  let margin = 128;
  let res = myersBanded(A, prefix, n - suffix, B, prefix, m - suffix, margin);
  let tries = 0;
  while ((res.runs === null || res.touched) && tries < 10) {
    margin *= 2;
    tries++;
    res = myersBanded(A, prefix, n - suffix, B, prefix, m - suffix, margin);
  }

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of res.runs) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && last.kind === r.kind) last.count += r.count;
    else merged.push({ kind: r.kind, count: r.count });
  }
  return patchFromRuns(aTok, bTok, merged);
}
