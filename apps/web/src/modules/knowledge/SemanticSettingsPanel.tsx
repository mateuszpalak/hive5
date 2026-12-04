import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Code2, RefreshCw, Sparkles } from 'lucide-react';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Spinner, Switch, toast, type BadgeTone } from '@/ui';
import { useCodeIndex, useSemantic, useSemanticMutations } from './api';
import { CoverageList } from './code';
import { formatDateTime } from './labels';
import { PHASE_LABEL, indexProgress } from './semantic';
import type { EmbedderPhase } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

const PHASE_TONE: Record<EmbedderPhase, BadgeTone> = { disabled: 'neutral', idle: 'neutral', loading: 'info', ready: 'success', error: 'danger' };

/** Settings → Knowledge: semantic search (local embeddings): status for everyone, switches for admins. */
export function SemanticSettingsPanel() {
  const semantic = useSemantic();
  const code = useCodeIndex();
  const { setEnabled, reindex } = useSemanticMutations();
  const [confirmReindex, setConfirmReindex] = useState(false);

  if (semantic.isLoading || !semantic.data) {
    return (
      <Card className="flex justify-center p-6">
        <Spinner />
      </Card>
    );
  }
  const { status: s, canManage } = semantic.data;
  const progress = indexProgress(s);
  const active = s.available && s.enabled;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title={
            <span className="inline-flex items-center gap-2">
              <Sparkles className="size-4 text-accent" /> {t('semanticSearch')}
            </span>
          }
          description={t('documentsAndMemoryAreSplit')}
          actions={
            <Switch
              checked={s.enabled}
              disabled={!canManage || !s.available || setEnabled.isPending}
              label={t('semanticSearchInTheOrganization')}
              onChange={(v) =>
                setEnabled.mutate(v, {
                  onSuccess: () => toast.success(v ? t('semanticSearchTurnedOn') : t('semanticSearchTurnedOffFull')),
                  onError: (e) => toast.error(e instanceof Error ? e.message : t('couldNotSave')),
                })
              }
            />
          }
        />
        <div className="space-y-4 px-4 py-4 text-sm">
          {!s.available && (
            <p className="flex items-start gap-2 rounded-lg bg-surface-2 p-3 text-muted">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>{t('unavailableOnServer', { reason: s.unavailableReason || t('modelNotConfigured') })}</span>
            </p>
          )}
          {s.available && !s.enabled && <p className="text-muted">{t('offForTheOrganizationEvery')}</p>}

          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">Model</dt>
              <dd className="font-mono text-xs break-all">
                {s.model} <span className="text-subtle">({s.dimensions} wym.)</span>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">{t('modelState')}</dt>
              <dd>
                <Badge tone={PHASE_TONE[s.phase]}>{PHASE_LABEL[s.phase]}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">{t('indexed')}</dt>
              <dd className="tabular-nums">
                {s.indexed} / {s.total} <span className="text-subtle">{t('chunks', { chunks: s.chunks })}</span>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">{t('lastUpdate')}</dt>
              <dd>{s.updatedAt ? formatDateTime(s.updatedAt) : '–'}</dd>
            </div>
          </dl>

          {active && (
            <div>
              <div className="mb-1 flex justify-between text-xs text-muted">
                <span>{s.pending > 0 ? t('queued', { pending: s.pending }) : t('indexUpToDate')}</span>
                <span className="tabular-nums">{progress}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={t('indexingProgress')}>
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}

          {s.lastError && (
            <p className="flex items-start gap-2 rounded-lg bg-danger-soft p-3 text-danger">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{t('lastModelErrorUntilThe', { lastError: s.lastError })}</span>
            </p>
          )}

          {canManage && active && (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} loading={reindex.isPending} onClick={() => setConfirmReindex(true)}>
                {t('rebuildTheIndex')}
              </Button>
            </div>
          )}
        </div>
        <ConfirmDialog
          open={confirmReindex}
          onClose={() => setConfirmReindex(false)}
          title={t('rebuildTheIndex2')}
          description={t('everyDocumentAndMemoryEntry')}
          confirmLabel={t('rebuild')}
          loading={reindex.isPending}
          onConfirm={() =>
            reindex.mutate(undefined, {
              onSuccess: () => {
                toast.success(t('indexRebuildStarted'));
                setConfirmReindex(false);
              },
              onError: (e) => toast.error(e instanceof Error ? e.message : t('failed')),
            })
          }
        />
      </Card>
      <Card>
        <CardHeader title={t('whatIsIndexed')} description={t('theScopeOfTheKnowledge')} />
        <div className="px-4">
          <CoverageList overview={code.data} />
        </div>
        {/* PLQ-598: the code index switch is per repository and lives on Knowledge → Code */}
        <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
          <p className="min-w-0 flex-1 text-sm text-muted">{t('codeIndexPerRepository')}</p>
          <Link
            to="/knowledge/code"
            className="inline-flex h-control-md items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Code2 className="size-4" aria-hidden /> {t('manageCodeIndexing')}
          </Link>
        </div>
      </Card>
    </div>
  );
}
