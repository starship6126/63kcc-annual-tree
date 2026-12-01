import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reveal, type State } from '../lib/domain';
import { signSession } from '../lib/security';
import { fixture, OPEN, write } from './fixtures';

const memory = vi.hoisted(() => ({ state: null as State | null, version: 0, writes: 0 }));
vi.mock('../lib/store', async importOriginal => {
  const store = await importOriginal<typeof import('../lib/store')>();
  const adapter = {
    async read() { return { state: structuredClone(memory.state!), etag: String(memory.version) }; },
    async write(state: State, etag: string | null) {
      if (etag !== String(memory.version)) throw new Error('Precondition failed');
      memory.state = structuredClone(state); memory.version++; memory.writes++;
    },
  };
  return { readState: () => store.readState(adapter), transact: (fn: (state: State) => unknown) => store.transact(fn, adapter) };
});
import { GET } from '../app/api/[...path]/route';

const HOST = 'https://kcc.example';
const operator = () => `kcc_admin=${signSession('operator', 'admin')}`;
const unlocked = (cookie = operator()) => `${cookie}; kcc_private_admin=${signSession('operator', 'private-admin')}`;
const attendee = (index = 0) => `kcc_member=${signSession(memory.state!.participants[index].id, 'member')}`;
const combined = (index: number) => `${operator()}; ${attendee(index)}`;
async function request(path: string, options: { method?: 'GET' | 'POST' | 'PATCH'; cookie?: string; input?: unknown } = {}) {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== 'GET') headers.origin = HOST;
  const req = new NextRequest(`${HOST}/api/${path}`, { method, headers, ...(method !== 'GET' ? { body: JSON.stringify(options.input ?? {}) } : {}) });
  const response = await GET(req, { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
  return { status: response.status, data: await response.json(), response };
}
const create = (input: Record<string, unknown>) => request('letters', { method: 'POST', cookie: attendee(), input: { body: 'PRIVATE-SENTINEL', ornament: 'heart', recipientId: memory.state!.participants[1].id, ...input } });
const get = (id: string, cookie?: string) => request(`letters/${id}`, { cookie });

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'private-sender-api-test-only-secret-at-least-32-characters');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OPEN);
  memory.state = fixture(); memory.version = 0; memory.writes = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('management letter lists redact private bodies', () => {
  it.each([false, true])('redacts legacy operator-readable private bodies when readingOpen=%s', async readingOpen => {
    const old = write(memory.state!, 0, 1, 'LEGACY-PRIVATE-SENTINEL');
    Object.assign(old, { operatorReadable: true, senderVisibility: 'named', senderName: 'STORED-FORGED-NAME' });
    if (readingOpen) reveal(memory.state!, OPEN);
    for (const cookie of [operator(), combined(0), combined(1)]) {
      const ordinary = await request('admin', { cookie });
      expect(ordinary.status).toBe(200); expect(ordinary.data.letters).toEqual([]);
      expect(JSON.stringify(ordinary.data)).not.toContain(old.id);
      expect((await request('admin/private/letters', { cookie })).status).toBe(403);
      const result = await request('admin/private/letters', { cookie: unlocked(cookie) });
      expect(result.status).toBe(200);
      const entry = result.data.letters.find((letter: { id: string }) => letter.id === old.id);
      expect(entry.body).toBe('');
      expect(entry.recipientId).toBe('private');
      expect(entry).toMatchObject({ senderName: memory.state!.participants[0].realName, recipientName: memory.state!.participants[1].realName, senderVisibility: 'named' });
      for (const field of ['operatorReadable', 'authorId', 'senderId']) expect(entry).not.toHaveProperty(field);
      expect(JSON.stringify(entry)).not.toContain('LEGACY-PRIVATE-SENTINEL');
      expect(JSON.stringify(entry)).not.toContain('STORED-FORGED-NAME');
      expect(JSON.stringify(entry)).not.toContain(memory.state!.participants[0].id);
      expect(JSON.stringify(entry)).not.toContain(memory.state!.participants[1].id);
    }
  });
});

