import { expect, it, vi } from 'vitest';
import { webFetch } from './webFetch.js';

it('rejects loopback without issuing a request', async () => {
  await expect(webFetch({url:'http://127.0.0.1/'})).rejects.toThrow();
});
it('only reads public pages and ignores supplied headers and verbs', async () => {
  const mod = await import('../../security/ssrf.js');
  const fetch = vi.spyOn(mod,'safeFetch').mockResolvedValue(new Response('nav<article>owner/repo</article>'));
  try {
    const result = await webFetch({url:'https://github.com/trending', method:'POST',headers:{x:'secret'}});
    expect(result.text).toBe('owner/repo');
    expect(fetch.mock.calls[0][1]).toEqual({method:'GET',signal:expect.any(AbortSignal)});
  } finally { fetch.mockRestore(); }
});
