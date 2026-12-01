export interface ParticipationCodeCsvRow {
  code?: string | null;
  used: boolean;
  realName?: string | null;
  nickname?: string | null;
  createdAt?: string | null;
}

function cell(value: string | null | undefined): string {
  let text = value ?? '';
  // Quoting CSV syntax does not stop spreadsheet formulas from executing.
  if (/^\s*[=+\-@\t\r]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Organizer-only export of code issuance dates, never account registration dates. */
export function participationCodeCsv(rows: readonly ParticipationCodeCsvRow[]): string {
  const header = ['순번', '참여코드', '상태', '실명', '닉네임', '코드 등록일'];
  const records = rows.map((row, index) => [String(index + 1), row.code, row.used ? '사용 완료' : '미사용', row.realName, row.nickname, row.createdAt]);
  return '\uFEFF' + [header, ...records].map(record => record.map(cell).join(',')).join('\r\n') + '\r\n';
}
