import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, write } from './fixtures';

const memory = vi.hoisted(() => ({
  objects: new Map<string, { body: string; version: number }>(),
  gets: 0, puts: 0, conflicts: 0, commits: 0, lagMs: 8,
  operations: [] as Array<{ method: 'get' | 'put'; at: number }>, adapters: [] as object[], phase: '', measurements: [] as Array<Record<string, unknown>>,
  Conflict: class BlobPreconditionFailedError extends Error {},
}));
const STATE_PATH = 'event/kcc-63-state.json';
vi.mock('@vercel/blob', () => ({
  BlobPreconditionFailedError: memory.Conflict,
  BlobServiceRateLimited: class BlobServiceRateLimited extends Error { retryAfter = 1; },
  async get(path: string) {
    memory.gets++; memory.operations.push({ method: 'get', at: performance.now() });
    // A read captures the server snapshot before its delayed response. No queue.
    const record = memory.objects.get(path);
    const snapshot = record ? { ...record } : null;
    await new Promise(resolve => setTimeout(resolve, memory.lagMs));
    if (!snapshot) return null;
    return { statusCode: 200, stream: new Blob([snapshot.body]).stream(),
      blob: { etag: `"${snapshot.version}"`, pathname: path, url: `https://blob-fixture.invalid/${path}` } };
  },
  async put(path: string, body: string, options: { ifMatch?: string; allowOverwrite?: boolean }) {
    memory.puts++; memory.operations.push({ method: 'put', at: performance.now() });
    await new Promise(resolve => setTimeout(resolve, memory.lagMs));
    const current = memory.objects.get(path);
    if ((options.ifMatch !== undefined && options.ifMatch !== (current ? `"${current.version}"` : undefined))
      || (current && options.allowOverwrite === false)) {
      memory.conflicts++;
      throw new memory.Conflict('Precondition failed');
    }
    const version = (current?.version ?? 0) + 1;
    memory.objects.set(path, { body, version }); memory.commits++;
    return { url: `https://blob-fixture.invalid/${path}`, pathname: path, etag: `"${version}"`, contentType: 'application/json' };
  },
}));

type Route = typeof import('../app/api/[...path]/route');
const HOST = 'https://capacity-fixture.invalid';
const state = () => JSON.parse(memory.objects.get(STATE_PATH)!.body) as State;
const admin = () => `kcc_admin=${signSession('operator', 'admin')}`;
async function instance() {
  // Each load has its own store module/default adapter, like separate processes.
  // Only the SDK-backed object/ETag service above is shared between instances.
  vi.resetModules();
  const route = await import('../app/api/[...path]/route');
  memory.adapters.push((await import('../lib/store')).blobAdapter);
  return route;
}
async function request(route: Route, path: string, method = 'GET', input?: unknown, cookie?: string) {
  const started = performance.now();
  const headers: Record<string, string> = { 'x-forwarded-for': '203.0.113.50' };
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET') headers.origin = HOST;
  const response = await route.GET(new NextRequest(`${HOST}/api/${path}`, { method, headers,
    ...(method === 'GET' ? {} : { body: JSON.stringify(input ?? {}) }) }),
  { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0], ms: performance.now() - started };
}
function mark(name: string, started: number, results: Array<{ status: number; ms: number }>) {
  const sorted = results.map(result => result.ms).sort((a, b) => a - b);
  const previous = memory.measurements.at(-1) ?? { gets: 0, puts: 0, commits: 0, conflicts: 0 };
  memory.measurements.push({ name, durationMs: Math.round(performance.now() - started), requests: results.length,
    statuses: results.reduce<Record<string, number>>((counts, result) => { counts[result.status] = (counts[result.status] ?? 0) + 1; return counts; }, {}),
    p50Ms: Math.round(sorted[Math.floor(sorted.length * .5)] ?? 0), p95Ms: Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * .95))] ?? 0),
    maxMs: Math.round(sorted.at(-1) ?? 0), requestsOver30s: results.filter(result => result.ms > 30_000).length, requestsOver60s: results.filter(result => result.ms > 60_000).length, phaseGets: memory.gets - Number(previous.gets), phasePuts: memory.puts - Number(previous.puts), phaseCommits: memory.commits - Number(previous.commits), phaseConflicts: memory.conflicts - Number(previous.conflicts), gets: memory.gets, puts: memory.puts, commits: memory.commits, conflicts: memory.conflicts });
}
let original: State;
beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'capacity-fixture-only-session-secret-at-least-32-characters');
  vi.stubEnv('ADMIN_KEY', 'capacity-fixture-only-operator-key');
  original = fixture(2); original.readingOpen = true;
  write(original, 0, null, 'ORIGINAL_PUBLIC_BODY'); write(original, 0, 1, 'ORIGINAL_PRIVATE_BODY');
  const ticket = { id: original.participants[0].ticketId, realName: original.participants[0].realName, nickname: original.participants[0].realName, ornament: 'star' as const };
  original.draw = { entrants: [ticket], winners: [ticket], drawnAt: '2026-01-01T00:00:00.000Z' };
  memory.objects = new Map([[STATE_PATH, { body: JSON.stringify(original), version: 1 }]]);
  memory.gets = 0; memory.puts = 0; memory.commits = 0; memory.conflicts = 0; memory.measurements = []; memory.adapters = []; memory.operations = []; memory.lagMs = 8;
});
function peakPerMinute(method: 'get' | 'put') {
  const times = memory.operations.filter(operation => operation.method === method).map(operation => operation.at);
  let start = 0, peak = 0;
  for (let end = 0; end < times.length; end++) {
    while (times[end] - times[start] >= 60_000) start++;
    peak = Math.max(peak, end - start + 1);
  }
  return peak;
}
afterEach(() => {
  mkdirSync('.local', { recursive: true });
  writeFileSync(`.local/event-capacity-${memory.phase || 'unknown'}-evidence.json`, JSON.stringify({
    fixtureOnly: true, sdkBackedCAS: true, serializedFakeStore: false, lagMsEachGetAndPut: memory.lagMs,
    measurements: memory.measurements, peakGetAttemptsPerMinute: peakPerMinute('get'), peakPutAttemptsPerMinute: peakPerMinute('put'), storedParticipants: state().participants.length, storedLetters: state().letters.length,
  }, null, 2) + '\n');
  vi.unstubAllEnvs(); vi.restoreAllMocks();
});

