import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { diff3Merge, diffLines, parseConflicts, type MergeSegment } from '../src/git/diff3';
import { loadMergeSegments } from '../src/git/conflicts';

const lines = (text: string) => text.split('\n');

/** Every conflict resolved by taking all of ours, then all of theirs. */
function takeBoth(segments: MergeSegment[]): string {
  return segments.flatMap(segment => segment.kind === 'common' ? segment.lines : [...segment.ours, ...segment.theirs]).join('\n');
}

/** Applies a diff to `a` and checks that it reproduces `b`. */
function applyDiff(a: string[], b: string[]): string[] {
  const out: string[] = [];
  let ai = 0;
  for (const hunk of diffLines(a, b)!) {
    out.push(...a.slice(ai, hunk.aStart), ...b.slice(hunk.bStart, hunk.bStart + hunk.bLength));
    ai = hunk.aStart + hunk.aLength;
  }
  return [...out, ...a.slice(ai)];
}

const BASE_END = `<?php
class A {
    function one() {
        return 1;
    }
}
`;
const OURS_END = `<?php
class A {
    function one() {
        return 1;
    }

    function two() {
        return 2;
    }
}
`;
const THEIRS_END = `<?php
class A {
    function one() {
        return 1;
    }

    function three() {
        return 3;
    }
}
`;

describe('diffLines', () => {
  it('reproduces the target for assorted inputs', () => {
    const cases: [string, string][] = [
      ['', ''],
      ['a', ''],
      ['', 'a'],
      ['a\nb\nc', 'a\nc'],
      ['a\nb\nc', 'x\ny'],
      ['a\nb\nc\nd\ne', 'b\nc\nx\ne\nf'],
      [BASE_END, OURS_END],
      [OURS_END, THEIRS_END],
    ];
    for (const [a, b] of cases) expect(applyDiff(lines(a), lines(b))).toEqual(lines(b));
  });

  it('places an inserted block after the closing line it shares with the preceding block', () => {
    const hunks = diffLines(lines(BASE_END), lines(OURS_END))!;
    expect(hunks).toHaveLength(1);
    const inserted = lines(OURS_END).slice(hunks[0].bStart, hunks[0].bStart + hunks[0].bLength);
    expect(inserted).toEqual(['', '    function two() {', '        return 2;', '    }']);
  });

  it('returns null past the edit limit', () => {
    const a = Array.from({ length: 50 }, (_v, i) => `a${i}`);
    const b = Array.from({ length: 50 }, (_v, i) => `b${i}`);
    expect(diffLines(a, b, 10)).toBeNull();
  });
});

describe('diff3Merge', () => {
  it('keeps closing braces inside each side of a conflict', () => {
    const segments = diff3Merge(lines(OURS_END), lines(BASE_END), lines(THEIRS_END))!;
    expect(segments.filter(segment => segment.kind === 'conflict')).toHaveLength(1);
    expect(takeBoth(segments)).toBe(`<?php
class A {
    function one() {
        return 1;
    }

    function two() {
        return 2;
    }

    function three() {
        return 3;
    }
}
`);
  });

  it('keeps whole functions when both sides insert between existing functions', () => {
    const base = `class A {
    function one() {
        return 1;
    }

    function four() {
        return 4;
    }
}`;
    const ours = base.replace('    function four', '    function two() {\n        return 2;\n    }\n\n    function four');
    const theirs = base.replace('    function four', '    function three() {\n        if (true) {\n            return 3;\n        }\n    }\n\n    function four');
    const merged = takeBoth(diff3Merge(lines(ours), lines(base), lines(theirs))!);
    expect(merged).toBe(`class A {
    function one() {
        return 1;
    }

    function two() {
        return 2;
    }

    function three() {
        if (true) {
            return 3;
        }
    }

    function four() {
        return 4;
    }
}`);
  });

  it('takes one-sided and identical changes without a conflict', () => {
    const base = 'a\nb\nc\nd\ne\nf\ng';
    const ours = 'a\nB\nc\nd\ne\nf\nG';
    const theirs = 'a\nb\nc\nD\ne\nf\nG';
    expect(diff3Merge(lines(ours), lines(base), lines(theirs))).toEqual([{ kind: 'common', lines: ['a', 'B', 'c', 'D', 'e', 'f', 'G'] }]);
  });

  it('reports overlapping different changes with the base lines', () => {
    const segments = diff3Merge(lines('a\nX\nc'), lines('a\nb\nc'), lines('a\nY\nc'));
    expect(segments).toEqual([
      { kind: 'common', lines: ['a'] },
      { kind: 'conflict', ours: ['X'], base: ['b'], theirs: ['Y'] },
      { kind: 'common', lines: ['c'] },
    ]);
  });

  it('treats an empty base as both sides adding the whole file', () => {
    expect(diff3Merge(lines('x'), [], lines('y'))).toEqual([{ kind: 'conflict', ours: ['x'], base: [], theirs: ['y'] }]);
  });
});

describe('parseConflicts', () => {
  it('splits merge and diff3 style markers', () => {
    const text = 'a\n<<<<<<< HEAD\nx\n||||||| base\nb\n=======\ny\n>>>>>>> other\nc';
    expect(parseConflicts(text)).toEqual([
      { kind: 'common', lines: ['a'] },
      { kind: 'conflict', ours: ['x'], base: ['b'], theirs: ['y'] },
      { kind: 'common', lines: ['c'] },
    ]);
  });
});

describe('loadMergeSegments', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args], { cwd: dir, stdio: 'pipe' }).toString();
  const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mygit-diff3-'));
    git('init', '-q', '-b', 'main');
    write('a.php', BASE_END);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'other');
    write('a.php', THEIRS_END);
    write('added.txt', 'theirs\n');
    git('add', '.');
    git('commit', '-q', '-m', 'theirs');
    git('checkout', '-q', 'main');
    write('a.php', OURS_END);
    write('added.txt', 'ours\n');
    git('add', '.');
    git('commit', '-q', '-m', 'ours');
    try {
      git('merge', '-q', 'other');
    } catch {
      // conflicts expected
    }
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('builds conflicts from the index versions, not the markers in the working tree', async () => {
    const segments = await loadMergeSegments(dir, 'a.php');
    expect(takeBoth(segments)).toContain('        return 2;\n    }\n\n    function three() {');
  });

  it('falls back to the working-tree markers when the base version is missing', async () => {
    const segments = await loadMergeSegments(dir, 'added.txt');
    expect(segments).toContainEqual({ kind: 'conflict', ours: ['ours'], base: null, theirs: ['theirs'] });
  });
});

describe('invariants on random input', () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const randomLines = () => Array.from({ length: Math.floor(random() * 12) }, () => ['a', 'b', 'c', '}', ''][Math.floor(random() * 5)]);
  const merged = (segments: MergeSegment[] | null, side: 'ours' | 'theirs') =>
    segments!.flatMap(segment => segment.kind === 'common' ? segment.lines : segment[side]);

  it('diffs reproduce the target and one-sided merges take the changed side', () => {
    for (let run = 0; run < 2000; run += 1) {
      const base = randomLines();
      const ours = randomLines();
      const theirs = randomLines();
      expect(applyDiff(base, ours)).toEqual(ours);
      expect(merged(diff3Merge(ours, base, base), 'ours')).toEqual(ours);
      expect(merged(diff3Merge(base, base, theirs), 'theirs')).toEqual(theirs);
      expect(merged(diff3Merge(ours, base, ours), 'theirs')).toEqual(ours);
    }
  });
});
