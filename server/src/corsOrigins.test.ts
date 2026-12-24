import { describe, expect, it } from 'vitest';
import { collectCorsOrigins, isAllowedCorsOrigin } from './corsOrigins.js';

describe('collectCorsOrigins', () => {
  it('includes FRONTEND_URL, FRONTEND_URLS, and config frontendUrl', () => {
    expect(collectCorsOrigins({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://x-computer.rogerlee.top/',
      FRONTEND_URLS: 'https://x-computer.itoolcloud.cn, https://alias.example',
    }, 'https://configured.example/')).toEqual([
      'https://x-computer.rogerlee.top',
      'https://configured.example',
      'https://x-computer.itoolcloud.cn',
      'https://alias.example',
    ]);
  });

  it('adds localhost origins outside production', () => {
    expect(collectCorsOrigins({ NODE_ENV: 'development' })).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
  });

  it('drops invalid configured origins', () => {
    expect(collectCorsOrigins({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://x-computer.rogerlee.top/app',
      FRONTEND_URLS: 'not-a-url, https://x-computer.itoolcloud.cn',
    })).toEqual(['https://x-computer.itoolcloud.cn']);
  });
});

describe('isAllowedCorsOrigin', () => {
  const allowed = new Set(['https://x-computer.rogerlee.top']);

  it('allows missing Origin and configured origins', () => {
    expect(isAllowedCorsOrigin(undefined, 'x-computer.rogerlee.top', allowed, 'production')).toBe(true);
    expect(isAllowedCorsOrigin('https://x-computer.rogerlee.top', 'x-computer.rogerlee.top', allowed, 'production')).toBe(true);
  });

  it('allows a configured origin even when the request Host is different', () => {
    expect(isAllowedCorsOrigin(
      'https://x-computer.rogerlee.top',
      'x-computer.itoolcloud.cn',
      allowed,
      'production',
    )).toBe(true);
  });

  it('allows a same-host production origin that is not the primary FRONTEND_URL', () => {
    expect(isAllowedCorsOrigin(
      'https://x-computer.itoolcloud.cn',
      'X-Computer.Itoolcloud.CN:443',
      allowed,
      'production',
    )).toBe(true);
  });

  it('rejects an http origin for the same production host', () => {
    expect(isAllowedCorsOrigin(
      'http://x-computer.itoolcloud.cn',
      'x-computer.itoolcloud.cn',
      allowed,
      'production',
    )).toBe(false);
  });

  it('rejects a foreign origin even when the API host is production', () => {
    expect(isAllowedCorsOrigin(
      'https://evil.example',
      'x-computer.itoolcloud.cn',
      allowed,
      'production',
    )).toBe(false);
  });

  it('rejects a non-origin URL', () => {
    expect(isAllowedCorsOrigin(
      'https://x-computer.rogerlee.top/path',
      'x-computer.rogerlee.top',
      allowed,
      'production',
    )).toBe(false);
  });
});
