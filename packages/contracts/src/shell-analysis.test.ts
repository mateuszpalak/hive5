import { describe, expect, it } from 'vitest';
import { analyzeShellCommand } from './shell-analysis.ts';

const commandsOf = (command: string) => analyzeShellCommand(command).commands.map((c) => c.argv.join(' '));

describe('command wrappers', () => {
  it.each([
    'doas -u root rm -rf x',
    'run0 --user root A=1 rm -rf x',
    'pkexec --user root rm -rf x',
    'setsid -f rm -rf x',
    'chronic -v rm -rf x',
    'unbuffer -p rm -rf x',
    'builtin rm -rf x',
    '/usr/bin/time -v rm -rf x',
    'nocorrect rm -rf x',
    'noglob rm -rf x',
    'nice --adjustment 5 rm -rf x',
    'ionice -c 3 -n 7 rm -rf x',
    'stdbuf -o L --error 0 rm -rf x',
    'caffeinate -i -t 60 rm -rf x',
    'timeout --signal KILL -k 5 10 rm -rf x',
    'gtimeout -s KILL 10 rm -rf x',
    'exec -a name rm -rf x',
    'runuser -u deploy -- rm -rf x',
    'chroot --userspec 0:0 /mnt rm -rf x',
    'env -u HOME -C /tmp --split-string="rm -rf" x',
    'parallel -j 4 rm -rf x ::: a b',
    'flock -w 5 /tmp/lock rm -rf x',
    'flock /tmp/lock -c "rm -rf x"',
    'pnpx --package rimraf rm -rf x',
    'bunx rm -rf x',
    'npx --call "rm -rf x"',
    'dotenv-cli -v A=1 -- rm -rf x',
    'poetry run rm -rf x',
    'pnpm dlx rm -rf x',
    'mise x -- rm -rf x',
    'nix shell rm -rf x',
    'doas stdbuf -o L flock /tmp/lock setsid rm -rf x',
  ])('replaces the wrapper with its command: %s', (command) => {
    expect(commandsOf(command)).toEqual(['rm -rf x']);
  });

  it.each([
    'su deploy -c "rm -rf x"',
    'script -q --command "rm -rf x" log',
    'ssh -p 22 host rm -rf x',
    'oc exec pod -- rm -rf x',
    'podman exec -u root ctr rm -rf x',
    'find . -execdir rm -rf x ;',
    "find . -okdir rm -rf x ';'",
    'busybox sh -c "rm -rf x"',
  ])('keeps the wrapper and also reports its command: %s', (command) => {
    const found = commandsOf(command);
    expect(found).toHaveLength(2);
    expect(found[0]).toBe('rm -rf x');
  });

  it('keeps the quoting of arguments passed to a nested command', () => {
    expect(analyzeShellCommand(`docker exec ctr rm -rf "a b" "it's"`).commands[0]!.argv).toEqual(['rm', '-rf', 'a b', "it's"]);
  });

  it('collects assignments and dotenv files from the wrapper', () => {
    expect(analyzeShellCommand('doas A=1 rm x').commands[0]!.env).toEqual({ A: '1' });
    expect(analyzeShellCommand('dotenv-cli -e .env -c prod -- rm x').commands[0]!.env).toEqual({ DOTENV_FILES: '.env,prod' });
  });

  it.each([
    ['command -V rm', []],
    ['xargs -n 1', ['echo']],
    ['docker run image rm -rf x', ['docker run image rm -rf x']],
    ['npm run rm', ['npm run rm']],
  ])('does not unwrap further than the wrapper runs: %s', (command, expected) => {
    expect(commandsOf(command)).toEqual(expected);
  });
});
