import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signSession } from '../lib/security';

const storage = vi.hoisted(() => ({ readState: vi.fn(), transact: vi.fn() }));
vi.mock('../lib/store', () => storage);
import { GET } from '../app/api/[...path]/route';

async function request(cookie?: string) {
  const headers: Record<string, string> = cookie ? { cookie } : {};
  return GET(new NextRequest('https://kcc.example/api/admin/codes/export.csv', { headers }),
    { params: Promise.resolve({ path: ['admin', 'codes', 'export.csv'] }) });
}
beforeEach(() => { vi.stubEnv('SESSION_SECRET', 'testing-only-32-character-session-secret'); vi.clearAllMocks(); });
afterEach(() => vi.unstubAllEnvs());

describe('retired code CSV download', () => {
  it.each([undefined, 'member', 'wrong-operator'])('protects the former CSV URL without reading storage: %s', async identity => {
    const cookie = identity === 'member' ? `kcc_admin=${signSession('operator', 'member')}`
      : identity === 'wrong-operator' ? `kcc_admin=${signSession('someone', 'admin')}` : undefined;
    const result = await request(cookie);
    expect(result.status).toBe(401); expect(result.headers.get('content-disposition')).toBeNull();
    expect(storage.readState).not.toHaveBeenCalled(); expect(storage.transact).not.toHaveBeenCalled();
  });

  it('returns JSON 410 rather than downloadable legacy codes for a valid operator', async () => {
    const result = await request(`kcc_admin=${signSession('operator', 'admin')}`);
    expect(result.status).toBe(410); expect(result.headers.get('content-type')).toContain('application/json');
    expect(result.headers.get('content-disposition')).toBeNull();
    expect(result.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(result.headers.get('vary')).toBe('Cookie');
    expect(await result.json()).toEqual({ error: expect.any(String) });
    expect(storage.readState).not.toHaveBeenCalled(); expect(storage.transact).not.toHaveBeenCalled();
  });
});
