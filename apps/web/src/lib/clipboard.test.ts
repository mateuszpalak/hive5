import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from './clipboard';

const SECRET = 'hive_rpt_secret';

function withClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

function withExecCommand(run: () => boolean) {
  const exec = vi.fn(run);
  Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
  return exec;
}

function fireCopy(clipboardData: { setData: (type: string, text: string) => void } | null): Event {
  const event = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData });
  document.dispatchEvent(event);
  return event;
}

beforeEach(() => withClipboard(undefined));
afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
  vi.restoreAllMocks();
});

describe('copyText', () => {
  it('writes through the clipboard API and leaves the fallback alone', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    withClipboard({ writeText });
    const exec = withExecCommand(() => true);
    expect(await copyText('hello')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
    expect(exec).not.toHaveBeenCalled();
  });

  it.each([
    ['is missing (plain http)', undefined],
    ['refuses', { writeText: () => Promise.reject(new Error('NotAllowedError')) }],
  ])('falls back to the copy event when the clipboard API %s', async (_name, clipboard) => {
    withClipboard(clipboard);
    const setData = vi.fn();
    let prevented = false;
    withExecCommand(() => {
      prevented = fireCopy({ setData }).defaultPrevented;
      return true;
    });
    expect(await copyText('hello')).toBe(true);
    expect(setData).toHaveBeenCalledWith('text/plain', 'hello');
    expect(prevented).toBe(true);
  });

  it('removes its copy listener, so a later copy by the user is untouched', async () => {
    withExecCommand(() => (fireCopy({ setData: vi.fn() }), true));
    await copyText('hello');
    const setData = vi.fn();
    expect(fireCopy({ setData }).defaultPrevented).toBe(false);
    expect(setData).not.toHaveBeenCalled();
  });

  it.each([
    ['is missing', null],
    ['returns false', () => false],
    ['fires no copy event', () => true],
    [
      'throws',
      () => {
        throw new Error('blocked');
      },
    ],
  ])('resolves to false without logging the text when the fallback %s', async (_name, run) => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    if (run) withExecCommand(run);
    expect(await copyText(SECRET)).toBe(false);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
