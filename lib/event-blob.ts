import { get } from '@vercel/blob';
import type { State } from './domain';

export const EVENT_BLOB_PATH = 'event/kcc-63-state.json';

export function isEventBackupPath(pathname: string): boolean {
  return /^event\/backups\/\d+-[a-f0-9]{64}\.json$/.test(pathname);
}

export async function readStoredEventBlob(pathname = EVENT_BLOB_PATH) {
  if (pathname !== EVENT_BLOB_PATH && !isEventBackupPath(pathname)) throw new Error('Invalid event backup path');
  // Identity encoding preserves the strong ETag used by older Blob writers.
  const result = await get(pathname, { access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' } });
  if (!result) return null;
  if (result.statusCode !== 200) throw new Error('Unexpected blob response');
  return { state: await new Response(result.stream).json() as State, etag: result.blob.etag };
}
