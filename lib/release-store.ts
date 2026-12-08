import { createHmac, timingSafeEqual } from 'node:crypto';
import { createClient } from '@libsql/client';
import type { State } from './domain';
import { assertSnapshot, tursoAdapter, tursoConfig } from './turso-store.ts';

const productionOrigin = 'https://kcc-annual-tree.vercel.app';
type Env = Record<string, string | undefined>;
type Proof = { revision: number; fingerprint: string };
export type ReleaseSnapshot = { state: State; proof: Proof };
export class ReleaseCheckError extends Error {}

function releaseMac(env: Env) {
  const key = env.KCC_RELEASE_CHECK_KEY;
  if (!key || !/^[a-f0-9]{64}$/.test(key)) throw new ReleaseCheckError('운영 배포 검증 키가 필요합니다.');
  return createHmac('sha256', Buffer.from(key, 'hex'));
}

function bearer(env: Env) {
  return 'Bearer ' + releaseMac(env).update('kcc-release-reader-v1').digest('hex');
}

export function allowsReleaseCheck(header: string | null, env: Env): boolean {
  if (!header || env.VERCEL_ENV !== 'production') return false;
  const expected = Buffer.from(bearer(env));
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function databaseIdentity(databaseUrl: string): string {
  // libsql and HTTPS can address the same database. Include the port, path and
  // query in the identity, including when a proxy serves several databases.
  const endpoint = new URL(databaseUrl.replace(/^libsql:/i, 'https:'));
  endpoint.hash = '';
  endpoint.searchParams.sort();
  return endpoint.href;
}

export function snapshotProof(state: State, databaseUrl: string, env: Env): Proof {
  assertSnapshot(state);
  const fingerprint = releaseMac(env).update('kcc-release-snapshot-v1\0')
    .update(databaseIdentity(databaseUrl)).update('\0kcc_event\0').update(JSON.stringify(state)).digest('hex');
  return { revision: state.revision, fingerprint };
}

export async function readReleaseSnapshot(env: Env = process.env): Promise<ReleaseSnapshot> {
  if (env.VERCEL_ENV && env.VERCEL_ENV !== 'production') throw new ReleaseCheckError('운영 연결에서만 실행할 수 있습니다.');
  const config = tursoConfig(env);
  if (!config) throw new ReleaseCheckError('운영 Turso 연결이 필요합니다.');
  const client = createClient(config);
  try {
    // A release check never initializes a missing database from another source.
    const { state } = await tursoAdapter(client).read();
    return { state, proof: snapshotProof(state, config.url, env) };
  } finally { client.close(); }
}

async function liveResponse(path: string, request: typeof fetch, authorization?: string) {
  return request(productionOrigin + path, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: authorization ? { Authorization: authorization } : {},
  });
}

// Older deployments only expose the anonymous event view. This check alone
// cannot certify private letters, so bootstrap also requires an operator proof.
export async function matchesLegacyView(state: State, request: typeof fetch = fetch) {
  const response = await liveResponse('/api/event', request);
  if (!response.ok) throw new ReleaseCheckError('공개 행사를 조회할 수 없습니다.');
  const view = await response.json();
  const visible = state.expired ? [] : state.letters.filter(l => !l.hidden && l.recipientId === null);
  const authors = new Set(visible.map(letter => letter.authorId));
  const eligible = state.participants.filter(member => member.attendsParty === true && authors.has(member.id)).length;
  return view.revision === state.revision && view.stats?.participants === (state.expired ? 0 : state.participants.length)
    && view.stats?.eligible === eligible && view.stats?.letters === visible.length && Array.isArray(view.ornaments)
    && view.ornaments.length === visible.length && visible.every((letter, i) => view.ornaments[i]?.id === letter.id);
}

export async function verifyProductionStore(
  env: Env = process.env, request: typeof fetch = fetch,
  readCandidate: (env: Env) => Promise<ReleaseSnapshot> = readReleaseSnapshot,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state, proof } = await readCandidate(env);
    const response = await liveResponse('/api/release-state', request, bearer(env));
    if (response.status === 404) {
      if (!await matchesLegacyView(state, request)) continue;
      if (env.KCC_BOOTSTRAP_STORE_PROOF !== proof.fingerprint)
        throw new ReleaseCheckError('최초 배포에는 검증된 운영 백업과 대조한 확인값이 필요합니다.');
      return proof.revision;
    }
    if (!response.ok) throw new ReleaseCheckError('공개 배포의 저장소 확인에 실패했습니다.');
    const live = await response.json() as Proof;
    if (!Number.isSafeInteger(live?.revision) || !/^[a-f0-9]{64}$/.test(live?.fingerprint))
      throw new ReleaseCheckError('공개 배포의 저장소 응답이 올바르지 않습니다.');
    if (live.revision === proof.revision) {
      if (live.fingerprint !== proof.fingerprint) throw new ReleaseCheckError('DB 또는 전체 행사 데이터가 다릅니다.');
      return proof.revision;
    }
    // A legitimate write can land between the two reads. Read both again.
  }
  throw new ReleaseCheckError('공개 행사와 수정본의 데이터가 일치하지 않습니다.');
}
