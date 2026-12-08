import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { createClient } from '@libsql/client';
import { isEventBackupPath, readStoredEventBlob } from '../lib/event-blob.ts';
import { initializeEventDatabase, tursoAdapter, tursoConfig } from '../lib/turso-store.ts';

// Operator-only command. Production credentials and the backup stay off the web.
async function restore() {
  const [source, pathname, ...extra] = process.argv.slice(2);
  const namedBackup = source === '--backup';
  if (!source || extra.length || (namedBackup ? !pathname || !isEventBackupPath(pathname) : pathname !== undefined))
    throw new Error('usage');
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  const config = tursoConfig(process.env);
  if (!config) throw new Error('config');
  const fromBlob = source === '--from-blob' || namedBackup;
  const environment = process.env.VERCEL_ENV === 'preview' ? 'preview' : 'production';
  if (fromBlob && environment === 'preview') throw new Error('preview-blob');
  const snapshot = fromBlob ? (await readStoredEventBlob(pathname))?.state : JSON.parse(await readFile(source, 'utf8'));
  if (!snapshot) throw new Error('source');
  const db = createClient(config);
  try {
    const inserted = await initializeEventDatabase(db, snapshot, environment);
    if (!fromBlob && !inserted) throw new Error('occupied');
    const { state } = await tursoAdapter(db, undefined, environment).read();
    if (!isDeepStrictEqual(snapshot, state)) throw new Error('different');
    if (!fromBlob) { console.log('행사 자료를 복원했습니다.'); return; }
    const publicLetters = state.letters.filter(letter => letter.recipientId === null).length;
    console.log(`원본과 Turso의 전체 기록이 일치합니다. 회원 ${state.participants.length}명, 전체편지 ${publicLetters}통, 비밀편지 ${state.letters.length - publicLetters}통.`);
  } finally { db.close(); }
}

restore().catch(error => {
  const messages = {
    usage: 'npm run db:restore -- 다음에 전체 백업 파일 경로, --from-blob 또는 --backup <비공개 백업 경로>를 입력해주세요.',
    config: '행사 전용 Turso 연결 설정을 확인해주세요.',
    source: '행사 원본을 읽을 수 없습니다.',
    occupied: '대상 DB에 이미 행사 자료가 있어 복원을 중단했습니다.',
    different: '원본과 Turso의 기록이 다릅니다. 현재 DB를 보존했습니다. 이전 후에 새 편지나 회원이 추가되었는지 확인해주세요.',
    'preview-blob': '미리보기에는 테스트용 백업 파일을 사용해주세요.',
    'Invalid event identifiers': '백업에 비어 있거나 중복된 회원·추첨권·편지·참여코드 식별자가 있어요. 원본을 확인해주세요.',
    'Missing event participant': '백업의 편지나 참여코드가 회원 목록에 없는 사람을 가리켜요. 원본을 확인해주세요.',
  };
  // Parse and provider errors can contain private input. Never print them.
  console.error(messages[error.message] || '복원 실패. 전체 백업 파일과 DB 연결 설정을 확인해주세요.');
  process.exitCode = 1;
});
