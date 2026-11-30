import { Play, SquareTerminal } from 'lucide-react';
import type { ChatConversationImport } from '@hive/contracts';
import { Button } from '@/ui';

/** "project · branch main · 120 of 340 messages" */
export function importDetails(meta: Pick<ChatConversationImport, 'projectPath' | 'gitBranch' | 'imported' | 'messageCount' | 'truncated'>): string {
  const count = meta.truncated || meta.imported < meta.messageCount ? `${meta.imported} z ${meta.messageCount} wiadomości (najnowsze)` : `${meta.imported} wiadomości`;
  return [meta.projectPath, meta.gitBranch ? `gałąź ${meta.gitBranch}` : null, count].filter(Boolean).join(' · ');
}

/**
 * PLQ-436: the composer place of a tab imported from Claude Code CLI. Until "Continue in Hive5"
 * the history is read-only; afterwards a short line says where the agent continues it.
 */
export function ImportedConversationBar({ meta, mine, busy, onContinue }: { meta: ChatConversationImport; mine: boolean; busy: boolean; onContinue: () => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm sm:flex-row sm:items-center">
      <SquareTerminal className="hidden size-5 shrink-0 text-muted sm:block" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">Rozmowa z Claude Code — tylko do podglądu</p>
        <p className="truncate text-muted" title={importDetails(meta)}>
          {importDetails(meta)}
        </p>
        <p className="mt-1 text-xs text-muted">
          {mine ? 'Agent wznowi tę sesję Claude Code na Twoim urządzeniu, w tym samym folderze, na Twoim limicie Claude.' : 'Kontynuować może osoba, która zaimportowała rozmowę.'}
        </p>
      </div>
      {mine && (
        <Button variant="primary" size="sm" icon={<Play className="size-4" />} loading={busy} onClick={onContinue} className="self-start sm:self-center">
          Kontynuuj w Hive5
        </Button>
      )}
    </div>
  );
}

/** above the composer of a continued import: where the conversation goes on */
export function ContinuedImportLine({ meta }: { meta: ChatConversationImport }) {
  return (
    <p className="mb-1.5 flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted">
      <SquareTerminal className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">Kontynuacja rozmowy z Claude Code na Twoim urządzeniu{meta.projectPath ? ` · ${meta.projectPath}` : ''}</span>
    </p>
  );
}
