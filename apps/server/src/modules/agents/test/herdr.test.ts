import { createServer, type Server } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHerdrRuntime, herdrEnabled, HerdrRpcError, mapHerdrStatus } from '../runtimes/herdr.ts';

/** A fake hc core speaking line-delimited JSON-RPC on a unix socket. */
let dir: string;
let server: Server;
const calls: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hive-hc-'));
  server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const req = JSON.parse(buf.slice(0, nl)) as { id: number; method: string; params: Record<string, unknown> };
        buf = buf.slice(nl + 1);
        calls.push(req.method);
        const reply = (result: unknown) => sock.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, result })}\n`);
        switch (req.method) {
          case 'hello':
            reply({ generation: 1, features: [], framed: false });
            break;
          case 'server.status':
            reply({ version: '0.1.22' });
            break;
          case 'terminal.run':
            reply({ address: 't7', argv: req.params['argv'] });
            break;
          case 'terminal.wait':
            reply({ ended: true, reason: 'status', status: 'blocked', exit_code: null });
            break;
          case 'terminal.read':
            reply({ text: 'Czy mogę edytować plik? [y/n]', complete: true, how: 'screen' });
            break;
          case 'terminal.kill':
            sock.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'no terminal t9', data: { kind: 'not_found' } } })}\n`);
            break;
          default:
            reply({});
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(join(dir, 'hc.sock'), r));
});

afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('herdr-core runtime (experimental)', () => {
  it('is off by default and maps status words', () => {
    expect(herdrEnabled({})).toBe(false);
    expect(herdrEnabled({ HIVE_EXPERIMENTAL_HERDR: '1' })).toBe(true);
    expect(mapHerdrStatus('working')).toBe('working');
    expect(mapHerdrStatus('blocked')).toBe('blocked');
    expect(mapHerdrStatus('done')).toBe('done');
    expect(mapHerdrStatus(null)).toBe('idle');
    expect(mapHerdrStatus('working', true, 1)).toBe('error');
    expect(mapHerdrStatus(null, true, 0)).toBe('exited');
  });

  it('runs a program in a terminal over JSON-RPC', async () => {
    const rt = createHerdrRuntime({ socketPath: join(dir, 'hc.sock') });
    expect(rt).toMatchObject({ kind: 'terminal', experimental: true });
    expect(await rt.available()).toBe(true);
    const t = await rt.start({ argv: ['claude'], cwd: '/tmp' });
    expect(t.id).toBe('t7');
    expect(await rt.wait(t)).toEqual({ status: 'blocked', ended: true, exitCode: null });
    expect(await rt.read(t)).toContain('[y/n]');
    await expect(rt.kill({ id: 't9' })).rejects.toBeInstanceOf(HerdrRpcError);
    expect(calls[0]).toBe('hello');
    await rt.close();
  });
});