async function attendeeBurst(instances: number) {
  const routes: Route[] = [];
  for (let index = 0; index < instances; index++) routes.push(await instance());
  expect(new Set(routes.map(route => route.GET)).size).toBe(instances);
  expect(new Set(memory.adapters).size).toBe(instances);
  const startSignup = performance.now();
  const signed = await Promise.all(Array.from({ length: 50 }, (_, index) => request(routes[index % instances], 'auth/register', 'POST', {
    realName: `합성참여${index}`, nickname: `capacity-${index.toString().padStart(2, '0')}`, attendsParty: true, password: '1', passwordConfirm: '1',
  })));
  mark('50-signups-one-shared-ip', startSignup, signed);
  expect(signed.map(result => result.status)).toEqual(Array(50).fill(200));
  expect(new Set(signed.map(result => result.data.me.id)).size).toBe(50);
  expect(state().participants).toHaveLength(original.participants.length + 50);
  expect(state().attempts.find(record => record.key.endsWith(':burst'))?.count).toBe(50);
  const beforeLetters = state();
  const startLetters = performance.now();
  const saved = await Promise.all(signed.map((person, index) => request(routes[index % instances], 'letters', 'POST', {
    body: `CAPACITY_BODY_${index}`, ornament: index % 2 ? 'heart' : 'bauble',
    recipientId: index % 2 ? original.participants[1].id : null, senderVisibility: 'anonymous',
  }, person.cookie)));
  mark('50-letter-writes', startLetters, saved);
  expect(saved.map(result => result.status)).toEqual(Array(50).fill(201));
  expect(new Set(saved.map(result => result.data.letter.id)).size).toBe(50);
  const current = state();
  expect(current.letters).toHaveLength(original.letters.length + 50);
  expect(current.participants).toEqual(beforeLetters.participants);
  expect(current.draw).toEqual(original.draw); expect(current.codes).toEqual(original.codes);
  for (const old of original.participants) expect(current.participants.find(person => person.id === old.id)).toEqual(old);
  for (const old of original.letters) expect(current.letters.find(letter => letter.id === old.id)).toEqual(old);
  expect(current.writingOpen).toBe(true); expect(current.readingOpen).toBe(true);
  const publicView = await request(routes[0], 'event');
  expect(publicView.data.me).toBeNull(); expect(publicView.data.stats).toMatchObject({ letters: 26, participants: 52, eligible: 26 });
  for (const secret of ['ORIGINAL_PRIVATE_BODY', 'CAPACITY_BODY_', 'passwordHash', 'sessionToken', 'authorId', 'recipientId']) expect(JSON.stringify(publicView.data)).not.toContain(secret);
  const privateId = saved[1].data.letter.id;
  expect(JSON.stringify(publicView.data)).not.toContain(privateId);
  expect((await request(routes[1 % instances], `letters/${privateId}`, 'GET', undefined, signed[1].cookie)).data.letter.body).toBe('CAPACITY_BODY_1');
  const recipientCookie = `kcc_member=${signSession(original.participants[1].id, 'member')}`;
  expect((await request(routes[0], `letters/${privateId}`, 'GET', undefined, recipientCookie)).data.letter.body).toBe('CAPACITY_BODY_1');
  expect((await request(routes[0], `letters/${privateId}`, 'GET', undefined, signed[0].cookie)).status).toBe(403);
  expect((await request(routes[0], `letters/${privateId}`)).status).toBe(401);
  const operator = await request(routes[0], 'admin', 'GET', undefined, admin());
  expect(JSON.stringify(operator.data)).not.toContain(privateId); expect(operator.data.letters.some((letter: { body: string }) => letter.body === 'CAPACITY_BODY_1')).toBe(false);
  const oldSubject = `kcc_member=${signSession(signed[0].data.me.id, 'member')}`;
  expect((await request(routes[0], 'letters?mode=mine', 'GET', undefined, oldSubject)).status).toBe(401);
  const duplicateStarted = performance.now();
  const duplicate = await Promise.all(['Shared Capacity', 'ＳＨＡＲＥＤ  capacity'].map((nickname, index) => request(routes[index % instances], 'auth/register', 'POST', {
    realName: `별도참여${index}`, nickname, password: '한', passwordConfirm: '한',
  })));
  mark('equivalent-nickname-race', duplicateStarted, duplicate);
  expect(duplicate.map(result => result.status).sort()).toEqual([200, 409]);
  expect(state().participants).toHaveLength(53);
}

describe('one-off event capacity through actual route and shared Blob CAS', () => {
  it('admits 50 shared-WiFi attendees and saves 50 letters in one server instance', async () => {
    memory.phase = 'single-instance'; await attendeeBurst(1);
  }, 60000);
  it('admits 50 shared-WiFi attendees and saves 50 letters across five independent server instances', async () => {
    memory.phase = 'five-instances'; await attendeeBurst(5);
  }, 60000);
  it('survives 50 independent server instances with 80ms Blob reads and writes', async () => {
    memory.phase = 'fifty-instances-80ms'; memory.lagMs = 80; await attendeeBurst(50);
  }, 120000);
});
