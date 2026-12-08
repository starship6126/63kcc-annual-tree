import { existsSync } from 'node:fs';
import { readStoredEventBlob } from '../lib/event-blob.ts';
import { bootstrapProof, savePrivateBackup } from '../lib/release-backup.ts';
import { matchesLegacyView, readReleaseSnapshot, ReleaseCheckError, verifyProductionStore } from '../lib/release-store.ts';

async function run() {
  const [action, argument, ...extra] = process.argv.slice(2);
  if (!extra.length && action === 'check' && argument === '--vercel') {
    if (['preview', 'development'].includes(process.env.VERCEL_ENV)) return;
    if (process.env.VERCEL_ENV !== 'production') throw new ReleaseCheckError('Vercel 배포 환경을 확인할 수 없습니다.');
  }
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  if (!extra.length && action === 'check' && (!argument || argument === '--vercel')) {
    const revision = await verifyProductionStore();
    console.log(`공개 배포와 DB 및 전체 행사 데이터 일치. 버전 ${revision}.`);
  } else if (!extra.length && action === 'backup' && (!argument || argument === '--from-blob')) {
    if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production')
      throw new ReleaseCheckError('운영 연결에서만 백업할 수 있습니다.');
    let state, version;
    if (argument === '--from-blob') {
      const archive = await readStoredEventBlob();
      if (!archive) throw new ReleaseCheckError('기존 비공개 Blob 원본이 없습니다.');
      state = archive.state;
      version = 'blob:' + archive.etag;
    } else {
      const database = await readReleaseSnapshot();
      state = database.state;
      version = 'turso:' + database.proof.fingerprint;
    }
    const pathname = await savePrivateBackup(state, version);
    console.log(`비공개 백업 재조회 및 원본 대조 완료. 버전 ${state.revision}, 경로 ${pathname}`);
    console.log(`현재 공개 행사와 버전·장식 일치 여부 ${await matchesLegacyView(state) ? '일치' : '다름'}`);
  } else if (!extra.length && action === 'bootstrap' && argument) {
    const fingerprint = await bootstrapProof(await readReleaseSnapshot(), argument);
    console.log(`KCC_BOOTSTRAP_STORE_PROOF=${fingerprint}`);
  } else {
    throw new ReleaseCheckError('check, backup 또는 bootstrap <비공개 백업 경로 | --turso-backup>을 지정해주세요.');
  }
}

run().catch(error => {
  // Provider messages can include connection details or private input.
  console.error(error instanceof ReleaseCheckError ? error.message : '행사 저장소 검증 실패. 연결과 백업 권한을 확인해주세요.');
  process.exitCode = 1;
});
