import { describe, expect, it } from 'vitest';
import { assertPublicHttpUrl, publicMcpAddress } from './ssrf.js';

describe('SSRF helpers', () => {
  it('rejects private and metadata addresses', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.0.1', '0.0.0.0']) {
      expect(publicMcpAddress(address)).toBe(false);
    }
    expect(publicMcpAddress('1.1.1.1')).toBe(true);
  });

  it('assertPublicHttpUrl blocks literal private IPs and credentials', async () => {
    await expect(assertPublicHttpUrl('http://127.0.0.1/')).rejects.toThrow(/内网|保留/);
    await expect(assertPublicHttpUrl('http://user:pass@1.1.1.1/')).rejects.toThrow(/账号密码/);
    await expect(assertPublicHttpUrl('ftp://1.1.1.1/')).rejects.toThrow(/HTTP/);
  });
});
