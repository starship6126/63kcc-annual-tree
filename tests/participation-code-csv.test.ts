import { describe, expect, it } from 'vitest';
import { participationCodeCsv, type ParticipationCodeCsvRow } from '../lib/participation-code-csv';

const HEADER = '"순번","참여코드","상태","실명","닉네임","코드 등록일"\r\n';

describe('organizer participation-code CSV', () => {
  it('starts with a single UTF-8 BOM and the six requested headers, even with no records', () => {
    expect(participationCodeCsv([])).toBe('\uFEFF' + HEADER);
    expect(new TextEncoder().encode(participationCodeCsv([])).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
  });

  it('numbers rows from one, localizes status and preserves Korean, commas, quotes and line breaks', () => {
    const rows: ParticipationCodeCsvRow[] = [
      { code: 'AB2CD', used: true, realName: '김,겨울', nickname: '별"빛\n눈', createdAt: '2026-12-19T10:00:00.000Z' },
      { code: 'EF3GH', used: false, realName: '이봄', nickname: '두\r\n줄', createdAt: null },
    ];
    const csv = participationCodeCsv(rows);
    expect(csv).toBe('\uFEFF' + HEADER + '"1","AB2CD","사용 완료","김,겨울","별""빛\n눈","2026-12-19T10:00:00.000Z"\r\n' + '"2","EF3GH","미사용","이봄","두\r\n줄",""\r\n');
  });

  it('keeps unrecoverable legacy codes and unknown code-registration fields blank', () => {
    const row = { id: 'not-a-code', code: null, used: true, realName: null, nickname: undefined, createdAt: null, registeredAt: '2026-12-01T00:00:00Z', legacy: true };
    expect(participationCodeCsv([row])).toBe('\uFEFF' + HEADER + '"1","","사용 완료","","",""\r\n');
    expect(participationCodeCsv([{ used: false }])).toBe('\uFEFF' + HEADER + '"1","","미사용","","",""\r\n');
  });

  it.each(['=1+2', '+SUM(A1)', '-1+2', '@SUM(A1)', '\tformula', '\rformula', '   =SUM(A1)', ' \tcommand', '\n\u00a0@SUM(A1)', '\uFEFF+1'])('neutralizes a spreadsheet formula prefix in every supplied column: %j', value => {
    const csv = participationCodeCsv([{ code: value, used: true, realName: value, nickname: value, createdAt: value }]);
    const escaped = value.replace(/"/g, '""');
    expect(csv).toBe('\uFEFF' + HEADER + `"1","'${escaped}","사용 완료","'${escaped}","'${escaped}","'${escaped}"\r\n`);
  });

  it.each(['겨울=별', '별 + 눈', '1+1', "'=already-safe", '  평범한 이름'])('leaves non-formula text intact: %j', value => {
    expect(participationCodeCsv([{ used: false, nickname: value }])).toBe('\uFEFF' + HEADER + `"1","","미사용","","${value}",""\r\n`);
  });

  it('does not mutate a frozen inventory or reorder its records', () => {
    const rows = Object.freeze([
      Object.freeze({ code: 'JK4LM', used: true, realName: '=위험', nickname: '먼저', createdAt: '2026-12-19T10:10:00Z' }),
      Object.freeze({ code: 'NP5QR', used: false, nickname: '나중' }),
    ]);
    const original = structuredClone(rows);
    participationCodeCsv(rows);
    expect(rows).toEqual(original);
  });
});
