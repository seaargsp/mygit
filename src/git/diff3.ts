/**
 * Line-based three-way merge. Conflicts come from two diffs anchored on the base version
 * (base → ours, base → theirs). Lines both sides share at the edges of a conflict stay inside
 * each side, so taking both sides keeps every block it touches whole (a function together with
 * its closing brace).
 */

export type MergeSegment =
  | { kind: 'common'; lines: string[] }
  | { kind: 'conflict'; ours: string[]; theirs: string[]; base: string[] | null };

/** `a.slice(aStart, aStart + aLength)` is replaced by `b.slice(bStart, bStart + bLength)`. */
export type LineHunk = { aStart: number; aLength: number; bStart: number; bLength: number };

/** Edit-distance limit for one diff; past it `diffLines` returns null. Bounds time and memory at O(limit²). */
export const MAX_EDITS = 4000;

/**
 * Myers diff of two line arrays, in order. Pure insertions and deletions are shifted down as far as
 * the content allows, so an inserted block that repeats its neighbour's last line (`}`) ends with it.
 */
export function diffLines(a: string[], b: string[], maxEdits = MAX_EDITS): LineHunk[] | null {
  const changedA = new Uint8Array(a.length);
  const changedB = new Uint8Array(b.length);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  if (!markChanges(a, b, start, aEnd, start, bEnd, changedA, changedB, maxEdits)) return null;
  return slideDown(a, b, hunksOf(changedA, changedB));
}

/** Marks the lines outside a shortest edit script of `a[aStart, aEnd)` and `b[bStart, bEnd)`. */
function markChanges(
  a: string[], b: string[], aStart: number, aEnd: number, bStart: number, bEnd: number,
  changedA: Uint8Array, changedB: Uint8Array, maxEdits: number,
): boolean {
  const n = aEnd - aStart;
  const m = bEnd - bStart;
  if (n === 0 || m === 0) {
    changedA.fill(1, aStart, aEnd);
    changedB.fill(1, bStart, bEnd);
    return n + m <= maxEdits;
  }
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  /** `trace[d]` holds the furthest x per diagonal k in [-d, d] before step d, at index k + d. */
  const trace: Int32Array[] = [];
  for (let d = 0; d <= Math.min(max, maxEdits); d += 1) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        backtrack(trace, d, n, m, aStart, bStart, changedA, changedB);
        return true;
      }
    }
  }
  return false;
}

function backtrack(
  trace: Int32Array[], edits: number, n: number, m: number, aStart: number, bStart: number,
  changedA: Uint8Array, changedB: Uint8Array,
): void {
  let x = n;
  let y = m;
  for (let d = edits; d > 0; d -= 1) {
    const prev = trace[d];
    const at = (k: number) => prev[k + d];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    if (prevK === k + 1) changedB[bStart + prevY] = 1;
    else changedA[aStart + prevX] = 1;
    x = prevX;
    y = prevY;
  }
}

