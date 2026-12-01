import { describe, expect, it } from 'vitest';
import { participantCsv } from '../lib/participant-csv';

describe('organizer participant CSV', () => {
  it('exports only account names and whether a password exists, with a UTF-8 BOM', () => {
    const csv = participantCsv([{ realName: '김참여', nickname: '겨울별', passwordSet: true, passwordHash: 'HASH-SECRET', sessionToken: 'TOKEN-SECRET' } as Parameters<typeof participantCsv>[0][number], { realName: '이기존', nickname: '눈꽃', passwordSet: false }]);
    expect(csv).toBe('\uFEFF"순번","실명","닉네임","비밀번호 설정 여부"\r\n"1","김참여","겨울별","설정됨"\r\n"2","이기존","눈꽃","미설정"\r\n');
    expect(csv).not.toContain('HASH-SECRET'); expect(csv).not.toContain('TOKEN-SECRET');
  });

  it('escapes quotes, commas and newlines and neutralizes spreadsheet formulas', () => {
    const csv = participantCsv([{ realName: '=1+1', nickname: '"겨울,별"\n다음줄', passwordSet: false }, { realName: '  +SUM(A1)', nickname: '@lookup', passwordSet: true }]);
    expect(csv).toContain('"\'=1+1"'); expect(csv).toContain('"\'  +SUM(A1)"'); expect(csv).toContain('"\'@lookup"');
    expect(csv).toContain('"""겨울,별""\n다음줄"');
  });

  it('keeps a usable header when no members have joined', () => {
    expect(participantCsv([])).toBe('\uFEFF"순번","실명","닉네임","비밀번호 설정 여부"\r\n');
  });
});
