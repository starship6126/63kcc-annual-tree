import type { Draw, Ornament, Ticket } from '../lib/types';

const kinds: Ornament[] = ['bauble', 'star', 'heart', 'gift', 'bell', 'snow'];
export const demoTickets: Ticket[] = ['겨울산책', '귤한조각', '반짝이는밤', '메리메리', '따뜻한차', '초록목도리', '눈오는날', '작은별', '산타의편지', '행복한쿠키', '달빛우체부', '포근한양말'].map((nickname, index) => ({ id: `demo-${index}`, nickname, ornament: kinds[index % kinds.length] }));
export const demoWinners = [demoTickets[3], demoTickets[8], demoTickets[1]];
export const demoDraw: Draw = { entrants: demoTickets, winners: demoWinners, drawnAt: 'demo' };
