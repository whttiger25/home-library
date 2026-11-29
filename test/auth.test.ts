import { describe, expect, it } from 'vitest';
import { checkImageSignature, checkSessionToken, makeSessionToken, passwordMatches, signedImageUrl } from '../src/worker/auth';

const SECRET = 'test-secret';

describe('session tokens', () => {
  it('accepts a fresh token and rejects tampered or expired ones', async () => {
    const t = await makeSessionToken(SECRET);
    expect(await checkSessionToken(SECRET, t)).toBe(true);
    expect(await checkSessionToken('other-secret', t)).toBe(false);
    const [v, exp, sig] = t.split('.');
    expect(await checkSessionToken(SECRET, `${v}.${Number(exp) + 1000}.${sig}`)).toBe(false);
    const old = await makeSessionToken(SECRET, Date.now() - 100 * 86_400_000);
    expect(await checkSessionToken(SECRET, old)).toBe(false);
    expect(await checkSessionToken(SECRET, undefined)).toBe(false);
  });
});

describe('password check', () => {
  it('compares passwords', async () => {
    expect(await passwordMatches(SECRET, 'hunter2', 'hunter2')).toBe(true);
    expect(await passwordMatches(SECRET, 'hunter3', 'hunter2')).toBe(false);
  });
});

describe('signed image URLs', () => {
  it('round-trips and rejects other keys', async () => {
    const url = new URL(await signedImageUrl(SECRET, 'https://example.workers.dev', 'photos/1/crop-2.jpg'));
    const key = decodeURIComponent(url.pathname.replace('/api/public-img/', ''));
    expect(key).toBe('photos/1/crop-2.jpg');
    const exp = url.searchParams.get('exp')!;
    const sig = url.searchParams.get('sig')!;
    expect(await checkImageSignature(SECRET, key, exp, sig)).toBe(true);
    expect(await checkImageSignature(SECRET, 'photos/1/original.jpg', exp, sig)).toBe(false);
  });
});
