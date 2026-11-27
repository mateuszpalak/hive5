import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Code2, RefreshCw, Sparkles } from 'lucide-react';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Spinner, Switch, toast, type BadgeTone } from '@/ui';
import { useCodeIndex, useSemantic, useSemanticMutations } from './api';
import { CoverageList } from './code';
import { formatDateTime } from './labels';
import { PHASE_LABEL, indexProgress } from './semantic';
import type { EmbedderPhase } from './types';

const PHASE_TONE: Record<EmbedderPhase, BadgeTone> = { disabled: 'neutral', idle: 'neutral', loading: 'info', ready: 'success', error: 'danger' };

/** Ustawienia → Wiedza: semantic search (local embeddings) — status for everyone, switches for admins. */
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
              <Sparkles className="size-4 text-accent" /> Wyszukiwanie znaczeniowe
            </span>
          }
          description="Dokumenty i pamięć są dzielone na fragmenty i zamieniane na wektory lokalnym modelem na serwerze — żaden tekst nie opuszcza Hive5. Wyszukiwarka, narzędzia agentów (search_knowledge, recall) i serwer MCP łączą wtedy dopasowanie słów ze znaczeniem (także między polskim i angielskim)."
          actions={
            <Switch
              checked={s.enabled}
              disabled={!canManage || !s.available || setEnabled.isPending}
              label="Wyszukiwanie znaczeniowe w organizacji"
              onChange={(v) =>
                setEnabled.mutate(v, {
                  onSuccess: () => toast.success(v ? 'Włączono wyszukiwanie znaczeniowe' : 'Wyłączono wyszukiwanie znaczeniowe — używane jest wyszukiwanie pełnotekstowe'),
                  onError: (e) => toast.error(e instanceof Error ? e.message : 'Nie udało się zapisać'),
                })
              }
            />
          }
        />
        <div className="space-y-4 px-4 py-4 text-sm">
          {!s.available && (
            <p className="flex items-start gap-2 rounded-lg bg-surface-2 p-3 text-muted">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>
                Niedostępne na tym serwerze: {s.unavailableReason || 'model nie jest skonfigurowany'}. Wyszukiwanie działa w trybie pełnotekstowym.
              </span>
            </p>
          )}
          {s.available && !s.enabled && <p className="text-muted">Wyłączone dla organizacji — wszystkie wyszukiwania są pełnotekstowe. Indeks nie jest aktualizowany.</p>}

          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">Model</dt>
              <dd className="font-mono text-xs break-all">
                {s.model} <span className="text-subtle">({s.dimensions} wym.)</span>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">Stan modelu</dt>
              <dd>
                <Badge tone={PHASE_TONE[s.phase]}>{PHASE_LABEL[s.phase]}</Badge>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">Zaindeksowane</dt>
              <dd className="tabular-nums">
                {s.indexed} / {s.total} <span className="text-subtle">· fragmentów: {s.chunks}</span>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 sm:block">
              <dt className="text-xs text-subtle">Ostatnia aktualizacja</dt>
              <dd>{s.updatedAt ? formatDateTime(s.updatedAt) : '—'}</dd>
            </div>
          </dl>

          {active && (
            <div>
              <div className="mb-1 flex justify-between text-xs text-muted">
                <span>{s.pending > 0 ? `W kolejce: ${s.pending}` : 'Indeks aktualny'}</span>
                <span className="tabular-nums">{progress}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label="Postęp indeksowania">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${progress}%` }} />
              </div>
            </div>
          )}

          {s.lastError && (
            <p className="flex items-start gap-2 rounded-lg bg-danger-soft p-3 text-danger">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                Ostatni błąd modelu: {s.lastError}. Do czasu ponownej próby wyszukiwanie działa pełnotekstowo.
              </span>
            </p>
          )}

          {canManage && active && (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} loading={reindex.isPending} onClick={() => setConfirmReindex(true)}>
                Przebuduj indeks
              </Button>
            </div>
          )}
        </div>
        <ConfirmDialog
          open={confirmReindex}
          onClose={() => setConfirmReindex(false)}
          title="Przebudować indeks?"
          description="Wszystkie dokumenty i wpisy pamięci zostaną ponownie przeliczone w tle. Do końca wyszukiwanie korzysta z dotychczasowych wektorów."
          confirmLabel="Przebuduj"
          loading={reindex.isPending}
          onConfirm={() =>
            reindex.mutate(undefined, {
              onSuccess: () => {
                toast.success('Rozpoczęto przebudowę indeksu');
                setConfirmReindex(false);
              },
              onError: (e) => toast.error(e instanceof Error ? e.message : 'Nie udało się'),
            })
          }
        />
      </Card>
      <Card>
        <CardHeader
          title="Co jest indeksowane"
          description="Zakres wyszukiwarki Wiedzy, narzędzi agentów i serwera MCP."
          actions={
            <Link to="/knowledge/code" className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-fg">
              <Code2 className="size-4" /> Wiedza → Kod
            </Link>
          }
        />
        <div className="px-4">
          <CoverageList overview={code.data} />
        </div>
      </Card>
    </div>
  );
}
