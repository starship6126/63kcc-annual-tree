import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../app/api/release-state/route';
import { eventView } from '../lib/domain';
import * as release from '../lib/release-store';
import { initializeEventDatabase } from '../lib/turso-store';
import { fixture, write } from './fixtures';

const env = { VERCEL_ENV: 'production', KCC_RELEASE_CHECK_KEY: '67'.repeat(32) };
const origin = 'libsql://test-db.example';
function candidate(revision = 445) {
  const state = fixture(2);
  write(state); write(state, 0, 1, '비공개 테스트 편지'); state.revision = revision;
  return { state, proof: release.snapshotProof(state, origin, env) };
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('production store verification', () => {
  it('authenticates the running deployment and returns only the revision and comparison tag', async () => {
    vi.stubEnv('VERCEL_ENV', 'production'); vi.stubEnv('KCC_RELEASE_CHECK_KEY', env.KCC_RELEASE_CHECK_KEY);
    const snap = candidate();
    const read = vi.spyOn(release, 'readReleaseSnapshot').mockResolvedValue(snap);
    const endpoint = 'https://kcc-annual-tree.vercel.app/api/release-state';
    expect((await GET(new Request(endpoint))).status).toBe(401);
    expect(read).not.toHaveBeenCalled();
    const request: typeof fetch = async (url, init) => {
      expect(url).toBe(endpoint);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
      const response = await GET(new Request(url, init));
      expect(await response.clone().json()).toEqual(snap.proof);
      expect(response.headers.get('cache-control')).toContain('no-store');
      return response;
    };
    expect(await release.verifyProductionStore(env, request, async () => snap)).toBe(445);
    expect(read).toHaveBeenCalledOnce();
  });

  it('rejects a different DB and private edits even when the public view and revision match', async () => {
    const snap = candidate();
    const edited = structuredClone(snap.state);
    edited.letters[1].body = '다른 비밀편지';
    expect(eventView(edited, null, false)).toEqual(eventView(snap.state, null, false));
    expect(release.snapshotProof(snap.state, 'https://TEST-DB.example:443/', env)).toEqual(snap.proof);
    for (const proof of [
      release.snapshotProof(edited, origin, env),
      release.snapshotProof(snap.state, 'https://other-db.example', env),
      release.snapshotProof(snap.state, 'https://test-db.example/other-tenant', env),
    ]) {
      await expect(release.verifyProductionStore(env, async () => Response.json(proof), async () => snap))
        .rejects.toThrow('전체 행사 데이터가 다릅니다');
    }
  });

  it('refreshes both sides after a concurrent write and stops after repeated revision mismatches', async () => {
    const before = candidate(445), after = candidate(446);
    const read = vi.fn().mockResolvedValueOnce(before).mockResolvedValue(after);
    const fetchLive = vi.fn(async () => Response.json(after.proof));
    await expect(release.verifyProductionStore(env, fetchLive, read)).resolves.toBe(446);
    expect(read).toHaveBeenCalledTimes(2); expect(fetchLive).toHaveBeenCalledTimes(2);
    const stale = vi.fn(async () => before);
    await expect(release.verifyProductionStore(env, fetchLive, stale)).rejects.toThrow('일치하지 않습니다');
    expect(stale).toHaveBeenCalledTimes(3);
  });

  it('allows the legacy transition only with the exact backup proof and a matching live tree', async () => {
    const snap = candidate();
    const view = eventView(snap.state, null, false);
    const legacy: typeof fetch = async (url, init) => {
      if (String(url).endsWith('/release-state')) return new Response(null, { status: 404 });
      expect(url).toBe('https://kcc-annual-tree.vercel.app/api/event');
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      return Response.json(view);
    };
    const approved = { ...env, KCC_BOOTSTRAP_STORE_PROOF: snap.proof.fingerprint };
    await expect(release.verifyProductionStore(env, legacy, async () => snap)).rejects.toThrow('검증된 운영 백업');
    await expect(release.verifyProductionStore(approved, legacy, async () => snap)).resolves.toBe(445);
    view.stats.eligible++;
    await expect(release.verifyProductionStore(approved, legacy, async () => snap)).rejects.toThrow('일치하지');
    view.stats.eligible--; view.ornaments[0].id = 'other-public-letter';
    await expect(release.verifyProductionStore(approved, legacy, async () => snap)).rejects.toThrow('일치하지');
  });

  it('fails closed for an unavailable, unauthorized or malformed live check, even with bootstrap configured', async () => {
    const snap = candidate();
    const approved = { ...env, KCC_BOOTSTRAP_STORE_PROOF: snap.proof.fingerprint };
    for (const response of [new Response(null, { status: 503 }), new Response(null, { status: 401 }), Response.json({ revision: 445 })]) {
      const request = vi.fn(async () => response);
      await expect(release.verifyProductionStore(approved, request, async () => snap)).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(1);
    }
    expect(release.allowsReleaseCheck('Bearer invalid', env)).toBe(false);
    expect(release.allowsReleaseCheck('Bearer invalid', { ...env, VERCEL_ENV: 'preview' })).toBe(false);
  });

  it('reads the existing SQLite row and leaves an empty database uninitialized', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kcc-release-db-'));
    const url = 'file:' + join(dir, 'event.db');
    const local = { TURSO_DATABASE_URL: url, KCC_RELEASE_CHECK_KEY: env.KCC_RELEASE_CHECK_KEY };
    const db = createClient({ url });
    try {
      await expect(release.readReleaseSnapshot(local)).rejects.toThrow('operator restore');
      expect((await db.execute("SELECT name FROM sqlite_master WHERE name='kcc_event'")).rows).toEqual([]);
      const { state } = candidate();
      await initializeEventDatabase(db, state);
      const actual = await release.readReleaseSnapshot(local);
      expect(actual.state).toEqual(state);
      expect(actual.proof).toEqual(release.snapshotProof(state, url, local));
      await expect(release.readReleaseSnapshot({ ...local, VERCEL_ENV: 'preview' })).rejects.toThrow('운영 연결');
    } finally { db.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it('wires the gate into Vercel builds, skips only known nonproduction deploys and blocks unknown environments', async () => {
    const config = await import('../vercel.json');
    expect(config.buildCommand).toContain('npm run build && npm run db:check-release -- --vercel');
    const args = ['scripts/release-store.mjs', 'check', '--vercel'];
    expect(() => execFileSync(process.execPath, args, { env: { NODE_ENV: 'test', VERCEL_ENV: 'preview' }, stdio: 'pipe' })).not.toThrow();
    expect(() => execFileSync(process.execPath, args, { env: { NODE_ENV: 'test' }, stdio: 'pipe' })).toThrow();
  });
});
