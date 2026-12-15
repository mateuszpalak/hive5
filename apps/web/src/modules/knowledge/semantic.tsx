import { Sparkles, Type } from 'lucide-react';
import type { SearchRetriever } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { Badge } from '@/ui';
import type { EmbedderPhase, SearchMode, SemanticFallback, SemanticStatus } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

export const MODE_LABEL: Readonly<Record<SearchMode, string>> = lazyRecord(['hybrid', 'fulltext', 'semantic'], (k) => t(`mode.${k}`));

export const FALLBACK_TEXT: Readonly<Record<SemanticFallback, string>> = lazyRecord(['server-disabled', 'org-disabled', 'not-ready'], (k) => t(`fallback.${k}`));

export const PHASE_LABEL: Readonly<Record<EmbedderPhase, string>> = lazyRecord(['disabled', 'idle', 'loading', 'ready', 'error'], (k) => t(`phase.${k}`));

export function indexProgress(s: Pick<SemanticStatus, 'indexed' | 'total'>): number {
  if (s.total <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((s.indexed / s.total) * 100)));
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
