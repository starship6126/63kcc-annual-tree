import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventView } from '../lib/types';
import { fetchPublicTree, isCurrentPublicRead, POLL_INTERVALS, PUBLIC_TREE_HOLD_MS, publicPollAllowed, publicTreeUpdate } from '../components/public-tree-client';

const view = (patch: Partial<EventView> = {}): EventView => ({ writingOpen: true, readingOpen: false, inboxCount: 7, passwordSetupRequired: true, phase: 'writing', opensAt: '', closesAt: '', revealedAt: null, expiresAt: null, stats: { letters: 1, participants: 2, eligible: 1 }, ornaments: [{ id: 'old', ornament: 'bauble', nickname: '겨울별', slot: 0 }], me: { id: 'member', realName: '김회원', nickname: '겨울별', attendsParty: false }, isAdmin: true, draw: null, ...patch });
afterEach(() => vi.unstubAllGlobals());
describe('public CDN projection cannot change personal authority', () => {
  it('merges public ornaments/counts without logging out or clearing inbox/setup/admin', () => {
    const current = view(), incoming = view({ me: null, isAdmin: false, inboxCount: 0, passwordSetupRequired: false, ornaments: [], stats: { letters: 0, participants: 8, eligible: 3 } });
    const result = publicTreeUpdate(current, incoming, 10_000, 0);
    expect(result.kind).toBe('merge'); if (result.kind !== 'merge') return;
    expect(result.view).toMatchObject({ me: current.me, isAdmin: true, inboxCount: 7, passwordSetupRequired: true, ornaments: [], stats: incoming.stats });
  });
  it('also preserves a logged-out identity against a stale personalized-shaped response', () => {
    const result = publicTreeUpdate(view({ me: null, isAdmin: false, inboxCount: 0, passwordSetupRequired: false }), view(), 1, 0);
    expect(result.kind === 'merge' && result.view.me).toBeNull();
  });
  it('ignores public data until identity has loaded and after confirmed expiration', () => {
    expect(publicTreeUpdate(null, view(), 1, 0).kind).toBe('ignore');
    expect(publicTreeUpdate(view({ phase: 'expired', me: null }), view(), 1, 0).kind).toBe('ignore');
  });
  it('protects a just-confirmed local mutation for the full CDN lifetime', () => {
    expect(publicTreeUpdate(view(), view({ ornaments: [] }), PUBLIC_TREE_HOLD_MS - 1, PUBLIC_TREE_HOLD_MS).kind).toBe('ignore');
    expect(publicTreeUpdate(view(), view({ ornaments: [] }), PUBLIC_TREE_HOLD_MS, PUBLIC_TREE_HOLD_MS).kind).toBe('merge');
  });
  it('does not start a cached read inside the hold that could arrive after the hold ends', () => {
    const holdUntil = 10_000;
    expect(publicPollAllowed(9_000, holdUntil)).toBe(false);
    expect(publicPollAllowed(holdUntil, holdUntil)).toBe(true);
    expect(publicPollAllowed(11_000, holdUntil)).toBe(true);
  });
  it('keeps public requests blocked past the hold while a personalized request is still pending', () => {
    expect(publicPollAllowed(60_000, 10_000, 2)).toBe(false);
    expect(publicPollAllowed(60_000, 10_000, 1)).toBe(false);
    expect(publicPollAllowed(60_000, 10_000, 0)).toBe(true);
  });
  it('rejects a lower state revision even after the CDN hold has elapsed', () => {
    expect(publicTreeUpdate(view({ revision: 8 }), view({ revision: 7, ornaments: [], readingOpen: true }), 60_000, 10_000).kind).toBe('ignore');
    expect(publicTreeUpdate(view({ revision: 8 }), view({ revision: 8 }), 60_000, 10_000).kind).toBe('merge');
    expect(publicTreeUpdate(view({ revision: 8 }), view({ revision: 9 }), 60_000, 10_000).kind).toBe('merge');
    expect(publicTreeUpdate(view({ revision: 8 }), view(), 60_000, 10_000).kind).toBe('ignore');
    expect(publicTreeUpdate(view(), view(), 60_000, 10_000).kind).toBe('merge');
  });
  it.each([{ readingOpen: true }, { phase: 'expired' as const }, { expiresAt: '2026-12-20T00:00:00Z' }])('requires a fresh private event read before sensitive change %j', patch => {
    expect(publicTreeUpdate(view(), view(patch), 100, 0).kind).toBe('confirm');
  });
  it('does not regress a saved completed race from cached running or missing draws', () => {
    const completed = { entrants: [], winners: [], drawnAt: 'saved', status: 'complete' as const };
    for (const draw of [null, { ...completed, status: 'running' as const }]) {
      const result = publicTreeUpdate(view({ draw: completed }), view({ draw }), 100, 0);
      expect(result.kind === 'merge' && result.view.draw).toEqual(completed);
    }
  });
  it('confirms a different round against the uncached event, ignoring older revisions', () => {
    const prior = { entrants: [], winners: [], drawnAt: 'first', status: 'complete' as const };
    const next = { ...prior, drawnAt: 'second', status: 'running' as const };
    expect(publicTreeUpdate(view({ draw: prior, revision: 2 }), view({ draw: next, revision: 3 }), 100, 0).kind).toBe('confirm');
    expect(publicTreeUpdate(view({ draw: next, revision: 3 }), view({ draw: prior, revision: 2 }), 100, 0).kind).toBe('ignore');
  });
  it('accepts a new public draw without inventing a winner or identity', () => {
    const draw = { entrants: [], winners: [], drawnAt: 'new', status: 'running' as const };
    const result = publicTreeUpdate(view(), view({ draw }), 100, 0);
    expect(result.kind === 'merge' && result.view.draw).toEqual(draw);
  });
  it('rejects old-session, pre-authority and overtaken responses', () => {
    const started = { generation: 1, authority: 2, sequence: 3 };
    expect(isCurrentPublicRead(started, { generation: 2, authority: 2, applied: 0 })).toBe(false);
    expect(isCurrentPublicRead(started, { generation: 1, authority: 3, applied: 0 })).toBe(false);
    expect(isCurrentPublicRead(started, { generation: 1, authority: 2, applied: 4 })).toBe(false);
    expect(isCurrentPublicRead(started, { generation: 1, authority: 2, applied: 3 })).toBe(true);
  });
  it('requests the public endpoint without cookies or request cache-bypass headers', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => view({ me: null }) }); vi.stubGlobal('fetch', fetch);
    await fetchPublicTree(); expect(fetch).toHaveBeenCalledWith('/api/tree', { credentials: 'omit' });
  });
  it('keeps worst automatic 50-person inbox/private 3.5h reads below 8,000 with one shared cache region', () => {
    const duration = 3.5 * 60 * 60 * 1000, calls = (period: number) => 1 + Math.floor(duration / period);
    const total = 50 * (calls(POLL_INTERVALS.personal) + calls(POLL_INTERVALS.letters)) + calls(POLL_INTERVALS.stageTree) + calls(POLL_INTERVALS.personal) + calls(POLL_INTERVALS.stageLetters) + 2 * calls(POLL_INTERVALS.admin);
    expect(total).toBe(7457); expect(total).toBeLessThan(8000);
    // Include every phone's public requests even if all CDN lookups miss.
    expect(total + 50 * calls(POLL_INTERVALS.publicTree)).toBe(18007);
  });
});
