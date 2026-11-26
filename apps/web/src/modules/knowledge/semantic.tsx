import { Sparkles, Type } from 'lucide-react';
import type { SearchRetriever } from '@hive/contracts';
import { Badge, Select, cn } from '@/ui';
import type { EmbedderPhase, SearchMode, SemanticFallback, SemanticStatus } from './types';

/** UI labels of the search modes. */
export const MODE_LABEL: Record<SearchMode, string> = {
  hybrid: 'Hybrydowe',
  fulltext: 'Słowa kluczowe',
  semantic: 'Znaczeniowe',
};

export const MODE_HINT: Record<SearchMode, string> = {
  hybrid: 'Łączy dopasowanie słów i znaczenia (domyślne)',
  fulltext: 'Tylko dokładne słowa i ich początki',
  semantic: 'Tylko podobieństwo znaczenia (PL/EN)',
};

export const FALLBACK_TEXT: Record<SemanticFallback, string> = {
  'server-disabled': 'Wyszukiwanie znaczeniowe jest wyłączone na serwerze — pokazano wyniki pełnotekstowe.',
  'org-disabled': 'Wyszukiwanie znaczeniowe jest wyłączone w ustawieniach organizacji — pokazano wyniki pełnotekstowe.',
  'not-ready': 'Model wyszukiwania znaczeniowego jeszcze się ładuje albo jest niedostępny — pokazano wyniki pełnotekstowe.',
};

export const PHASE_LABEL: Record<EmbedderPhase, string> = {
  disabled: 'Wyłączony',
  idle: 'Nieuruchomiony',
  loading: 'Ładowanie modelu…',
  ready: 'Gotowy',
  error: 'Błąd',
};

const SEARCH_MODES: SearchMode[] = ['hybrid', 'fulltext', 'semantic'];

export function parseMode(v: string | undefined): SearchMode | undefined {
  return SEARCH_MODES.includes(v as SearchMode) ? (v as SearchMode) : undefined;
}

/** 0..100 % of indexed sources */
export function indexProgress(s: Pick<SemanticStatus, 'indexed' | 'total'>): number {
  if (s.total <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((s.indexed / s.total) * 100)));
}

/** Search mode picker shown next to the search box ('' = organization default). */
export function SearchModeSelect({ value, onChange, className }: { value: SearchMode | undefined; onChange: (mode: SearchMode | undefined) => void; className?: string }) {
  return (
    <Select
      value={value ?? ''}
      onChange={(e) => onChange(parseMode(e.target.value))}
      aria-label="Tryb wyszukiwania"
      title={value ? MODE_HINT[value] : 'Domyślny tryb organizacji'}
      className={cn('w-auto shrink-0', className)}
    >
      <option value="">Tryb: domyślny</option>
      {SEARCH_MODES.map((m) => (
        <option key={m} value={m}>
          {MODE_LABEL[m]}
        </option>
      ))}
    </Select>
  );
}

/** Which retrievers found a hit ("słowa" / "znaczenie"). */
export function MatchBadges({ matchedBy, score }: { matchedBy: SearchRetriever[] | undefined; score?: number | undefined }) {
  if (!matchedBy?.length) return null;
  const title = score !== undefined ? `Trafność: ${Math.round(score * 100)}%` : undefined;
  return (
    <span className="inline-flex items-center gap-1" title={title}>
      {matchedBy.includes('fulltext') && (
        <Badge tone="neutral">
          <Type className="size-3" /> słowa
        </Badge>
      )}
      {matchedBy.includes('semantic') && (
        <Badge tone="accent">
          <Sparkles className="size-3" /> znaczenie
        </Badge>
      )}
    </span>
  );
}

/** Small line above the results: which mode answered and why semantic was not used. */
export function SearchModeNote({ mode, fallback }: { mode: SearchMode; fallback: SemanticFallback | null }) {
  if (fallback) return <span className="text-warning">{FALLBACK_TEXT[fallback]}</span>;
  return <span>Tryb: {MODE_LABEL[mode].toLowerCase()}</span>;
}
