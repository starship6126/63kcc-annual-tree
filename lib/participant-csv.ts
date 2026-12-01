export interface ParticipantCsvRow {
  realName: string;
  nickname: string;
  passwordSet: boolean;
}

function cell(value: string): string {
  // CSV quoting protects syntax; a separate prefix prevents spreadsheet formulas.
  const text = /^\s*[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Explicit columns keep account secrets out of the organizer export. */
export function participantCsv(rows: readonly ParticipantCsvRow[]): string {
  const records = [
    ['순번', '실명', '닉네임', '비밀번호 설정 여부'],
    ...rows.map((row, index) => [String(index + 1), row.realName, row.nickname, row.passwordSet ? '설정됨' : '미설정']),
  ];
  return '\uFEFF' + records.map(record => record.map(cell).join(',')).join('\r\n') + '\r\n';
}
