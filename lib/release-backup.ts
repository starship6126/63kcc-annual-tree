import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { put } from '@vercel/blob';
import type { State } from './domain';
import { EVENT_BLOB_PATH, isEventBackupPath, readStoredEventBlob } from './event-blob.ts';
import { matchesLegacyView, ReleaseCheckError, type ReleaseSnapshot } from './release-store.ts';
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

export async function bootstrapProof(snapshot: ReleaseSnapshot, pathname: string) {
  if (pathname !== EVENT_BLOB_PATH && !isEventBackupPath(pathname))
    throw new ReleaseCheckError('검증할 행사 백업 경로를 확인해주세요.');
  const backup = await readStoredEventBlob(pathname);
  if (!backup || !isDeepStrictEqual(backup.state, snapshot.state))
    throw new ReleaseCheckError('운영 백업과 대상 DB의 전체 기록이 다릅니다.');
  if (!await matchesLegacyView(snapshot.state))
    throw new ReleaseCheckError('백업과 현재 공개 행사의 버전 또는 장식이 다릅니다.');
  return snapshot.proof.fingerprint;
}
