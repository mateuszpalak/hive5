import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { assertPublicUrl, guardedFetch, isPrivateAddress } from '../src/core/net-guard.ts';

const lookup = async (host: string) => ({ 'public.test': ['93.184.216.34'], 'evil.test': ['127.0.0.1'], 'ts.test': ['100.101.102.103'], 'v6.test': ['fd00::1'] })[host] ?? [];

describe('A2A outbound guard', () => {
  it('classifies addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.255',
      '::1',
      'fd12::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
      '::7f00:1',
      '2002:7f00:1::',
      '2001:0:1::1',
      '64:ff9b:1::a00:1',
      '::ffff:0:a00:1',
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111', '100.128.0.1']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('refuses private targets unless allowlisted', async () => {
    await expect(assertPublicUrl('http://public.test/x', { lookup })).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl('http://evil.test/x', { lookup })).rejects.toThrow(/private or local network/);
    await expect(assertPublicUrl('http://ts.test/x', { lookup })).rejects.toThrow(/private or local network/);
    await expect(assertPublicUrl('http://v6.test/x', { lookup })).rejects.toThrow(/private or local network/);
    await expect(assertPublicUrl('http://127.0.0.1:3560/api', { lookup })).rejects.toThrow(/private or local network/);
    await expect(assertPublicUrl('http://[::1]/', { lookup })).rejects.toThrow(/private or local network/);
    await expect(assertPublicUrl('file:///etc/passwd', { lookup })).rejects.toThrow(/http/);
    await expect(assertPublicUrl('http://ts.test/x', { lookup, allowedPrivateHosts: ['ts.test'] })).resolves.toBeInstanceOf(URL);
  });

  it('follows same-origin redirects only and limits response size', async () => {
    const calls: string[] = [];
    const base: typeof fetch = async (input) => {
      const u = String(input);
      calls.push(u);
      if (u.endsWith('/a')) return new Response(null, { status: 302, headers: { location: '/b' } });
      if (u.endsWith('/b')) return new Response('ok');
      if (u.endsWith('/out')) return new Response(null, { status: 307, headers: { location: 'http://evil.test/steal' } });
      if (u.endsWith('/big')) return new Response('x'.repeat(100));
      return new Response('?', { status: 404 });
    };
    const f = guardedFetch({ lookup, maxResponseBytes: 50 }, base);
    expect(await (await f('http://public.test/a')).text()).toBe('ok');
    expect(calls).toEqual(['http://public.test/a', 'http://public.test/b']);
    await expect(f('http://public.test/out')).rejects.toThrow(/another host/);
    await expect((await f('http://public.test/big')).text()).rejects.toThrow(/exceeds/);
    await expect(f('http://evil.test/')).rejects.toThrow(/private or local network/);
  });

  it('hands a redirect back to a caller that asked for it, without following it', async () => {
    const calls: string[] = [];
    const base: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(null, { status: 302, headers: { location: 'http://logs.test/file' } });
    };
    const res = await guardedFetch({ lookup }, base)('http://public.test/logs', { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://logs.test/file');
    expect(calls).toEqual(['http://public.test/logs']);
  });

  it('connects only to the address it validated when the DNS answer changes', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end('internal');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const answers = [['93.184.216.34'], ['127.0.0.1']];
      const rebinding = async () => answers.shift() ?? ['127.0.0.1'];
      await expect(guardedFetch({ lookup: rebinding })(`http://rebind.test:${port}/`)).rejects.toThrow(/private or local network/);
      expect(hits).toBe(0);

      const listed = guardedFetch({ lookup: async () => ['127.0.0.1'], allowedPrivateHosts: ['listed.test'] });
      const res = await listed(`http://listed.test:${port}/`, { method: 'POST', body: '{}', headers: new Headers({ 'x-a': '1' }) });
      expect(res).toBeInstanceOf(Response);
      expect(await res.text()).toBe('internal');
      expect(hits).toBe(1);
    } finally {
      server.close();
    }
  });
});
