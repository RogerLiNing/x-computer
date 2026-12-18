/**
 * SSRF 防护：禁止用户可控 URL 指向私网、链路本地、云 metadata 等保留地址。
 * 与 mcp/httpTransport.publicMcpAddress 同源策略，供 http_request / hooks / skill.install 复用。
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** IPv4 公网地址判定（排除私网、环回、链路本地、CGNAT、benchmark、文档示例等）。 */
export function publicMcpAddress(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return a > 0 && a < 224 && ![10, 127].includes(a) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && b === 168) && !(a === 100 && b >= 64 && b <= 127) && !(a === 198 && (b === 18 || b === 19)) &&
    !(a === 192 && b === 0 && (c === 0 || c === 2)) && !(a === 192 && b === 88 && c === 99) && !(a === 198 && b === 51 && c === 100) && !(a === 203 && b === 0 && c === 113);
}

const BLOCKED_HOSTNAMES = /^(metadata\.google\.internal|metadata\.goog|instance-data)$/i;

/**
 * 校验用户提供的 HTTP(S) URL：无凭据、禁私网 IP、DNS 解析结果须全部为公网地址。
 */
export async function assertPublicHttpUrl(urlStr: string): Promise<URL> {
  let target: URL;
  try {
    target = new URL(urlStr);
  } catch {
    throw new Error('无效的 URL');
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new Error('仅允许 HTTP(S) 地址');
  }
  if (target.username || target.password) {
    throw new Error('URL 不能包含账号密码');
  }
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTNAMES.test(hostname)) {
    throw new Error('禁止访问元数据或保留主机名');
  }
  if (isIP(hostname)) {
    if (!publicMcpAddress(hostname)) {
      throw new Error('禁止访问内网或保留地址');
    }
    return target;
  }
  const rows = await lookup(hostname, { all: true, family: 4 });
  if (!rows.length || !rows.every((row) => publicMcpAddress(row.address))) {
    throw new Error('禁止访问内网或保留地址');
  }
  return target;
}

export type SafeFetchInit = RequestInit & { maxRedirects?: number };

/**
 * 带 SSRF 校验的 fetch：不自动跟随跳转，逐跳校验 Location，防止 redirect 进内网。
 */
export async function safeFetch(urlStr: string, init: SafeFetchInit = {}): Promise<Response> {
  const maxRedirects = init.maxRedirects ?? 5;
  const { maxRedirects: _ignored, redirect: _r, ...rest } = init;
  let current = urlStr;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicHttpUrl(current);
    const res = await fetch(current, { ...rest, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      current = new URL(loc, current).href;
      continue;
    }
    return res;
  }
  throw new Error('重定向次数过多');
}
