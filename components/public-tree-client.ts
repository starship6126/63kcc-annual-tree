import type { EventView } from '../lib/types';
import { ApiError } from './api';

export const POLL_INTERVALS = { publicTree: 60_000, stageTree: 10_000, personal: 240_000, letters: 240_000, stageLetters: 30_000, admin: 60_000 } as const;
export const PUBLIC_TREE_HOLD_MS = 10_000;
export function publicPollAllowed(now: number, holdUntil: number, personalPending = 0): boolean { return personalPending === 0 && now >= holdUntil; }

export async function fetchPublicTree(): Promise<EventView> {
  // Browsers must revalidate; omit request directives that would bypass the shared CDN.
  const response = await fetch('/api/tree', { credentials: 'omit' });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.error || '트리 소식을 불러오지 못했어요.', response.status);
  return data as EventView;
}

export interface PublicReadStamp { generation: number; authority: number; sequence: number }
export function isCurrentPublicRead(started: PublicReadStamp, latest: { generation: number; authority: number; applied: number }): boolean {
  return started.generation === latest.generation && started.authority === latest.authority && started.sequence >= latest.applied;
}

export type PublicTreeUpdate = { kind: 'ignore' | 'confirm' } | { kind: 'merge'; view: EventView };
export function publicTreeUpdate(current: EventView | null, incoming: EventView, now: number, holdUntil: number): PublicTreeUpdate {
  if (!current || current.phase === 'expired' || now < holdUntil) return { kind: 'ignore' };
  if (typeof current.revision === 'number' && (typeof incoming.revision !== 'number' || incoming.revision < current.revision)) return { kind: 'ignore' };
  if (incoming.phase === 'expired' || incoming.readingOpen !== current.readingOpen || incoming.expiresAt !== current.expiresAt) return { kind: 'confirm' };
  let draw = incoming.draw;
  if (current.draw && draw && draw.drawnAt !== current.draw.drawnAt) return { kind: 'confirm' };
  if (current.draw && (!draw || (current.draw.status === 'complete' && draw.status !== 'complete'))) draw = current.draw;
  return { kind: 'merge', view: { ...incoming, draw, me: current.me, isAdmin: current.isAdmin, inboxCount: current.inboxCount, passwordSetupRequired: current.passwordSetupRequired } };
}
