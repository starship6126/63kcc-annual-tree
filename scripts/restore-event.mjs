import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createClient } from '@libsql/client';
import { initializeEventDatabase, tursoConfig } from '../lib/turso-store.ts';

// Operator-only command. Production credentials and the backup stay off the web.
async function restore() {
  if (process.argv.length !== 3) throw new Error('usage');
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  const config = tursoConfig(process.env);
  if (!config) throw new Error('config');
  const snapshot = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const db = createClient(config);
  try {
    if (!await initializeEventDatabase(db, snapshot)) throw new Error('occupied');
    console.log('행사 자료를 복원했습니다.');
  } finally { db.close(); }
}

restore().catch(error => {
  const messages = {
    usage: '사용법: npm run db:restore -- /보호된/경로/행사-원본.json',
    config: '행사 전용 Turso 연결 설정을 확인해주세요.',
    occupied: '대상 DB에 이미 행사 자료가 있어 복원을 중단했습니다.',
  };
  // Parse and provider errors can contain private input. Never print them.
  console.error(messages[error.message] || '복원 실패. 전체 백업 파일과 DB 연결 설정을 확인해주세요.');
  process.exitCode = 1;
});
