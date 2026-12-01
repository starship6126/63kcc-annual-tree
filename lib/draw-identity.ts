import type { Ticket } from './types';

/** Real-name draw tickets are canonical; old local demos still have a display label. */
export function drawTicketName(ticket: Pick<Ticket, 'realName' | 'nickname'>): string {
  return ticket.realName?.trim() || ticket.nickname?.trim() || '이름 확인 필요';
}
