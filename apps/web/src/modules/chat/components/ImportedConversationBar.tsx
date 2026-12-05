import { Play, SquareTerminal } from 'lucide-react';
import type { ChatConversationImport } from '@hive/contracts';
import { Button } from '@/ui';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/** "project · branch main · 120 of 340 messages" */
export function importDetails(meta: Pick<ChatConversationImport, 'projectPath' | 'gitBranch' | 'imported' | 'messageCount' | 'truncated'>): string {
  const count = meta.truncated || meta.imported < meta.messageCount ? tr('import.partial', { imported: meta.imported, total: meta.messageCount }) : tr('import.all', { count: meta.imported });
  return [meta.projectPath, meta.gitBranch ? tr('import.branch', { name: meta.gitBranch }) : null, count].filter(Boolean).join(' · ');
}

/**
 * PLQ-436: the composer place of a tab imported from Claude Code CLI. Until "Continue in Hive5"
 * the history is read-only; afterwards a short line says where the agent continues it.
 */
export function ImportedConversationBar({ meta, mine, busy, onContinue }: { meta: ChatConversationImport; mine: boolean; busy: boolean; onContinue: () => void }) {
  return (
    // docs/DESIGN.md: the quiet card of the conversation (D70), an inline bar in the composer's place, no tinted band
    <div className="card-quiet flex flex-col gap-3 px-3 py-2.5 text-sm sm:flex-row sm:items-center">
      <span className="card-quiet-icon max-sm:hidden" aria-hidden>
        <SquareTerminal />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">{tr('import.title')}</p>
        <p className="truncate text-muted" title={importDetails(meta)}>
          {importDetails(meta)}
        </p>
        <p className="mt-1 text-xs text-muted">{mine ? tr('import.mine') : tr('import.notMine')}</p>
      </div>
      {mine && (
        <Button variant="primary" size="sm" icon={<Play className="size-4" />} loading={busy} onClick={onContinue} className="self-start sm:self-center">
          {tr('import.continue')}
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
      <span className="truncate">
        {tr('import.continued')}
        {meta.projectPath ? ` · ${meta.projectPath}` : ''}
      </span>
    </p>
  );
}
