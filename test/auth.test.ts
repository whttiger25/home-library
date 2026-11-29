import { describe, expect, it } from 'vitest';
import { checkImageSignature, checkSessionToken, makeSessionToken, passwordMatches, signedImageUrl, sign, viewerMayRequest } from '../src/worker/auth';

const SECRET = 'test-secret';

describe('session tokens', () => {
  it('accepts a fresh token and rejects tampered or expired ones', async () => {
    const t = await makeSessionToken(SECRET);
    expect(await checkSessionToken(SECRET, t)).toBe('full');
    expect(await checkSessionToken('other-secret', t)).toBe(null);
    const [v, role, exp, sig] = t.split('.');
    expect(await checkSessionToken(SECRET, `${v}.${role}.${Number(exp) + 1000}.${sig}`)).toBe(null);
    const old = await makeSessionToken(SECRET, Date.now() - 100 * 86_400_000);
    expect(await checkSessionToken(SECRET, old)).toBe(null);
    expect(await checkSessionToken(SECRET, undefined)).toBe(null);
  });

  it('carries the role, which cannot be upgraded by editing the cookie', async () => {
    const viewer = await makeSessionToken(SECRET, Date.now(), 'viewer');
    expect(await checkSessionToken(SECRET, viewer)).toBe('viewer');
    expect(await checkSessionToken(SECRET, viewer.replace('.viewer.', '.full.'))).toBe(null);
  });

  it('still accepts sessions from before roles existed, as full access', async () => {
    const exp = Date.now() + 86_400_000;
    const legacy = `v1.${exp}.${await sign(SECRET, `v1.${exp}`)}`;
    expect(await checkSessionToken(SECRET, legacy)).toBe('full');
  });
});

describe('view-only access', () => {
  it('allows reading only', () => {
    expect(viewerMayRequest('GET', '/api/catalog')).toBe(true);
    expect(viewerMayRequest('GET', '/api/img/photos/1/work.jpg')).toBe(true);
    expect(viewerMayRequest('GET', '/api/export.csv')).toBe(true);
    expect(viewerMayRequest('POST', '/api/logout')).toBe(true);
    for (const [m, path] of [['POST', '/api/photos'], ['POST', '/api/ask'], ['PATCH', '/api/books/1'], ['DELETE', '/api/photos/1'], ['PUT', '/api/settings'], ['POST', '/api/reorganize/propose'], ['POST', '/api/scan/parse']]) {
      expect(viewerMayRequest(m, path)).toBe(false);
    }
    expect(viewerMayRequest('GET', '/api/lookup/search')).toBe(false); // reaches outside services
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
