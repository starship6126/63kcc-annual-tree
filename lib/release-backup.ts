import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { put } from '@vercel/blob';
import type { State } from './domain';
import { EVENT_BLOB_PATH, isEventBackupPath, readStoredEventBlob } from './event-blob.ts';
import { databaseIdentity, matchesLegacyView, readReleaseSnapshot, ReleaseCheckError, type ReleaseSnapshot } from './release-store.ts';
import { assertSnapshot } from './turso-store.ts';

// A source version gets one immutable private object. The filename does not
// expose the deployment proof or the original Blob ETag.
export async function savePrivateBackup(state: State, sourceVersion: string) {
  assertSnapshot(state);
  const id = createHash('sha256').update(sourceVersion).digest('hex');
  const pathname = `event/backups/${state.revision}-${id}.json`;
  let stored = await readStoredEventBlob(pathname);
  if (!stored) {
    try {
      await put(pathname, JSON.stringify(state), {
        access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json',
      });
    } catch {
      // A concurrent writer or a lost acknowledgement can still leave the
      // correct immutable object. Only the subsequent read decides success.
    }
    stored = await readStoredEventBlob(pathname);
  }
  if (!stored || !isDeepStrictEqual(stored.state, state))
    throw new ReleaseCheckError('비공개 백업을 원본과 대조하지 못했습니다.');
  return pathname;
}

export async function bootstrapProof(snapshot: ReleaseSnapshot, source: string, env: Record<string, string | undefined> = process.env) {
  let backup: { state: State } | null;
  if (source === '--turso-backup') {
    const url = env.KCC_BACKUP_DATABASE_URL;
    const token = env.KCC_BACKUP_AUTH_TOKEN;
    if (!env.TURSO_DATABASE_URL || !url || !token || databaseIdentity(url) === databaseIdentity(env.TURSO_DATABASE_URL))
      throw new ReleaseCheckError('대상 DB와 독립된 Turso 백업 브랜치의 읽기 연결이 필요합니다.');
    backup = await readReleaseSnapshot({ ...env, TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: token });
  } else {
    if (source !== EVENT_BLOB_PATH && !isEventBackupPath(source))
      throw new ReleaseCheckError('검증할 행사 백업 경로를 확인해주세요.');
    backup = await readStoredEventBlob(source);
  }
  if (!backup || !isDeepStrictEqual(backup.state, snapshot.state))
    throw new ReleaseCheckError('운영 백업과 대상 DB의 전체 기록이 다릅니다.');
  if (!await matchesLegacyView(snapshot.state))
    throw new ReleaseCheckError('백업과 현재 공개 행사의 버전 또는 장식이 다릅니다.');
  return snapshot.proof.fingerprint;
}
