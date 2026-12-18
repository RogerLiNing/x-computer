/**
 * Minimal AES-256-GCM helpers for SSH server credentials at rest.
 * Key: SERVER_CREDENTIALS_KEY, or SESSION_SECRET / AUTH_SESSION_SECRET.
 * Production refuses plaintext storage when no key is configured.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const PREFIX = 'enc:v1:';

function resolveKeyMaterial(): string | undefined {
  const raw =
    process.env.SERVER_CREDENTIALS_KEY?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.AUTH_SESSION_SECRET?.trim();
  return raw || undefined;
}

function getKey(): Buffer | null {
  const raw = resolveKeyMaterial();
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  try {
    const asB64 = Buffer.from(raw, 'base64');
    if (asB64.length === 32) return asB64;
  } catch {
    /* fall through */
  }
  return createHash('sha256').update(raw).digest();
}

export function hasCredentialsKey(): boolean {
  return getKey() !== null;
}

/** Encrypt a credential for DB storage. In production without a key, throws. */
export function encryptCredential(plaintext: string | undefined | null): string | null {
  if (plaintext == null || plaintext === '') return null;
  const key = getKey();
  if (!key) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '缺少 SERVER_CREDENTIALS_KEY（或 SESSION_SECRET）：生产环境禁止明文存储服务器凭证',
      );
    }
    return plaintext;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

/** Decrypt a stored credential; legacy plaintext values pass through. */
export function decryptCredential(stored: string | undefined | null): string | undefined {
  if (stored == null || stored === '') return undefined;
  if (!stored.startsWith(PREFIX)) return stored;
  const key = getKey();
  if (!key) {
    throw new Error('无法解密服务器凭证：缺少 SERVER_CREDENTIALS_KEY（或 SESSION_SECRET）');
  }
  const buf = Buffer.from(stored.slice(PREFIX.length), 'base64url');
  if (buf.length < 28) throw new Error('服务器凭证密文格式无效');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
