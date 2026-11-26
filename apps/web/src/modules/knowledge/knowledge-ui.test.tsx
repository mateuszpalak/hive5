import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Highlight, TagsInput } from './components';
import { scopeFromKey, scopeKey } from './DocEditorPage';
import { claudeCodeCommand, mcpJson } from './McpPage';

describe('scope keys', () => {
  it('round-trips', () => {
    for (const s of [{ kind: 'org' }, { kind: 'user' }, { kind: 'project', projectId: 'p1' }, { kind: 'agent', agentId: 'a1' }] as const) {
      expect(scopeFromKey(scopeKey(s))).toEqual(s);
    }
    expect(scopeKey({ kind: 'user', orgId: 'o', userId: 'u' })).toBe('user');
  });
});

describe('MCP config snippets', () => {
  it('builds the claude mcp add command', () => {
    const cmd = claudeCodeCommand('https://hive.example/mcp', 'hive_abc', null);
    expect(cmd).toContain('claude mcp add --transport http --scope user hive https://hive.example/mcp');
    expect(cmd).toContain('--header "Authorization: Bearer hive_abc"');
    expect(cmd).not.toContain('x-hive-org');
    expect(claudeCodeCommand('u', 't', 'org-1')).toContain('--header "x-hive-org: org-1"');
  });
  it('builds .mcp.json', () => {
    expect(JSON.parse(mcpJson('https://h/mcp', 'tok', 'o1'))).toEqual({
      mcpServers: { hive: { type: 'http', url: 'https://h/mcp', headers: { Authorization: 'Bearer tok', 'x-hive-org': 'o1' } } },
    });
  });
});

function TagsHarness() {
  const [tags, setTags] = useState<string[]>(['istniejący']);
  return (
    <>
      <TagsInput id="tags" value={tags} onChange={setTags} />
      <output data-testid="out">{tags.join('|')}</output>
    </>
  );
}

describe('TagsInput', () => {
  it('adds on Enter/comma and removes with Backspace', () => {
    render(<TagsHarness />);
    const input = document.getElementById('tags') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '#Nowy Tag' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('out').textContent).toBe('istniejący|nowy-tag');
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.getByTestId('out').textContent).toBe('istniejący');
    fireEvent.click(screen.getByLabelText('Usuń tag istniejący'));
    expect(screen.getByTestId('out').textContent).toBe('');
  });
});

describe('Highlight', () => {
  it('marks search hits', () => {
    const { container } = render(<Highlight text="Używamy **Postgres** jako kolejki" />);
    expect(container.querySelector('mark')?.textContent).toBe('Postgres');
    expect(container.textContent).toBe('Używamy Postgres jako kolejki');
  });
});
