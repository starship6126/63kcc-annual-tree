import { get, put, BlobPreconditionFailedError, BlobServiceRateLimited } from '@vercel/blob';
import { createClient } from '@libsql/client';
import { ensureTreeSlots, initialState, type State } from './domain';
import { EventVersionConflict, tursoAdapter, tursoConfig } from './turso-store';
// The SDK otherwise retries ambiguous network writes before our CAS loop sees
// their outcome. Only this layer may retry a definitively rejected operation.
process.env.VERCEL_BLOB_RETRIES = '0';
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
let database: Adapter | undefined;
function eventStore(): Adapter {
  if (database) return database;
  const config = tursoConfig(process.env);
  if (!config) return blobAdapter;
  database = tursoAdapter(createClient(config), () => blobAdapter.read());
  return database;
}
export function conflict(error: unknown): boolean {
  return error instanceof EventVersionConflict || error instanceof BlobPreconditionFailedError || (error instanceof Error && /already exists|precondition/i.test(error.message));
}
const COLLECT_MS = 20;
const MAX_BATCH_SIZE = 64;
const MAX_ATTEMPTS = 40;
const RETRY_BUDGET_MS = 30_000;
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
interface Pending {
  apply(state: State): unknown;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}
interface Queue { pending: Pending[]; running: boolean; timer?: ReturnType<typeof setTimeout> }
const queues = new WeakMap<Adapter, Queue>();

function applyBatch(state: State, batch: Pending[]): { state: State; outcomes: Outcome[]; accepted: number } {
  const outcomes: Outcome[] = [];
  let accepted = 0;
  for (const job of batch) {
    try {
      // A rejected callback cannot leave partial mutations in its neighbors.
      const candidate = structuredClone(state);
      ensureTreeSlots(candidate);
      const result = job.apply(candidate);
      candidate.revision++;
      const value = structuredClone(result);
      state = candidate; accepted++;
      outcomes.push({ ok: true, value });
    } catch (error) { outcomes.push({ ok: false, error }); }
  }
  return { state, outcomes, accepted };
}

async function commitBatch(batch: Pending[], adapter: Adapter): Promise<Outcome[]> {
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      const snapshot = await adapter.read();
      // Retry every callback against the latest state, including authorization.
      const result = applyBatch(snapshot.state, batch);
      if (result.accepted) await adapter.write(result.state, snapshot.etag);
      return result.outcomes;
    } catch (error) {
      const limited = error instanceof BlobServiceRateLimited;
      if ((!conflict(error) && !limited) || attempt + 1 >= MAX_ATTEMPTS) throw error;
      const backoff = Math.min(2000, 200 * 2 ** attempt) * (.5 + Math.random());
      const retryAfter = limited && Number.isFinite(error.retryAfter) ? Math.max(0, error.retryAfter * 1000) : 0;
      const delay = Math.max(backoff, retryAfter);
      if (Date.now() - started + delay >= RETRY_BUDGET_MS) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
      if (Date.now() - started >= RETRY_BUDGET_MS) throw error;
    }
  }
}

function schedule(adapter: Adapter, queue: Queue) {
  if (queue.running || queue.timer !== undefined) return;
  queue.timer = setTimeout(() => { queue.timer = undefined; void drain(adapter, queue); }, COLLECT_MS);
}

async function drain(adapter: Adapter, queue: Queue) {
  queue.running = true;
  const batch = queue.pending.splice(0, MAX_BATCH_SIZE);
  try {
    const outcomes = await commitBatch(batch, adapter);
    outcomes.forEach((outcome, index) => {
      if (outcome.ok) batch[index].resolve(outcome.value);
      else batch[index].reject(outcome.error);
    });
  } catch (error) { batch.forEach(job => job.reject(error)); }
  finally {
    queue.running = false;
    if (queue.pending.length) schedule(adapter, queue);
  }
}

/** Callbacks must be synchronous and side-effect free: CAS conflicts re-run them. */
export function transact<T>(fn: (state: State) => T, adapter: Adapter = eventStore(), _now = Date.now()): Promise<T> {
  let queue = queues.get(adapter);
  if (!queue) { queue = { pending: [], running: false }; queues.set(adapter, queue); }
  const current = queue;
  const promise = new Promise<T>((resolve, reject) => current.pending.push({ apply: fn, resolve: value => resolve(value as T), reject }));
  if (!current.running && current.pending.length >= MAX_BATCH_SIZE) {
    if (current.timer !== undefined) { clearTimeout(current.timer); current.timer = undefined; }
    void drain(adapter, current);
  } else schedule(adapter, current);
  return promise;
}
export async function readState(adapter: Adapter = eventStore(), _now = Date.now()): Promise<State> {
  const { state } = await adapter.read();
  return state;
}
