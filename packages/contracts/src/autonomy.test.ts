import { describe, expect, it } from 'vitest';
import { autoLevelAllows, autonomyLabel, autonomyLevelsFor, resolveAutonomy, shellStaysInWorkspace, type AutonomySetting } from './autonomy.ts';
import { decideToolPermission, type PermissionStopCheck } from './permission-rules.ts';

const env = { cwd: '/work/run-1' };
const bash = (command: string) => ({ kind: 'tool' as const, tool: 'Bash', input: { command } });
const setting = (s: Partial<AutonomySetting> & Pick<AutonomySetting, 'scope' | 'scopeId' | 'level'>) => ({ id: `${s.scope}:${s.scopeId}:${s.userId ?? '*'}`, userId: null, ...s });

describe('resolveAutonomy', () => {
  const place = { org: 'o', project: 'p', agent: 'a', channel: 'c', run: 'r' };
  it('defaults to Ask', () => {
    expect(resolveAutonomy([], { userId: 'u', place, trusted: true })).toEqual({ level: 'ask', reason: 'default', source: null });
  });
  it('the narrowest scope wins; the person’s own value beats the admin’s at the same scope', () => {
    const settings = [
      setting({ scope: 'org', scopeId: 'o', level: 'auto' }),
      setting({ scope: 'project', scopeId: 'p', level: 'full' }),
      setting({ scope: 'agent', scopeId: 'a', level: 'ask', userId: 'u' }),
    ];
    expect(resolveAutonomy(settings, { userId: 'u', place, trusted: true })).toMatchObject({ level: 'ask', source: { scope: 'agent', forEveryone: false } });
    expect(resolveAutonomy(settings, { userId: 'other', place, trusted: true })).toMatchObject({ level: 'full', source: { scope: 'project', forEveryone: true } });
    const both = [setting({ scope: 'channel', scopeId: 'c', level: 'full' }), setting({ scope: 'channel', scopeId: 'c', level: 'auto', userId: 'u' })];
    expect(resolveAutonomy(both, { userId: 'u', place, trusted: true }).level).toBe('auto');
    // other people's own values never count
    expect(resolveAutonomy([setting({ scope: 'run', scopeId: 'r', level: 'full', userId: 'x' })], { userId: 'u', place, trusted: true }).level).toBe('ask');
  });
  it('never honours an org-wide Full', () => {
    expect(resolveAutonomy([setting({ scope: 'org', scopeId: 'o', level: 'full' })], { userId: 'u', place, trusted: true }).level).toBe('auto');
    expect(autonomyLevelsFor('org')).toEqual(['ask', 'auto']);
  });
  it('untrusted runs: Ask unless an admin set the automation’s level', () => {
    const settings = [setting({ scope: 'agent', scopeId: 'a', level: 'full', userId: 'u' }), setting({ scope: 'run', scopeId: 'r', level: 'full' })];
    expect(resolveAutonomy(settings, { userId: 'u', place, trusted: false })).toEqual({ level: 'ask', reason: 'untrusted', source: null });
    const auto = [...settings, setting({ scope: 'automation', scopeId: 'm', level: 'auto' })];
    expect(resolveAutonomy(auto, { userId: 'u', place: { ...place, automation: 'm' }, trusted: false })).toMatchObject({ level: 'auto', source: { scope: 'automation' } });
  });
  it('labels say where the level comes from', () => {
    expect(autonomyLabel(resolveAutonomy([{ ...setting({ scope: 'project', scopeId: 'p', level: 'auto' }), scopeName: 'Hive5' }], { userId: 'u', place, trusted: true }))).toBe(
      'Auto · from project Hive5',
    );
    expect(autonomyLabel(resolveAutonomy([{ ...setting({ scope: 'channel', scopeId: 'c', level: 'full' }), scopeName: 'ops' }], { userId: 'u', place, trusted: true }))).toBe(
      'Full · from channel #ops',
    );
  });
});

describe('what Auto allows', () => {
  it('low-risk commands inside the workspace', () => {
    for (const cmd of ['npm test', 'npm run lint && npm test', 'git status', 'ls src', 'cat /work/run-1/README.md', 'npm test > /dev/null']) expect(autoLevelAllows(bash(cmd), env), cmd).toBe(true);
  });
  it('asks for deleting, hidden code, network and paths outside', () => {
    for (const cmd of [
      'rm a.txt',
      'npm test; rm -r x',
      'mv a b',
      'git reset HEAD~1',
      'git checkout -- .',
      'find . -delete',
      'bash -c "ls"',
      'node -e "1"',
      'echo $(id)',
      'cat ~/.ssh/config',
      'cat ../x',
      'cat /etc/hosts',
      'curl https://a.example',
      'npm publish',
    ])
      expect(autoLevelAllows(bash(cmd), env), cmd).toBe(false);
    expect(autoLevelAllows({ kind: 'tool', tool: 'WebFetch', input: { url: 'https://docs.example.com' } }, env)).toBe(false);
    expect(autoLevelAllows({ kind: 'tool', tool: 'mcp__github__create_issue', input: {} }, env)).toBe(false);
    expect(autoLevelAllows({ kind: 'tool', tool: 'Edit', input: { file_path: 'src/a.ts' } }, env)).toBe(true);
  });
  it('shellStaysInWorkspace', () => {
    expect(shellStaysInWorkspace('cat /work/run-1/a', env)).toBe(true);
    expect(shellStaysInWorkspace('cat /work/run-10/a', env)).toBe(false);
    expect(shellStaysInWorkspace('cat /work/run-1/a', { cwd: null })).toBe(false);
  });
});

describe('decideToolPermission with a level', () => {
  it('stops always win, then rules, then the level', () => {
    expect(decideToolPermission(bash('git push --force origin main'), [], env, { autonomy: 'full' })).toMatchObject({ action: 'ask', reason: 'stop' });
    expect(decideToolPermission(bash('sudo ls'), [], env, { autonomy: 'full' })).toMatchObject({ action: 'ask', reason: 'stop' });
    expect(decideToolPermission({ kind: 'request', tool: null, input: {} }, [], env, { autonomy: 'full' })).toMatchObject({ action: 'ask', reason: 'stop' });
    expect(decideToolPermission({ kind: 'tool', tool: 'Write', input: { file_path: '/etc/x' } }, [], env, { autonomy: 'full' })).toMatchObject({ action: 'ask', reason: 'stop' });
    expect(decideToolPermission(bash('rm a.txt'), [], env, { autonomy: 'full' })).toEqual({ action: 'allow', via: 'autonomy', level: 'full' });
    expect(decideToolPermission(bash('rm a.txt'), [], env, { autonomy: 'auto' })).toEqual({ action: 'ask', reason: 'no_rule' });
    expect(decideToolPermission(bash('npm test'), [{ kind: 'bash_exact', pattern: 'npm test' }], env, { autonomy: 'auto' })).toMatchObject({ action: 'allow', via: 'rule' });
    expect(decideToolPermission(bash('npm test'), [], env)).toEqual({ action: 'ask', reason: 'no_rule' });
  });
  it('extra stops (PLQ-434) beat every level', () => {
    const noNpm: PermissionStopCheck = (call) => (call.tool === 'Bash' ? 'blocked' : null);
    expect(decideToolPermission(bash('npm test'), [], env, { autonomy: 'full', stops: [noNpm] })).toEqual({ action: 'ask', reason: 'stop', stop: 'blocked' });
  });
});
