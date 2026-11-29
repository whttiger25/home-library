// Shared household password -> signed, HTTP-only session cookie (90 days).
// Also signs short-lived image URLs that the Claude API fetches.

const enc = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

function b64url(buf: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sign(secret: string, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload));
  return b64url(sig);
}

export async function verify(secret: string, payload: string, signature: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(signature), enc.encode(payload));
  } catch {
    return false;
  }
}

export const SESSION_COOKIE = 'hl_session';
export const SESSION_DAYS = 90;

export async function makeSessionToken(secret: string, now = Date.now()): Promise<string> {
  const exp = now + SESSION_DAYS * 86_400_000;
  const payload = `v1.${exp}`;
  return `${payload}.${await sign(secret, payload)}`;
}

export async function checkSessionToken(secret: string, token: string | undefined, now = Date.now()): Promise<boolean> {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < now) return false;
  return verify(secret, `${parts[0]}.${parts[1]}`, parts[2]);
}

/** Constant-time comparison of two strings via their HMACs. */
export async function passwordMatches(secret: string, given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sign(secret, given), sign(secret, expected)]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Signed URL for an R2 object, valid for `ttlSeconds`, so Claude can fetch the image. */
export async function signedImageUrl(secret: string, baseUrl: string, key: string, ttlSeconds = 1800): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await sign(secret, `img.${key}.${exp}`);
  return `${baseUrl.replace(/\/$/, '')}/api/public-img/${encodeURIComponent(key)}?exp=${exp}&sig=${sig}`;
}

export async function checkImageSignature(secret: string, key: string, exp: string, sig: string): Promise<boolean> {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now() / 1000) return false;
  return verify(secret, `img.${key}.${e}`, sig);
}
