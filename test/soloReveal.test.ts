import { describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../src/webview/components/ContextMenu';
import { logRevealRow, type Ctx } from '../src/webview/lib/ui';
import type { ClientState } from '../src/panel/messages';
import { refTips, setSolo, visibilityItems } from '../src/webview/lib/actions';

const sha = (c: string) => c.repeat(40);

function state(solo: string[] = []): ClientState {
  return {
    branches: {
      local: [{ name: 'main', sha: sha('a') }, { name: 'feature', sha: sha('b') }],
      remote: [{ remoteName: 'origin', branches: [{ name: 'main', sha: sha('c') }, { name: 'dev', sha: sha('d') }] }],
    },
    tags: [{ name: 'v1', sha: sha('e'), annotated: false }],
    repoPrefs: { hidden: [], solo, pinned: [] },
  } as unknown as ClientState;
}

function ctx(solo: string[] = []) {
  const dispatch = vi.fn();
  const revealOnNextLog = vi.fn();
  const value: Ctx = { state: state(solo), dispatch, ui: { revealOnNextLog } as unknown as Ctx['ui'] };
  return { ctx: value, dispatch, revealOnNextLog };
}

const select = (items: MenuItem[], label: string) => {
  const entry = items.find(candidate => candidate.kind === 'item' && candidate.label === label);
  if (!entry || entry.kind !== 'item') throw new Error(`no ${label}`);
  entry.onSelect();
};

describe('refTips', () => {
  it('resolves branch, remote branch, whole remote, tag and stash ids to their commits', () => {
    expect(refTips(state(), ['refs/heads/feature'])).toEqual([sha('b')]);
    expect(refTips(state(), ['refs/remotes/origin/dev'])).toEqual([sha('d')]);
    expect(refTips(state(), ['remote:origin'])).toEqual([sha('c'), sha('d')]);
    expect(refTips(state(), ['refs/tags/v1', `stash:${sha('f')}`])).toEqual([sha('e'), sha('f')]);
  });
});

describe('solo scrolls to the soloed tip', () => {
  it('Solo asks the graph to reveal the branch tip once the soloed log arrives', () => {
    const { ctx: c, dispatch, revealOnNextLog } = ctx();
    select(visibilityItems(c, ['refs/heads/feature']), 'Solo');
    expect(revealOnNextLog).toHaveBeenCalledWith([sha('b')]);
    expect(dispatch).toHaveBeenCalledWith({ type: 'refs:solo', payload: { ids: ['refs/heads/feature'], solo: true } });
  });

  it('Unsolo leaves the scroll position alone', () => {
    const { ctx: c, dispatch, revealOnNextLog } = ctx(['refs/heads/feature']);
    select(visibilityItems(c, ['refs/heads/feature']), 'Unsolo');
    expect(revealOnNextLog).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: 'refs:solo', payload: { ids: ['refs/heads/feature'], solo: false } });
  });

  it('setSolo reveals before the request is sent', () => {
    const { ctx: c, dispatch, revealOnNextLog } = ctx();
    setSolo(c, ['refs/tags/v1'], true);
    expect(revealOnNextLog.mock.invocationCallOrder[0]).toBeLessThan(dispatch.mock.invocationCallOrder[0]);
  });
});

describe('logRevealRow', () => {
  const stale = [{ sha: sha('a') }, { sha: sha('b') }] as unknown as ClientState['commitLog'];
  const soloed = [{ sha: sha('b') }, { sha: sha('x') }] as unknown as ClientState['commitLog'];
  const index = (log: ClientState['commitLog'], offset = 0) => new Map(log.map((commit, row) => [commit.sha, row + offset]));

  it('waits while the graph still shows the log from before the solo', () => {
    expect(logRevealRow({ shas: [sha('b')], staleLog: stale }, stale, index(stale))).toBe('wait');
  });

  it('returns the topmost row of the tips in the new log', () => {
    expect(logRevealRow({ shas: [sha('x'), sha('b')], staleLog: stale }, soloed, index(soloed, 1))).toBe(1);
  });

  it('returns null when no tip is in the new log', () => {
    expect(logRevealRow({ shas: [sha('z')], staleLog: stale }, soloed, index(soloed))).toBeNull();
  });
});
