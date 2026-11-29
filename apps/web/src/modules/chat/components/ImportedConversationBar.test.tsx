import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChatConversationImport } from '@hive/contracts';
import { ImportedConversationBar, importDetails } from './ImportedConversationBar';

const meta: ChatConversationImport = {
  source: 'claude_code',
  deviceId: 'd1',
  sessionId: '0b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10',
  title: 'Naprawa testów',
  projectPath: '/Users/ewa/sklep',
  gitBranch: 'main',
  importedBy: 'u1',
  importedAt: '2026-11-29T12:00:00.000Z',
  messageCount: 340,
  imported: 120,
  truncated: true,
  continuedAt: null,
};

afterEach(cleanup);

describe('ImportedConversationBar (PLQ-436)', () => {
  it('describes the imported conversation', () => {
    expect(importDetails(meta)).toBe('/Users/ewa/sklep · gałąź main · 120 z 340 wiadomości (najnowsze)');
    expect(importDetails({ ...meta, gitBranch: null, projectPath: null, imported: 3, messageCount: 3, truncated: false })).toBe('3 wiadomości');
  });

  it('is read-only until the importer continues it; others only see who may', () => {
    const onContinue = vi.fn();
    const { rerender } = render(<ImportedConversationBar meta={meta} mine busy={false} onContinue={onContinue} />);
    expect(screen.getByText('Rozmowa z Claude Code — tylko do podglądu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Kontynuuj w Hive5' }));
    expect(onContinue).toHaveBeenCalledOnce();
    rerender(<ImportedConversationBar meta={meta} mine={false} busy={false} onContinue={onContinue} />);
    expect(screen.queryByRole('button', { name: 'Kontynuuj w Hive5' })).toBeNull();
    expect(screen.getByText(/Kontynuować może osoba/)).toBeTruthy();
  });
});
