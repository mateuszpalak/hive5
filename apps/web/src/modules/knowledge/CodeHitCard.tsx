import { ExternalLink } from 'lucide-react';
import { Badge, ExternalAnchor } from '@/ui';
import { CodeLines } from './code';
import { MatchBadges } from './semantic';
import type { CodeSearchHit } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

export function CodeHitCard({ hit, query, onOpen }: { hit: CodeSearchHit; query: string; onOpen: (hit: CodeSearchHit) => void }) {
  return (
    <article className="overflow-hidden rounded-lg border border-line-strong">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line bg-panel px-3 py-2">
        <span className="max-w-40 truncate font-mono text-xs text-muted" title={hit.repoName ? `${hit.projectName} / ${hit.repoName}` : hit.projectName}>
          {hit.repoName ?? hit.projectName}
        </span>
        <button type="button" onClick={() => onOpen(hit)} className="min-w-0 flex-1 basis-48 text-left font-mono text-xs break-all text-ink hover:underline">
          {hit.path}
          <span className="text-subtle">
            :{hit.startLine}–{hit.endLine}
          </span>
        </button>
        {hit.symbol && <Badge tone="tag">{hit.symbol}</Badge>}
        <Badge tone="tag">{hit.language}</Badge>
        <MatchBadges matchedBy={hit.matchedBy} score={hit.score} />
        {hit.url && (
          <ExternalAnchor href={hit.url} className="inline-flex items-center gap-1 text-small text-muted hover:text-ink">
            {t('openOnGithub')} <ExternalLink className="size-3" aria-hidden />
          </ExternalAnchor>
        )}
      </div>
      <CodeLines text={hit.snippet} startLine={hit.snippetStartLine} query={query} className="rounded-none border-0" />
    </article>
  );
}
