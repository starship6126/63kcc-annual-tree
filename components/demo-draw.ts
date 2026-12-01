import type { Draw, Ornament, Ticket } from '../lib/types';

const kinds: Ornament[] = ['bauble', 'star', 'heart', 'gift', 'bell', 'snow'];
export const demoTickets: Ticket[] = ['김다은', '이서준', '박지우', '최하린', '정유진', '강민준', '조수빈', '윤도현', '장서연', '임지훈', '한예린', '오시우'].map((realName, index) => ({ id: `demo-${index}`, realName, nickname: realName, ornament: kinds[index % kinds.length] }));
export const demoDraw: Draw = { entrants: demoTickets, winners: [], drawnAt: 'demo', seed: 'kcc-annual-demo-race-v1', engineVersion: 1, status: 'running' };