/** Unchanged lines pair up in order; each run of changes between two pairs is one hunk. */
function hunksOf(changedA: Uint8Array, changedB: Uint8Array): LineHunk[] {
  const hunks: LineHunk[] = [];
  let i = 0;
  let j = 0;
  while (i < changedA.length || j < changedB.length) {
    if (i < changedA.length && j < changedB.length && !changedA[i] && !changedB[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const aStart = i;
    const bStart = j;
    while (i < changedA.length && changedA[i]) i += 1;
    while (j < changedB.length && changedB[j]) j += 1;
    hunks.push({ aStart, aLength: i - aStart, bStart, bLength: j - bStart });
  }
  return hunks;
}

/** Shifts each pure insertion or deletion down while its first line equals the line after it. */
function slideDown(a: string[], b: string[], hunks: LineHunk[]): LineHunk[] {
  hunks.forEach((hunk, index) => {
    const next = hunks[index + 1];
    const limit = next ? next.aStart : a.length;
    if (hunk.aLength === 0) {
      while (hunk.aStart < limit && b[hunk.bStart] === b[hunk.bStart + hunk.bLength]) {
        hunk.aStart += 1;
        hunk.bStart += 1;
      }
    } else if (hunk.bLength === 0) {
      while (hunk.aStart + hunk.aLength < limit && a[hunk.aStart] === a[hunk.aStart + hunk.aLength]) {
        hunk.aStart += 1;
        hunk.bStart += 1;
      }
    }
  });
  return hunks;
}

type SideHunk = { side: 'ours' | 'theirs'; baseStart: number; baseEnd: number; start: number; end: number };

/**
 * Merges `ours` and `theirs` against `base`. Changes made by one side, or identically by both,
 * merge into common text; overlapping or touching changes that differ become conflicts.
 * Returns null when either diff exceeds `maxEdits`.
 */
export function diff3Merge(ours: string[], base: string[], theirs: string[], maxEdits = MAX_EDITS): MergeSegment[] | null {
  const oursHunks = diffLines(base, ours, maxEdits);
  const theirsHunks = diffLines(base, theirs, maxEdits);
  if (!oursHunks || !theirsHunks) return null;
  const toSide = (side: SideHunk['side']) => (hunk: LineHunk): SideHunk => ({
    side, baseStart: hunk.aStart, baseEnd: hunk.aStart + hunk.aLength, start: hunk.bStart, end: hunk.bStart + hunk.bLength,
  });
  const hunks = [...oursHunks.map(toSide('ours')), ...theirsHunks.map(toSide('theirs'))].sort((x, y) => x.baseStart - y.baseStart);

  const segments: MergeSegment[] = [];
  let common: string[] = [];
  const flush = () => {
    if (common.length > 0) segments.push({ kind: 'common', lines: common });
    common = [];
  };
  let position = 0;
  let i = 0;
  while (i < hunks.length) {
    const low = hunks[i].baseStart;
    let high = hunks[i].baseEnd;
    let j = i + 1;
    while (j < hunks.length && hunks[j].baseStart <= high) {
      high = Math.max(high, hunks[j].baseEnd);
      j += 1;
    }
    common.push(...base.slice(position, low));
    const group = hunks.slice(i, j);
    /** The side's lines for base[low, high): its hunks there, plus the unchanged base lines around them. */
    const region = (side: SideHunk['side'], lines: string[]): string[] | null => {
      const own = group.filter(hunk => hunk.side === side);
      if (own.length === 0) return null;
      const first = own[0];
      const last = own[own.length - 1];
      return lines.slice(first.start - (first.baseStart - low), last.end + (high - last.baseEnd));
    };
    const oursRegion = region('ours', ours);
    const theirsRegion = region('theirs', theirs);
    if (!theirsRegion) common.push(...oursRegion!);
    else if (!oursRegion) common.push(...theirsRegion);
    else if (oursRegion.length === theirsRegion.length && oursRegion.every((line, index) => line === theirsRegion[index])) common.push(...oursRegion);
    else {
      flush();
      segments.push({ kind: 'conflict', ours: oursRegion, base: base.slice(low, high), theirs: theirsRegion });
    }
    position = high;
    i = j;
  }
  common.push(...base.slice(position));
  flush();
  return segments;
}

/** Splits a file with conflict markers (merge or diff3 style) into common and conflicting segments. */
export function parseConflicts(content: string): MergeSegment[] {
  const lines = content.split('\n');
  const segments: MergeSegment[] = [];
  let common: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith('<<<<<<<')) {
      common.push(lines[i]);
      i += 1;
      continue;
    }
    if (common.length > 0) segments.push({ kind: 'common', lines: common });
    common = [];
    const ours: string[] = [];
    const theirs: string[] = [];
    let base: string[] | null = null;
    let side: 'ours' | 'base' | 'theirs' = 'ours';
    i += 1;
    while (i < lines.length && !lines[i].startsWith('>>>>>>>')) {
      const line = lines[i];
      if (side === 'ours' && line.startsWith('|||||||')) {
        side = 'base';
        base = [];
      } else if (line.startsWith('=======') && side !== 'theirs') {
        side = 'theirs';
      } else if (side === 'ours') ours.push(line);
      else if (side === 'base') base!.push(line);
      else theirs.push(line);
      i += 1;
    }
    i += 1;
    segments.push({ kind: 'conflict', ours, theirs, base });
  }
  if (common.length > 0) segments.push({ kind: 'common', lines: common });
  return segments;
}
