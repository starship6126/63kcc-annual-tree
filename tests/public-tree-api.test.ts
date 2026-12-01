import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWinners, eraseEvent, eventView, reveal, type State } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null }));
vi.mock('../lib/store', () => ({
  readState: vi.fn(async () => structuredClone(memory.state!)),
  transact: vi.fn(async (fn: (state: State) => unknown) => fn(memory.state!)),
}));
import { GET } from '../app/api/[...path]/route';
import { readState } from '../lib/store';

async function get(path = 'tree', cookie?: string, forbidCookies = false) {
  const req = new NextRequest(`https://kcc.example/api/${path}`, { headers: cookie ? { cookie } : {} });
  if (forbidCookies) Object.defineProperty(req, 'cookies', { get() { throw new Error('Public tree must not read cookies'); } });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('/') }) });
  return { response, data: await response.json() };
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'public-cache-test-secret-with-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(4);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('shared public tree cache boundary', () => {
  it('returns the same anonymous projection for all callers without consulting cookies', async () => {
    const state = memory.state!;
    state.revision = 42;
    const visible = write(state, 0, null, 'PUBLIC-BODY-NOT-IN-CACHE');
    const secret = write(state, 1, 0, 'PRIVATE-BODY-NOT-IN-CACHE');
    const hidden = write(state, 2, null, 'HIDDEN-BODY-NOT-IN-CACHE'); hidden.hidden = true;
    state.participants[0].passwordHash = 'PRIVATE-HASH'; state.participants[0].sessionToken = 'PRIVATE-SESSION';
    const memberCookie = `kcc_member=${signSession(state.participants[0].id, 'member')}`;
    const adminCookie = `kcc_admin=${signSession('operator', 'admin')}`;
    for (const cookie of [undefined, memberCookie, adminCookie, `${memberCookie}; ${adminCookie}`]) {
      const { response, data } = await get('tree', cookie, true);
      expect(response.status).toBe(200);
      expect(data).toEqual(eventView(state, null, false));
      expect(data.revision).toBe(42);
      expect(data).toMatchObject({ me: null, isAdmin: false, inboxCount: 0, passwordSetupRequired: false });
      expect(data.ornaments).toEqual([{ id: visible.id, ornament: 'star', nickname: '별명0', slot: 0 }]);
      const serialized = JSON.stringify(data);
      for (const value of [secret.id, hidden.id, 'PUBLIC-BODY-NOT-IN-CACHE', 'PRIVATE-BODY-NOT-IN-CACHE', 'HIDDEN-BODY-NOT-IN-CACHE', 'PRIVATE-HASH', 'PRIVATE-SESSION', 'realName', 'authorId', 'recipientId', ...state.participants.map(p => p.id)]) expect(serialized).not.toContain(value);
      expect(response.headers.get('vercel-cdn-cache-control')).toBe('public, s-maxage=10');
      expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
      expect(response.headers.get('vary')).toBeNull();
      expect(response.headers.get('set-cookie')).toBeNull();
    }
  });

  it('keeps account and inbox metadata private and uncached', async () => {
    const state = memory.state!; write(state, 1, 0, 'PRIVATE');
    const { response, data } = await get('event', `kcc_member=${signSession(state.participants[0].id, 'member')}`);
    expect(response.status).toBe(200); expect(data.me?.nickname).toBe('별명0'); expect(data.inboxCount).toBe(1);
    expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(response.headers.get('vercel-cdn-cache-control')).toBeNull();
  });

  it('does not let a previously open public snapshot authorize reading after the operator closes reading', async () => {
    const state = memory.state!; const secret = write(state, 0, 1, 'PRIVATE'); reveal(state, OPEN);
    expect((await get()).data.readingOpen).toBe(true);
    state.readingOpen = false;
    const { response, data } = await get(`letters/${secret.id}`, `kcc_member=${signSession(state.participants[1].id, 'member')}`);
    expect(response.status).toBe(403); expect(data).not.toHaveProperty('letter');
    expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect((await get()).data.readingOpen).toBe(false);
  });

  it('still completes an official race when public tree polling is the active reader', async () => {
    const state = memory.state!; for (let i = 0; i < 3; i++) write(state, i);
    drawWinners(state, OPEN); const entrants = structuredClone(state.draw!.entrants);
    expect((await get()).data.draw.status).toBe('running');
    vi.setSystemTime(OPEN + 30_000);
    const { response, data } = await get();
    expect(response.status).toBe(200); expect(data.draw.status).toBe('complete');
    expect(data.draw.winners).toHaveLength(3); expect(data.draw.entrants).toEqual(entrants);
    expect(state.draw!.status).toBe('complete');
  });

  it('returns an empty projection after erasure without caching failed reads', async () => {
    write(memory.state!); eraseEvent(memory.state!);
    const erased = await get(); expect(erased.response.status).toBe(200);
    expect(erased.data).toMatchObject({ phase: 'expired', ornaments: [], me: null, draw: null, stats: { letters: 0, participants: 0, eligible: 0 } });
    vi.mocked(readState).mockRejectedValueOnce(new Error('synthetic provider outage'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await get(); expect(failed.response.status).toBe(503);
    expect(failed.response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(failed.response.headers.get('vercel-cdn-cache-control')).toBeNull();
  });
});
