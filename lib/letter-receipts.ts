export type LetterReceipts = Record<string, { letterId: string; digest: string }>;

export function isLetterRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function validLetterReceipts(value: unknown): boolean {
  if (value === undefined) return true;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, receipt]) =>
    isLetterRequestId(key) && key === key.toLowerCase() && receipt !== null && typeof receipt === 'object'
    && typeof receipt.letterId === 'string' && receipt.letterId.trim().length > 0
    && typeof receipt.digest === 'string' && /^[a-f0-9]{64}$/.test(receipt.digest));
}
