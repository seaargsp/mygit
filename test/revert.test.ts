import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { cherryPick, revertCommit } from '../src/git/history';

/** main: c0 - c1 - M (merge of feature: c0 - f1, which adds f.txt). */
function makeRepo(): { dir: string; git: (...args: string[]) => string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mygit-revert-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', ...args], { cwd: dir, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'c0');
  git('checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'f\n');
  git('add', 'f.txt');
  git('commit', '-q', '-m', 'f1');
  git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\nb\n');
  git('commit', '-q', '-am', 'c1');
  git('merge', '-q', '--no-ff', '--no-edit', 'feature');
  return { dir, git };
}

describe('revertCommit', () => {
  it('reverts a merge commit against its first parent without asking', async () => {
    const { dir, git } = makeRepo();
    const merge = git('rev-parse', 'HEAD');
    const before = git('rev-parse', 'HEAD^1^{tree}');

    await revertCommit(dir, merge);

    expect(git('rev-parse', 'HEAD^')).toBe(merge);
    expect(git('rev-parse', 'HEAD^{tree}')).toBe(before);
    expect(fs.existsSync(path.join(dir, 'f.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('a\nb\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reverts a non-merge commit', async () => {
    const { dir, git } = makeRepo();
    const c1 = git('rev-parse', 'HEAD^1');

    await revertCommit(dir, c1);

    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('a\n');
    expect(fs.existsSync(path.join(dir, 'f.txt'))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('cherryPick', () => {
  it('applies a merge commit against its first parent without asking', async () => {
    const { dir, git } = makeRepo();
    const merge = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'other', 'HEAD^1^');

    await cherryPick(dir, merge);

    expect(git('rev-list', '--count', '--parents', 'HEAD^..HEAD')).toBe('1');
    expect(git('rev-parse', 'HEAD^')).toBe(git('rev-parse', 'main^1^'));
    expect(fs.readFileSync(path.join(dir, 'f.txt'), 'utf8')).toBe('f\n');
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('a\n');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
