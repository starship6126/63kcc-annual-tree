import type { DrawEngineVersion } from './draw-rules';

export type Ornament = 'bauble' | 'star' | 'heart' | 'gift' | 'bell' | 'snow';
export type Phase = 'upcoming' | 'writing' | 'closed' | 'revealed' | 'expired';
export interface Person { id: string; name: string }
export interface Participant { id: string; realName: string; nickname: string; attendsParty: boolean }
export type SenderVisibility = 'anonymous' | 'named';
export interface Letter {
  id: string; body: string; ornament: Ornament; recipientId: string | null; recipientName?: string;
  createdAt: string; hidden?: boolean; senderVisibility?: SenderVisibility; senderName?: string;
  showRealNameOnTree?: boolean;
}
export interface Ticket {
  id: string; realName?: string; ornament: Ornament;
  /** Compatibility display field. New draw responses put the real name here too. */
  nickname: string;
}
export interface DrawFinish { ticketId: string; timeMs: number; rank: number }
export interface Draw {
  entrants: Ticket[]; winners: Ticket[]; drawnAt: string;
  // Older saved draws have only the three fields above and remain immutable results.
  seed?: string; engineVersion?: DrawEngineVersion; status?: 'running' | 'complete';
  completedAt?: string; finishes?: DrawFinish[];
}
export interface EventView {
  /** Monotonic storage version, used to reject older shared-cache snapshots. */
  revision?: number;
  writingOpen: boolean; readingOpen: boolean; inboxCount: number; passwordSetupRequired: boolean;
  phase: Phase; opensAt: string; closesAt: string; revealedAt: string | null; expiresAt: string | null;
  stats: { letters: number; participants: number; eligible: number };
  ornaments: { id: string; ornament: Ornament; nickname?: string; realName?: string; slot: number }[];
  me: Participant | null; isAdmin: boolean; draw: Draw | null;
}
