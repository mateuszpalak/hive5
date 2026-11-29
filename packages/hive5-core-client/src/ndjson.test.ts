import { describe, expect, it } from 'vitest';
import { defaultSocketPath, defaultStateDir } from './protocol.ts';
import { encodeLine, LineTooLongError, NdjsonDecoder } from './ndjson.ts';

describe('NdjsonDecoder', () => {
  it('splits lines across chunks and ignores blank lines / CR', () => {
    const d = new NdjsonDecoder();
    expect(d.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(d.pending).toBe(4);
    expect(d.push(':2}\r\n\n  \n{"c":3}\n')).toEqual(['{"b":2}', '{"c":3}']);
    expect(d.pending).toBe(0);
  });

  it('handles multi-byte UTF-8 split between chunks', () => {
    const d = new NdjsonDecoder();
    const bytes = Buffer.from(encodeLine({ text: 'zażółć gęślą jaźń' }), 'utf8');
    const out = [...d.push(bytes.subarray(0, 12)), ...d.push(bytes.subarray(12))];
    expect(JSON.parse(out[0]!)).toEqual({ text: 'zażółć gęślą jaźń' });
  });

  it('rejects lines over the limit and recovers afterwards', () => {
    const d = new NdjsonDecoder(16);
    expect(() => d.push('x'.repeat(10))).not.toThrow();
    expect(() => d.push('y'.repeat(10))).toThrow(LineTooLongError);
    expect(d.push('{"ok":1}\n')).toEqual(['{"ok":1}']);
  });
});

describe('default paths', () => {
  const base = { home: '/home/ala', username: 'ala' };

  it('prefers HIVE5_CORE_SOCKET', () => {
    expect(defaultSocketPath({ ...base, platform: 'linux', env: { HIVE5_CORE_SOCKET: '/tmp/x.sock' } })).toBe('/tmp/x.sock');
  });

  it('uses XDG_RUNTIME_DIR on linux, state dir otherwise', () => {
    expect(defaultSocketPath({ ...base, platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000' } })).toBe('/run/user/1000/hive5-core/hive5-core.sock');
    expect(defaultSocketPath({ ...base, platform: 'linux', env: {} })).toBe('/home/ala/.local/state/hive5-core/run/hive5-core.sock');
    expect(defaultSocketPath({ ...base, platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000', HIVE5_CORE_STATE_DIR: '/data/core' } })).toBe('/data/core/run/hive5-core.sock');
    expect(defaultSocketPath({ ...base, platform: 'darwin', env: {} })).toBe('/home/ala/Library/Application Support/hive5-core/run/hive5-core.sock');
  });

  it('uses a per-user named pipe on windows', () => {
    expect(defaultSocketPath({ ...base, platform: 'win32', env: {} })).toBe('\\\\.\\pipe\\hive5-core-ala');
    expect(defaultStateDir({ ...base, platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\ala\\AppData\\Local' } })).toBe('C:\\Users\\ala\\AppData\\Local\\hive5-core');
  });
});
