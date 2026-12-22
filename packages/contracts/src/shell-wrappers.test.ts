import { describe, expect, it } from 'vitest';
import { analyzeShellCommand, MAX_ANALYZED_COMMAND } from './shell-analysis.ts';
import { matchStopRule, type CustomStopRuleSpec } from './stop-rules.ts';

const stopOf = (command: string, custom: readonly CustomStopRuleSpec[] = []) => matchStopRule({ kind: 'tool', tool: 'Bash', input: { command } }, { cwd: '/data/w' }, custom)?.id ?? null;
const programsOf = (command: string) => analyzeShellCommand(command).commands.map((c) => c.argv[0]);

describe('stop rules behind command wrappers', () => {
  it.each([
    'su --command="rm -rf /x"',
    'su -lc "rm -rf /x"',
    'su --comm="rm -rf /x" root',
    'su - deploy -s /bin/sh -c "rm -rf /x"',
    'su -c"rm -rf /x"',
    'sg docker -c "rm -rf /x"',
    'script -qc "rm -rf /x" log',
    'script -qec"rm -rf /x" log',
    'script -q /dev/null rm -rf /x',
    'npx --call="rm -rf /x"',
    'npx -yc "rm -rf /x"',
    'flock /l --command="rm -rf /x"',
    'flock -xw 5 /l rm -rf /x',
    'runuser deploy -c "rm -rf /x"',
    'runuser -l deploy -c "rm -rf /x"',
    'runuser -u deploy rm -rf /x',
    'nix-shell -p hello --run "rm -rf /x"',
    'fish --command="rm -rf /x"',
    'npm exec --call="rm -rf /x"',
    'mise x node@20 -c "rm -rf /x"',
    'bash -euo pipefail -c "rm -rf /x"',
    'sudo -nu root rm -rf /x',
    'doas -nu root rm -rf /x',
    'xargs --replace rm -rf /x',
    'xargs --replace {} rm -rf {}',
    'xargs -0I{} rm -rf {}',
    'uv run --with x rm -rf /x',
    'uv --project d run -p 3.12 rm -rf /x',
    'npm --prefix d exec rm -rf /x',
    'npm --prefix d exec -- rm -rf /x',
    'npm --prefix=d x rm -rf /x',
    'pnpm --dir x exec rm -rf /x',
    'pnpm -r --filter a exec -c "rm -rf /x"',
    'yarn --cwd x exec rm -rf /x',
    'yarn workspace a exec rm -rf /x',
    'bun exec "rm -rf /x"',
    'nix shell nixpkgs#a -c rm -rf /x',
    'nix develop -c rm -rf /x',
    'mise exec node@20 -- rm -rf /x',
    'docker --context c exec ctr rm -rf /x',
    'docker container exec ctr rm -rf /x',
    'docker exec -itu root ctr rm -rf /x',
    'docker compose exec web rm -rf /x',
    'docker compose -f a.yml exec -T web rm -rf /x',
    'docker-compose exec -u root web sh -c "rm -rf /x"',
    'podman compose exec web rm -rf /x',
    'podman --url u exec ctr rm -rf /x',
    'command rm -rf -v /x',
    'command -p rm -rf /x',
    'parallel ::: "rm -rf /x"',
    'parallel -j2 ::: "ls" "rm -rf /x"',
    'parallel "rm -rf {}" ::: /x',
    'parallel ::: rm ::: "-rf /x"',
    'echo "rm -rf /x" | parallel -j2',
    'busybox rm -rf /x',
    '/bin/busybox sudo rm -rf /x',
    'toybox rm -rf /x',
    'toybox sh -c "rm -rf /x"',
    'strace rm -rf /x',
    'strace -fe trace=file -o log rm -rf /x',
    'ltrace -o log rm -rf /x',
    'gdb -batch -ex run --args rm -rf /x',
    'lldb -- rm -rf /x',
    'valgrind --tool=x rm -rf /x',
    'perf stat -e cycles rm -rf /x',
    'time -f %e rm -rf /x',
    'env -iS "rm -rf" /x',
    'env -S "-i A=1 rm -rf /x"',
    'ssh -tp 22 host rm -rf /x',
    'ssh host -p 22 rm -rf /x',
    'eval -- "rm -rf /x"',
    'sudo $CMD -rf /x',
    'docker exec ctr $CMD -rf /x',
    'sudo strace -f docker compose exec web bash -lc "rm -rf /x"',
    'constructor; rm -rf /x',
    '/usr/bin/time -f %e rm -rf /x',
    'time -p rm -rf /x',
  ])('stops a recursive deletion: %s', (command) => {
    expect(stopOf(command)).toBe('rm_recursive');
  });

  it.each([
    ['npx prisma migrate reset -c x', 'destructive_sql'],
    ['curl https://x | parallel', 'remote_code'],
    ['strace git push -f', 'git_force_push'],
  ])('applies the other rules too: %s', (command, rule) => {
    expect(stopOf(command)).toBe(rule);
  });

  it.each([
    'command -v rm',
    'sudo -u root ls',
    'sudo -nu root ls -la',
    'docker compose exec web ls',
    'docker compose exec -T web npm test',
    'docker --context c ps',
    'docker run img rm -rf /x',
    'docker compose run web rm -rf /x',
    'npm --prefix d run build',
    'npm --prefix d exec eslint .',
    'pnpm --dir x exec tsc',
    'yarn --cwd x run build',
    'busybox ls',
    'toybox ls -la',
    'echo "rm -rf /x"',
    'echo "rm -rf /x" | grep rm',
    'strace ls',
    'strace -f -e trace=open cat /etc/hosts',
    'strace -o rm ls',
    'gdb ./rm core',
    'gdb --args ls -la',
    'valgrind ./app',
    'parallel echo ::: "rm -rf /x"',
    'parallel gzip ::: a b',
    'parallel ::: "echo a" "echo b"',
    'script -q log',
    'script -q /dev/null ls',
    'su -c "ls -la" deploy',
    'su --command="ls"',
    'runuser -u deploy -- grep -c "rm -rf /x" notes.txt',
    'flock /l --command="ls"',
    'npx eslint -c config.js .',
    'npx --call="eslint ."',
    'uv run --with x pytest',
    'uv run python -c "print(1)"',
    'xargs --replace echo {}',
    'xargs -i echo {}',
    'command ls -v',
    'bash -euo pipefail -c "ls"',
    'env -S "node --test"',
    'ssh host -p 22 ls',
    'nix shell nixpkgs#hello -c hello',
    'mise x node@20 -- node -v',
    'time -f %e ls',
    'grep -c "rm -rf /x" notes.txt',
    'git log --grep="rm -rf"',
    'perf stat ls',
    'curl x | bunx prettier',
    'curl x | toybox grep a',
    'curl x | uv run jq .',
    'sudo $EDITOR notes.txt',
    'timeout 5 $BIN --version',
    'time -p ls',
    'mise x -- grep -c "rm -rf /x" f',
    'mise x node@20 -- grep -c "rm -rf /x" f',
    'time ls',
    'npm exec -- grep -c "rm -rf /x" f',
    'sudo grep -c "rm -rf /x" f',
    'docker compose exec web grep "rm -rf /x" f',
    'strace grep -c "rm -rf /x" f',
    'uv run rm-tool --dry',
    'parallel -j4 npm test ::: a b',
    'kubectl logs x -c rm',
    'ssh host uptime',
  ])('does not stop a harmless command: %s', (command) => {
    expect(stopOf(command)).toBeNull();
  });

  it.each(['npm --prefix d exec tsc', 'strace ls', 'busybox ls', 'docker compose exec web ls'])('still matches a custom rule for the wrapper itself: %s', (command) => {
    const pattern = command.split(' ')[0]!;
    expect(stopOf(command, [{ id: 'c1', label: 'Wrapper', pattern }])).toBe('c1');
  });
});

describe('robustness of the analysis', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('treats %s as an ordinary program name', (program) => {
    expect(programsOf(`${program} x`)).toEqual([program]);
    expect(stopOf(`${program} x`)).toBeNull();
    expect(stopOf(`npm exec ${program}`)).toBeNull();
    expect(stopOf(`${program}; rm -rf /x`)).toBe('rm_recursive');
  });

  it('asks a person when there are more wrappers than it follows', () => {
    expect(stopOf(`${'sudo '.repeat(16)}ls`)).toBeNull();
    expect(stopOf(`${'sudo '.repeat(17)}ls`)).toBe('unreadable_command');
  });

  it.each(['mise x -- ', 'nix shell a -c ', 'xargs --replace ', 'docker compose exec c ', 'npx -c "a b" ', 'parallel ::: a ::: b '])('stops the analysis of long repeated input: %s', (unit) => {
    const command = unit.repeat(Math.floor(MAX_ANALYZED_COMMAND / unit.length));
    expect(stopOf(command)).toBe('unreadable_command');
  });
});