describe('private sender identity is chosen by the author and disclosed only to its reader', () => {
  it('defaults new private letters to anonymous without requesting operator consent', async () => {
    const created = await create({}); expect(created.status).toBe(201);
    const id = created.data.letter.id;
    const own = await get(id, attendee());
    expect(own.data.letter).toMatchObject({ body: 'PRIVATE-SENTINEL', senderVisibility: 'anonymous' });
    for (const field of ['senderName', 'authorId', 'senderId', 'operatorReadable']) expect(own.data.letter).not.toHaveProperty(field);
    expect((await get(id, attendee(1))).status).toBe(403);
    reveal(memory.state!, OPEN);
    const received = await get(id, attendee(1));
    expect(received.status).toBe(200); expect(received.data.letter.senderVisibility).toBe('anonymous');
    for (const field of ['senderName', 'authorId', 'senderId', 'operatorReadable']) expect(received.data.letter).not.toHaveProperty(field);
    expect(JSON.stringify(received.data.letter)).not.toContain('실명0');
    expect(JSON.stringify(received.data.letter)).not.toContain(memory.state!.participants[0].id);
  });

  it('uses the authenticated author real name for a named private letter and ignores forged identity fields', async () => {
    const [author, recipient, outsider] = memory.state!.participants;
    const created = await create({ senderVisibility: 'named', senderName: 'FORGED-SENDER-NAME', senderId: outsider.id, authorId: outsider.id, operatorReadable: true });
    expect(created.status).toBe(201); const id = created.data.letter.id;
    expect(created.data.letter).toEqual({ id });
    expect(memory.state!.letters.find(letter => letter.id === id)?.authorId).toBe(author.id);
    expect((await get(id, attendee())).data.letter).toMatchObject({ senderVisibility: 'named', senderName: author.realName });
    expect((await get(id, attendee(1))).status).toBe(403);
    reveal(memory.state!, OPEN);
    const received = await get(id, attendee(1));
    expect(received.status).toBe(200);
    expect(received.data.letter).toMatchObject({ senderVisibility: 'named', senderName: author.realName, recipientId: 'private' });
    for (const field of ['authorId', 'senderId', 'operatorReadable', 'recipientName']) expect(received.data.letter).not.toHaveProperty(field);
    for (const text of ['FORGED-SENDER-NAME', author.id, recipient.id, outsider.id]) expect(JSON.stringify(received.data.letter)).not.toContain(text);
    const inbox = await request('letters?mode=inbox', { cookie: attendee(1) });
    expect(inbox.data.letters.find((entry: { id: string }) => entry.id === id)).toMatchObject({ senderVisibility: 'named', senderName: author.realName });
  });

  it('uses the separate member identity on participant mail routes even when an operator cookie is present', async () => {
    const created = await create({ senderVisibility: 'named' }); expect(created.status).toBe(201); const id = created.data.letter.id;
    for (const mode of ['mine', 'inbox']) expect((await request(`letters?mode=${mode}`, { cookie: operator() })).status).toBe(401);
    expect((await get(id, operator())).status).toBe(401);
    expect((await get(id, combined(0))).status).toBe(200);
    expect((await get(id, combined(1))).status).toBe(403);
    expect((await get(id, combined(2))).status).toBe(403);
    expect((await request('letters?mode=inbox', { cookie: combined(1) })).data.letters).toEqual([]);
    reveal(memory.state!, OPEN);
    expect((await get(id, combined(1))).data.letter).toMatchObject({ body: 'PRIVATE-SENTINEL', senderName: '실명0' });
    expect((await get(id, combined(0))).status).toBe(200);
    expect((await get(id, combined(2))).status).toBe(403);
    expect((await request('letters?mode=mine', { cookie: combined(2) })).data.letters).toEqual([]);
    expect((await request('letters?mode=inbox', { cookie: combined(2) })).data.letters).toEqual([]);
    for (const cookie of [operator(), combined(0), combined(1), combined(2)]) {
      const admin = await request('admin', { cookie });
      expect(admin.data.letters).toEqual([]);
      const privateList = await request('admin/private/letters', { cookie: unlocked(cookie) });
      const entry = privateList.data.letters.find((entry: { id: string }) => entry.id === id);
      expect(entry.body).toBe('');
      expect(entry).toMatchObject({ senderName: '실명0', recipientName: '실명1', senderVisibility: 'named' });
      for (const field of ['authorId', 'operatorReadable']) expect(entry).not.toHaveProperty(field);
    }
  });

  it('does not leak a named private sender through public, unrelated-reader or event payloads', async () => {
    const created = await create({ senderVisibility: 'named', body: 'NAMED-PRIVATE-SENTINEL' }); expect(created.status).toBe(201); const id = created.data.letter.id;
    reveal(memory.state!, OPEN);
    expect((await get(id)).status).toBe(401);
    expect((await get(id, operator())).status).toBe(401);
    expect((await get(id, attendee(2))).status).toBe(403);
    for (const cookie of [undefined, attendee(2), operator()]) {
      const event = await request('event', { cookie });
      const text = JSON.stringify(event.data);
      for (const value of ['NAMED-PRIVATE-SENTINEL', '실명0', 'senderName', 'senderVisibility', 'authorId']) expect(text).not.toContain(value);
    }
    for (const cookie of [attendee(2), operator()]) {
      const collection = await request('letters?mode=public', { cookie });
      expect(collection.data.letters).toEqual([]);
    }
    const admin = await request('admin', { cookie: operator() });
    const text = JSON.stringify(admin.data.letters);
    for (const value of [id, 'NAMED-PRIVATE-SENTINEL', 'senderName', 'senderVisibility', 'authorId']) expect(text).not.toContain(value);
    const privateList = await request('admin/private/letters', { cookie: unlocked() });
    expect(privateList.data.letters.find((entry: { id: string }) => entry.id === id)).toMatchObject({ body: '', senderName: '실명0', recipientName: '실명1', recipientId: 'private' });
    // Organizer participation management remains explicitly available.
    expect(admin.data.participants[0]).toMatchObject({ realName: '실명0', nickname: '별명0' });
  });

  it('keeps public letters anonymous even if a caller submits named or forged sender fields', async () => {
    const created = await create({ recipientId: null, senderVisibility: 'named', senderName: 'FORGED-PUBLIC-SENDER', authorId: memory.state!.participants[2].id, body: 'PUBLIC-SENTINEL' });
    expect(created.status).toBe(201); const id = created.data.letter.id;
    const own = await get(id, attendee());
    for (const field of ['senderVisibility', 'senderName', 'authorId', 'operatorReadable']) expect(own.data.letter).not.toHaveProperty(field);
    const managed = await request('admin', { cookie: operator() });
    expect(managed.data.letters).toHaveLength(1); expect(managed.data.letters[0].body).toBe('PUBLIC-SENTINEL');
    expect((await request('letters?mode=public', { cookie: attendee(2) })).data.letters).toEqual([]);
    expect((await get(id, attendee(1))).status).toBe(403);
    reveal(memory.state!, OPEN);
    for (const cookie of [attendee(1), attendee(2)]) {
      const read = await get(id, cookie);
      expect(read.data.letter.body).toBe('PUBLIC-SENTINEL');
      for (const field of ['senderVisibility', 'senderName', 'authorId', 'operatorReadable']) expect(read.data.letter).not.toHaveProperty(field);
    }
    for (const cookie of [attendee(2), operator()]) {
      const publicMail = await request('letters?mode=public', { cookie });
      expect(publicMail.data.letters).toHaveLength(1);
      const text = JSON.stringify(publicMail.data.letters);
      for (const value of ['실명0', 'FORGED-PUBLIC-SENDER', 'senderName', 'senderVisibility', 'authorId']) expect(text).not.toContain(value);
    }
  });

  it('lets only the author change sender visibility and never trusts a supplied display name', async () => {
    const created = await create({}); expect(created.status).toBe(201); const id = created.data.letter.id;
    const payload = { body: 'EDITED-PRIVATE', ornament: 'star', recipientId: memory.state!.participants[1].id, senderVisibility: 'named', senderName: 'FORGED-EDITED-NAME', authorId: memory.state!.participants[2].id };
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie: attendee(2), input: payload })).status).toBe(404);
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie: attendee(), input: payload })).status).toBe(200);
    expect((await get(id, attendee())).data.letter).toMatchObject({ senderVisibility: 'named', senderName: '실명0' });
    expect((await request(`letters/${id}`, { method: 'PATCH', cookie: attendee(), input: { ...payload, senderVisibility: 'anonymous' } })).status).toBe(200);
    const anonymous = await get(id, attendee());
    expect(anonymous.data.letter.senderVisibility).toBe('anonymous');
    expect(anonymous.data.letter).not.toHaveProperty('senderName');
    reveal(memory.state!, OPEN);
    const read = await get(id, attendee(1)); expect(read.data.letter.senderVisibility).toBe('anonymous');
    expect(read.data.letter).not.toHaveProperty('senderName');
    expect(JSON.stringify(read.data.letter)).not.toContain('FORGED-EDITED-NAME');
  });
});
