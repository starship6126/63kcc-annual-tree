import { get, put, BlobPreconditionFailedError } from '@vercel/blob';
import { initialState, purgeExpired, type State } from './domain';
const PATH = 'event/kcc-63-state.json';
export interface Snapshot { state: State; etag: string | null }
export interface Adapter { read(): Promise<Snapshot>; write(state: State, etag: string | null): Promise<void> }
export const blobAdapter: Adapter = {
  async read() {
    // Compressed responses can carry a weak ETag, which Blob rejects for CAS writes.
    const result = await get(PATH, { access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' } });
    if (!result) return { state: initialState(), etag: null };
    if (result.statusCode !== 200) throw new Error('Unexpected blob response');
    return { state: JSON.parse(await new Response(result.stream).text()) as State, etag: result.blob.etag };
  },
  async write(state, etag) {
    await put(PATH, JSON.stringify(state), { access: 'private', addRandomSuffix: false, contentType: 'application/json',
      cacheControlMaxAge: 60, ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }) });
  },
};
export function conflict(error: unknown): boolean {
  return error instanceof BlobPreconditionFailedError || (error instanceof Error && /already exists|precondition/i.test(error.message));
}
export async function transact<T>(fn: (state: State) => T, adapter: Adapter = blobAdapter, now = Date.now()): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { state, etag } = await adapter.read();
    purgeExpired(state, now);
    const result = fn(state); state.revision++;
    try { await adapter.write(state, etag); return result; }
    catch (error) { if (!conflict(error) || attempt === 7) throw error; }
    await new Promise(resolve => setTimeout(resolve, 15 * 2 ** attempt));
  }
  throw new Error('Could not commit event state');
}
export async function readState(adapter: Adapter = blobAdapter, now = Date.now()): Promise<State> {
  const { state } = await adapter.read();
  if (purgeExpired(state, now)) return transact(s => s, adapter, now);
  return state;
}
