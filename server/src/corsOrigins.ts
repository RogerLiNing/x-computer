/** Collect configured browser origins and decide whether a request Origin may call the API. */

function normalizeOrigin(value: string): string | undefined {
  try {
    const trimmed = value.trim().replace(/\/$/, '');
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (parsed.origin !== trimmed) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/:443$/, '').replace(/:80$/, '');
}

export function collectCorsOrigins(
  env: Record<string, string | undefined> = process.env,
  frontendUrl?: string,
): string[] {
  const extras = (env.FRONTEND_URLS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const origins = [
    env.FRONTEND_URL,
    frontendUrl,
    ...extras,
    env.NODE_ENV === 'production' ? undefined : 'http://localhost:3000',
    env.NODE_ENV === 'production' ? undefined : 'http://127.0.0.1:3000',
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(normalizeOrigin)
    .filter((value): value is string => typeof value === 'string');
  return [...new Set(origins)];
}

export function isAllowedCorsOrigin(
  origin: string | undefined,
  host: string | undefined,
  allowedOrigins: ReadonlySet<string>,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  if (!origin) return true;
  const normalized = origin.replace(/\/$/, '');
  try {
    const parsed = new URL(normalized);
    if (parsed.origin !== normalized) return false;
    if (allowedOrigins.has(normalized)) return true;
    if (host && parsed.host === normalizeHost(host)) {
      if (nodeEnv === 'production' && parsed.protocol !== 'https:') return false;
      return true;
    }
    if (allowedOrigins.size === 0) return nodeEnv !== 'production';
    return false;
  } catch {
    return false;
  }
}
