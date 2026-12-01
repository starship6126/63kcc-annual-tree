'use client';

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message); this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.error || '잠시 연결이 어려워요. 다시 시도해주세요.', response.status);
  return data as T;
}
