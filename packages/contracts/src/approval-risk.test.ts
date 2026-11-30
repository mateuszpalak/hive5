import { describe, expect, it } from 'vitest';
import { approvalRisk, riskFromRef, riskToRef } from './approval-risk.ts';

const bash = (command: string) => approvalRisk({ kind: 'tool', tool: 'Bash', input: { command } });

describe('approvalRisk', () => {
  it('reads shell commands', () => {
    expect(bash('ls -la')).toEqual({ level: 'low', traits: [] });
    expect(bash('rm -rf dist')).toEqual({ level: 'high', traits: ['irreversible'] });
    expect(bash('git push --force origin feature')).toEqual({ level: 'high', traits: ['irreversible', 'external'] });
    expect(bash('git push origin main').traits).toEqual(['production', 'external']);
    expect(bash('curl https://example.com/api')).toEqual({ level: 'medium', traits: ['external'] });
    expect(bash('terraform apply -auto-approve').traits).toEqual(['production', 'cost']);
    expect(bash('psql -c "DELETE FROM users"').traits).toContain('irreversible');
  });

  it('reads file paths of writes and edits', () => {
    expect(approvalRisk({ kind: 'tool', tool: 'Edit', input: { file_path: 'src/app.ts' } }).level).toBe('low');
    expect(approvalRisk({ kind: 'tool', tool: 'Edit', input: { file_path: '.github/workflows/deploy.yml' } }).traits).toEqual(['production']);
    expect(approvalRisk({ kind: 'tool', tool: 'Write', input: { file_path: '/repo/.env' } }).traits).toEqual(['production', 'irreversible']);
  });

  it('treats web access and integrations as leaving the company', () => {
    expect(approvalRisk({ kind: 'tool', tool: 'WebFetch', input: { url: 'https://x.dev' } }).traits).toEqual(['external']);
    expect(approvalRisk({ kind: 'tool', tool: 'mcp__github__create_pr', input: { title: 'x' } }).traits).toEqual(['external']);
    expect(approvalRisk({ kind: 'tool', tool: 'mcp__github__list_issues', input: {} }).traits).toEqual([]);
    expect(approvalRisk({ kind: 'tool', tool: 'mcp__linear__delete_issue', input: {} })).toEqual({ level: 'high', traits: ['irreversible', 'external'] });
    expect(approvalRisk({ kind: 'tool', tool: 'mcp__hive__create_task', input: { title: 'Write tests' } }).traits).toEqual([]);
    expect(approvalRisk({ kind: 'tool', tool: 'mcp__billing__create_invoice', input: {} }).traits).toEqual(['external', 'cost']);
  });

  it('spots personal data in any arguments', () => {
    expect(approvalRisk({ kind: 'tool', tool: 'mcp__hive__post_message', input: { body: 'Write to jan.kowalski@firma.example' } }).traits).toEqual(['personal_data']);
    expect(approvalRisk({ kind: 'tool', tool: 'Write', input: { file_path: 'a.csv', content: 'Jan;90010112345' } }).traits).toEqual(['personal_data']);
    expect(approvalRisk({ kind: 'tool', tool: 'Write', input: { file_path: 'a.txt', content: 'tel. 601 234 567' } }).traits).toEqual(['personal_data']);
  });

  it('reads the text of request_approval', () => {
    expect(approvalRisk({ kind: 'request', tool: null, input: null, title: 'Can I deploy to production?' }).level).toBe('high');
    expect(approvalRisk({ kind: 'request', tool: null, input: null, title: 'I will send the offer to the client', detail: 'License cost 200 PLN' }).traits).toEqual(['external', 'cost']);
    expect(approvalRisk({ kind: 'request', tool: null, input: null, title: 'Which headline variant should I pick?' })).toEqual({ level: 'low', traits: [] });
    expect(approvalRisk({ kind: 'request', tool: null, input: null, title: 'Send an e-mail?', detail: 'To: anna.nowak@klient.example' }).traits).toEqual(['external', 'personal_data']);
  });

  it('round-trips through a string map (dashboard ref)', () => {
    const r = bash('git push --force');
    expect(riskFromRef(riskToRef(r))).toEqual(r);
    expect(riskFromRef({})).toBeNull();
  });
});
