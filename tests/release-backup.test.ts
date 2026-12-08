import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { eventView } from '../lib/domain';
import { bootstrapProof, savePrivateBackup } from '../lib/release-backup';
import { readReleaseSnapshot, snapshotProof } from '../lib/release-store';
import { initializeEventDatabase, tursoAdapter } from '../lib/turso-store';
import { fixture, write } from './fixtures';

const blob = vi.hoisted(() => ({ put: vi.fn(), get: vi.fn(), blobs: new Map<string, string>() }));
vi.mock('@vercel/blob', () => ({ get: blob.get, put: blob.put }));
const key = { KCC_RELEASE_CHECK_KEY: 'ab'.repeat(32) };
function source() {
  const state = fixture(2);
  write(state); write(state, 0, 1, 'private fixture'); state.revision = 445;
  const stored = JSON.parse(JSON.stringify(state)) as typeof state;
  return { state: stored, proof: snapshotProof(stored, 'libsql://db.example', key) };
}
beforeEach(() => {
  blob.blobs.clear(); blob.get.mockReset(); blob.put.mockReset();
  blob.get.mockImplementation(async (path, options) => {
    expect(options).toMatchObject({ access: 'private', useCache: false });
    const body = blob.blobs.get(path);
    return body ? { statusCode: 200, stream: new Response(body).body, blob: { etag: 'test' } } : null;
  });
  blob.put.mockImplementation(async (path, body, options) => {
    expect(options).toMatchObject({ access: 'private', allowOverwrite: false, addRandomSuffix: false });
    if (!blob.blobs.has(path)) blob.blobs.set(path, body);
    throw new Error('connection closed after insert');
  });
});
afterEach(() => vi.unstubAllGlobals());

it('verifies an immutable backup after a lost response and safely reuses it on retry', async () => {
  const { state, proof } = source();
  const path = await savePrivateBackup(state, proof.fingerprint);
  expect(path).not.toContain(proof.fingerprint);
  expect(JSON.parse(blob.blobs.get(path)!)).toEqual(state);
  await expect(savePrivateBackup(state, proof.fingerprint)).resolves.toBe(path);
  expect(blob.put).toHaveBeenCalledTimes(1);
  blob.blobs.set(path, '{}');
  await expect(savePrivateBackup(state, proof.fingerprint)).rejects.toThrow('원본과 대조');
  expect(blob.put).toHaveBeenCalledTimes(1);
});

it('issues the first deployment proof only after private data and the current public tree both match', async () => {
  const snap = source();
  const path = await savePrivateBackup(snap.state, snap.proof.fingerprint);
  const view = eventView(snap.state, null, false);
  vi.stubGlobal('fetch', async () => Response.json(view));
  await expect(bootstrapProof(snap, path)).resolves.toBe(snap.proof.fingerprint);
  view.revision = 446;
  await expect(bootstrapProof(snap, path)).rejects.toThrow('공개 행사');
  view.revision = 445;
  const other = structuredClone(snap.state); other.letters[1].body = 'private change';
  blob.blobs.set(path, JSON.stringify(other));
  await expect(bootstrapProof(snap, path)).rejects.toThrow('전체 기록');
  const reads = blob.get.mock.calls.length;
  await expect(bootstrapProof(snap, 'https://unrelated.example/data')).rejects.toThrow('경로');
  expect(blob.get).toHaveBeenCalledTimes(reads);
});

it('compares an independent Turso recovery branch field for field without using Blob', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kcc-native-backup-'));
  const targetUrl = 'file:' + join(dir, 'target.db'), backupUrl = 'file:' + join(dir, 'recovery.db');
  const target = createClient({ url: targetUrl }), recovery = createClient({ url: backupUrl });
  const env = { ...key, TURSO_DATABASE_URL: targetUrl, KCC_BACKUP_DATABASE_URL: backupUrl, KCC_BACKUP_AUTH_TOKEN: 'test-read-only' };
  try {
    const { state } = source();
    await initializeEventDatabase(target, state); await initializeEventDatabase(recovery, state);
    const snapshot = await readReleaseSnapshot(env);
    vi.stubGlobal('fetch', async () => Response.json(eventView(state, null, false)));
    await expect(bootstrapProof(snapshot, '--turso-backup', env)).resolves.toBe(snapshot.proof.fingerprint);
    const archived = tursoAdapter(recovery);
    const row = await archived.read();
    row.state.letters[1].body = 'other private letter';
    await archived.write(row.state, row.etag);
    await expect(bootstrapProof(snapshot, '--turso-backup', env)).rejects.toThrow('전체 기록');
    await expect(bootstrapProof(snapshot, '--turso-backup', { ...env, KCC_BACKUP_DATABASE_URL: targetUrl }))
      .rejects.toThrow('독립된');
    await expect(bootstrapProof(snapshot, '--turso-backup', { ...env, KCC_BACKUP_AUTH_TOKEN: '' }))
      .rejects.toThrow('읽기 연결');
    expect(blob.get).not.toHaveBeenCalled(); expect(blob.put).not.toHaveBeenCalled();
  } finally { target.close(); recovery.close(); await rm(dir, { recursive: true, force: true }); }
});
