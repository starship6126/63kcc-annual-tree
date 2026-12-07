import { get } from '@vercel/blob';
import type { State } from './domain';

export const EVENT_BLOB_PATH = 'event/kcc-63-state.json';

export async function readStoredEventBlob() {
  // Identity encoding preserves the strong ETag used by older Blob writers.
  const result = await get(EVENT_BLOB_PATH, { access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' } });
  if (!result) return null;
  if (result.statusCode !== 200) throw new Error('Unexpected blob response');
  return { state: await new Response(result.stream).json() as State, etag: result.blob.etag };
}
