import { isReadOnly, notifyReadOnly } from './access';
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

/** Requests a view-only demo session may make: reading, and signing out. The server enforces the same. */
function allowedForViewer(method: string, path: string): boolean {
  if (path === '/logout' || path === '/login' || path === '/me') return true;
  return method === 'GET' && !path.startsWith('/lookup/');
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  if (isReadOnly() && !allowedForViewer((rest.method ?? 'GET').toUpperCase(), path)) {
    notifyReadOnly();
    throw new ApiError('View-only demo: changes aren’t saved.', 403, 'read_only');
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...rest,
      headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(rest.headers ?? {}) },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    // The browser's own words for this ("Load failed") don't say what to do.
    throw new ApiError('Couldn’t reach the server. Check your connection and try again.', 0, 'offline');
  }
  if (res.status === 401 && path !== '/login') onUnauthorized();
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // Not JSON: e.g. Cloudflare's own error page when the server is overloaded.
    throw new ApiError(res.ok ? 'The server sent an unexpected reply. Please try again.' : `The server couldn’t do that just now (error ${res.status}). Please try again in a moment.`, res.status);
  }
  if (!res.ok) throw new ApiError(String(data.error ?? `Request failed (${res.status})`), res.status, data.code as string | undefined);
  return data as T;
}

// Bump IMG_VERSION to make every phone ignore images it cached under older rules. Version 1 was
// cached as "immutable for a week", which kept a deleted photo's images showing for a new photo.
// Images are now revalidated with ETags, so this should rarely need changing again.
const IMG_VERSION = 2;
export const imgUrl = (key: string) => `/api/img/${key.split('/').map(encodeURIComponent).join('/')}?v=${IMG_VERSION}`;
export const photoUrl = (photoId: number) => imgUrl(`photos/${photoId}/work.jpg`);
