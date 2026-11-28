// Fast exact drop-in for makefun-diff 1.0.0 — Phase 2 (exact core).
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
// Phase 2 strategy (approved 2026-11-28):
//  A. Exact Myers core: the full greedy search over an Int32Array V,
//     deletion-wins tie-break, NO diagonal pruning or banding, the
//     same path and backtracking as the reference.
//  B. Zero-copy line indexing: lines are indexed by (start, end)
//     spans into the original text and hashed in place; interning is
//     collision-safe (hash bucket + full span compare). Line strings
//     are materialized only for lines actually emitted in the patch.
//     Custom JSON scanning is deliberately NOT used yet.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

// Index the lines of `text` by spans, interning each distinct line
// (span + newline flag) to a small integer id via `table`
// (Map<hash, entry[]>). Returns span tables and the id array.
function indexLines(text, table, state) {
  const starts = [];
  const ends = [];
  const flags = [];
  const ids = [];
  const len = text.length;
  let pos = 0;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? len : nl;
    const hasNL = nl === -1 ? 0 : 1;
    // FNV-1a over the span's code units, mixed with length + flag.
    let h = 2166136261;
    for (let i = pos; i < end; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= end - pos;
    h = Math.imul(h, 16777619);
    if (hasNL) h ^= 0x9e3779b9;
    const hash = h >>> 0;
    let base = -1;
    const bucket = table.get(hash);
    if (bucket !== undefined) {
      for (let bi = 0; bi < bucket.length; bi++) {
        const e = bucket[bi];
        if (e.hasNL !== hasNL || e.end - e.start !== end - pos) continue;
        const et = e.text;
        let same = true;
        for (let i = 0; i < end - pos; i++) {
          if (et.charCodeAt(e.start + i) !== text.charCodeAt(pos + i)) {
            same = false;
            break;
          }
        }
        if (same) {
          base = e.base;
          break;
        }
      }
    }
    if (base === -1) {
      base = state.nextBase++;
      const entry = { text, start: pos, end, hasNL, base };
      if (bucket !== undefined) bucket.push(entry);
      else table.set(hash, [entry]);
    }
    starts.push(pos);
    ends.push(end);
    flags.push(hasNL);
    ids.push((base << 1) | hasNL);
    pos = nl === -1 ? len : nl + 1;
  }
  return {
    text,
    starts: Int32Array.from(starts),
    ends: Int32Array.from(ends),
    flags: Uint8Array.from(flags),
    ids: Int32Array.from(ids),
  };
}

// Exact greedy Myers on A[a0:a1] vs B[b0:b1] (integer line ids).
// Full diagonal range, deletion wins ties, no pruning. The V segment
// for each d is copied into one growable flat history buffer so the
// backtrack replays exactly the forward choices.
function myersExact(A, a0, a1, B, b0, b1) {
  const N = a1 - a0;
  const M = b1 - b0;
  if (N === 0 && M === 0) return [];
  if (N === 0) return [{ kind: INSERT, count: M }];
  if (M === 0) return [{ kind: DELETE, count: N }];

  const max = N + M;
  const offset = max;
  const V = new Int32Array(2 * max + 1);
  let histBuf = new Int32Array(1 << 20);
  let histLen = 0;
  const histStart = new Int32Array(max + 2);
  let foundD = -1;

  outer: for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (d === 0) {
        x = 0;
      } else {
        const vDel = V[offset + k - 1];
        const vIns = V[offset + k + 1];
        const canDel = k > -d && vDel >= 0 && vDel < N;
        const canIns = k < d && vIns >= 0 && vIns - (k + 1) < M;
        if (!canDel && !canIns) {
          V[offset + k] = -1;
          continue;
        } else if (!canDel) {
          x = vIns;
        } else if (!canIns) {
          x = vDel + 1;
        } else {
          const byDel = vDel + 1;
          x = byDel >= vIns ? byDel : vIns;
        }
      }
      let y = x - k;
      while (x < N && y < M && A[a0 + x] === B[b0 + y]) {
        x++;
        y++;
      }
      V[offset + k] = x;
      if (x >= N && y >= M) {
        foundD = d;
        break;
      }
    }
    // Record this d's V segment [-d, d] into the flat history.
    const segLen = 2 * d + 1;
    if (histLen + segLen > histBuf.length) {
      let cap = histBuf.length * 2;
      while (cap < histLen + segLen) cap *= 2;
      const grown = new Int32Array(cap);
      grown.set(histBuf.subarray(0, histLen));
      histBuf = grown;
    }
    histStart[d] = histLen;
    histBuf.set(V.subarray(offset - d, offset + d + 1), histLen);
    histLen += segLen;
    if (foundD === d) break outer;
  }

  // Backtrack from (N, M) through the recorded history.
  let x = N;
  let y = M;
  const runsRev = [];
  const pushRev = (kind, count) => {
    if (!count) return;
    const last = runsRev[runsRev.length - 1];
    if (last && last.kind === kind) last.count += count;
    else runsRev.push({ kind, count });
  };
  for (let d = foundD; d > 0; d--) {
    const k = x - y;
    const base = histStart[d - 1];
    const vDel = histBuf[base + k - 1 + (d - 1)];
    const vIns = histBuf[base + k + 1 + (d - 1)];
    const canDel = k > -d && vDel >= 0 && vDel < N;
    const canIns = k < d && vIns >= 0 && vIns - (k + 1) < M;
    let isDel;
    if (!canDel) isDel = false;
    else if (!canIns) isDel = true;
    else isDel = vDel + 1 >= vIns;
    const prevK = isDel ? k - 1 : k + 1;
    const prevX = histBuf[base + prevK + (d - 1)];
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
  return runs;
}

function patchFromRuns(aIdx, bIdx, runs) {
  const n = aIdx.ids.length;
  const m = bIdx.ids.length;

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
  const emitA = (idx, op) => {
    out.push(op, aIdx.text.slice(aIdx.starts[idx], aIdx.ends[idx]), '\n');
    if (!aIdx.flags[idx]) out.push('%\n');
  };
  const emitB = (idx, op) => {
    out.push(op, bIdx.text.slice(bIdx.starts[idx], bIdx.ends[idx]), '\n');
    if (!bIdx.flags[idx]) out.push('%\n');
  };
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
      for (; at < c.o; at++) emitA(at, '=');
      for (let i = 0; i < c.dels; i++) emitA(c.o + i, '-');
      for (let i = 0; i < c.ins; i++) emitB(c.p + i, '+');
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) emitA(at, '=');
  }
  return out.join('');
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const table = new Map();
  const state = { nextBase: 0 };
  const aIdx = indexLines(input.old, table, state);
  const bIdx = indexLines(input.new, table, state);
  const A = aIdx.ids;
  const B = bIdx.ids;
  const n = A.length;
  const m = B.length;

  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of myersExact(A, prefix, n - suffix, B, prefix, m - suffix)) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && last.kind === r.kind) last.count += r.count;
    else merged.push({ kind: r.kind, count: r.count });
  }
  return patchFromRuns(aIdx, bIdx, merged);
}
