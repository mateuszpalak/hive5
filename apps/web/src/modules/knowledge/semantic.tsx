import { Sparkles, Type } from 'lucide-react';
import type { SearchRetriever } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { Badge, Select, Tabs, cn, type ControlSize } from '@/ui';
import type { EmbedderPhase, SearchMode, SemanticFallback, SemanticStatus } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

export const MODE_LABEL: Readonly<Record<SearchMode, string>> = lazyRecord(['hybrid', 'fulltext', 'semantic'], (k) => t(`mode.${k}`));

export const MODE_HINT: Readonly<Record<SearchMode, string>> = lazyRecord(['hybrid', 'fulltext', 'semantic'], (k) => t(`mode.${k}.hint`));

export const FALLBACK_TEXT: Readonly<Record<SemanticFallback, string>> = lazyRecord(['server-disabled', 'org-disabled', 'not-ready'], (k) => t(`fallback.${k}`));

export const PHASE_LABEL: Readonly<Record<EmbedderPhase, string>> = lazyRecord(['disabled', 'idle', 'loading', 'ready', 'error'], (k) => t(`phase.${k}`));

const SEARCH_MODES: SearchMode[] = ['hybrid', 'fulltext', 'semantic'];

export function parseMode(v: string | undefined): SearchMode | undefined {
  return SEARCH_MODES.includes(v as SearchMode) ? (v as SearchMode) : undefined;
}

export function indexProgress(s: Pick<SemanticStatus, 'indexed' | 'total'>): number {
  if (s.total <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((s.indexed / s.total) * 100)));
}

export function SearchModeSelect({
  value,
  onChange,
  className,
  controlSize,
}: {
  value: SearchMode | undefined;
  onChange: (mode: SearchMode | undefined) => void;
  className?: string;
  controlSize?: ControlSize;
}) {
  return (
    <Select
      controlSize={controlSize}
      value={value ?? ''}
      onChange={(e) => onChange(parseMode(e.target.value))}
      aria-label={t('searchMode')}
      title={value ? MODE_HINT[value] : t('organizationDefaultMode')}
      className={cn('w-auto shrink-0', className)}
    >
      <option value="">{t('modeDefault')}</option>
      {SEARCH_MODES.map((m) => (
        <option key={m} value={m}>
          {MODE_LABEL[m]}
        </option>
      ))}
    </Select>
  );
}

export function SearchModePills({ value, onChange, className }: { value: SearchMode | undefined; onChange: (mode: SearchMode | undefined) => void; className?: string }) {
  return (
    <div role="group" aria-label={t('searchMode')} className={className}>
      <Tabs<SearchMode>
        variant="pill"
        items={SEARCH_MODES.map((m) => ({ id: m, label: <span title={MODE_HINT[m]}>{MODE_LABEL[m]}</span> }))}
        value={value ?? 'hybrid'}
        onChange={(m) => onChange(m === 'hybrid' ? undefined : m)}
      />
    </div>
  );
}

export function MatchBadges({ matchedBy, score }: { matchedBy: SearchRetriever[] | undefined; score?: number | undefined }) {
  if (!matchedBy?.length) return null;
  const title = score !== undefined ? t('relevance', { value: Math.round(score * 100) }) : undefined;
  return (
    <span className="inline-flex items-center gap-1" title={title}>
      {matchedBy.includes('fulltext') && (
        <Badge tone="neutral">
          <Type className="size-3" /> {t('match.words')}
        </Badge>
      )}
      {matchedBy.includes('semantic') && (
        <Badge tone="accent">
          <Sparkles className="size-3" /> {t('match.meaning')}
        </Badge>
      )}
    </span>
  );
}

export function SearchModeNote({ mode, fallback }: { mode: SearchMode; fallback: SemanticFallback | null }) {
  if (fallback) return <span className="text-warning">{FALLBACK_TEXT[fallback]}</span>;
  return <span>{t('modeLine', { mode: MODE_LABEL[mode].toLowerCase() })}</span>;
}
