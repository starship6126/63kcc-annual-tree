import type { Draw, Ornament, Ticket } from '../lib/types';

const kinds: Ornament[] = ['bauble', 'star', 'heart', 'gift', 'bell', 'snow'];
export const demoTickets: Ticket[] = ['겨울우체부', '달빛산책길', '초록목도리', '포근한양말', '소복한눈꽃', '반짝이는밤', '향긋한홍차', '작은선물함', '따뜻한인사', '노란별사탕', '하얀겨울밤', '다정한산타'].map((nickname, index) => ({ id: `demo-${index}`, nickname, ornament: kinds[index % kinds.length] }));
export const demoDraw: Draw = { entrants: demoTickets, winners: [], drawnAt: 'demo', seed: 'kcc-annual-demo-race-v1', engineVersion: 1, status: 'running' };
