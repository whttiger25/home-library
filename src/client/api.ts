// Thin fetch wrapper. A 401 anywhere sends the app back to the login screen.

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...rest,
    headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 401 && path !== '/login') onUnauthorized();
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) throw new ApiError(String(data.error ?? `Request failed (${res.status})`), res.status, data.code as string | undefined);
  return data as T;
}

export const imgUrl = (key: string) => `/api/img/${key.split('/').map(encodeURIComponent).join('/')}`;
export const photoUrl = (photoId: number) => imgUrl(`photos/${photoId}/work.jpg`);
