import { useEffect, useMemo, useState } from 'react';
import { Bug, Check, Copy, GitPullRequest, Plug, Plus, Trash2, Wrench, X } from 'lucide-react';
import type { Json, JsonObject } from '@hive/contracts';
import { useSession } from '@/shell';
import { DeliveryBadge, DeliveryPanel } from './DeliveryPanel';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Select, Spinner, Switch, cn, toast } from '@/ui';
import { useIntegrations, useRemoveIntegration, useSaveIntegration, useTestIntegration } from './api';
import { buildSettingsPatch, MAPPINGS, mappingRows, type MappingRow } from './integration-logic';
import type { IntegrationField, IntegrationSummary } from './types';

const ICONS: Record<string, typeof Plug> = { github: GitPullRequest, sentry: Bug };

const SETUP: Record<string, string[]> = {
  github: [
    'GitHub → repozytorium (lub organizacja) → Settings → Webhooks → Add webhook.',
    'Payload URL: adres poniżej; Content type: application/json.',
    'Secret: ten sam co „Sekret webhooka”; zdarzenia: „Pull requests”.',
  ],
  sentry: [
    'Sentry → Settings → Developer Settings → Custom Integration (Internal).',
    'Webhook URL: adres poniżej; zaznacz „Alert Rule Action” i w Webhooks zasób „issue”.',
    'Uprawnienia: Issue & Event — Read & Write. Skopiuj token i Client Secret do pól obok.',
  ],
};

/** Ustawienia → Integracje: GitHub, Sentry (and any other app plugin found on the server). */
export function IntegrationsPanel() {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const integrations = useIntegrations();
  if (integrations.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }
  if (integrations.isError) return <EmptyState icon={<Plug />} title="Nie udało się wczytać integracji" description={(integrations.error as Error).message} />;
  const list = integrations.data ?? [];
  if (list.length === 0) return <EmptyState icon={<Plug />} title="Brak integracji" description="Na serwerze nie ma pluginów aplikacji (plugins/<slug>)." />;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Integracje dostarczają agentom narzędzia (np. pobranie diffu PR, stacktrace błędu), akcje workflow i webhooki, które uruchamiają automatyzacje.
      </p>
      {list.map((i) => (
        <IntegrationCard key={i.slug} integration={i} canEdit={isAdmin} />
      ))}
    </div>
  );
}

function IntegrationCard({ integration: i, canEdit }: { integration: IntegrationSummary; canEdit: boolean }) {
  const { projects } = useSession();
  const save = useSaveIntegration();
  const test = useTestIntegration();
  const remove = useRemoveIntegration();
  const [values, setValues] = useState<Record<string, Json>>({});
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const mapping = MAPPINGS[i.slug];
  const [rows, setRows] = useState<MappingRow[]>(() => mappingRows(i.slug, i.settings));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [copied, setCopied] = useState(false);
  const Icon = ICONS[i.slug] ?? Plug;

  // reset local edits when the server state changes (after save / WS refresh)
  useEffect(() => {
    setValues({});
    setCleared(new Set());
    setRows(mappingRows(i.slug, i.settings));
  }, [i.updatedAt, i.slug]);

  const dirty = Object.keys(values).length > 0 || cleared.size > 0 || JSON.stringify(rows) !== JSON.stringify(mappingRows(i.slug, i.settings));
  const patch = useMemo(() => buildSettingsPatch(i, values, cleared, rows), [i, values, cleared, rows]);

  const status = !i.available ? { label: 'Niedostępna', tone: 'danger' as const } : i.configured && i.enabled ? { label: 'Połączono', tone: 'success' as const } : i.configured ? { label: 'Wyłączona', tone: 'neutral' as const } : { label: 'Nie skonfigurowano', tone: 'warning' as const };

  function submit(enabled?: boolean) {
    save.mutate(
      { slug: i.slug, ...(enabled !== undefined ? { enabled } : {}), settings: patch },
      {
        onSuccess: (r) => toast.success(r.configured ? `${i.name}: zapisano` : `${i.name}: zapisano — uzupełnij wymagane pola`),
        onError: (err) => toast.error(`Nie udało się zapisać ustawień ${i.name}`, { description: (err as Error).message }),
      },
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2">
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">{i.name}</h3>
            {i.version && <span className="text-xs text-subtle">v{i.version}</span>}
            <Badge tone={status.tone}>{status.label}</Badge>
            {i.available && i.configured && <DeliveryBadge delivery={i.delivery} />}
          </div>
          {i.description && <p className="mt-0.5 text-sm text-muted">{i.description}</p>}
        </div>
        {canEdit && i.available && (
          <Switch checked={i.enabled} disabled={save.isPending || (!i.configured && !dirty)} label={i.enabled ? 'Wyłącz integrację' : 'Włącz integrację'} onChange={(enabled) => submit(enabled)} />
        )}
      </div>

      {!canEdit ? (
        <p className="p-4 text-sm text-muted">Ustawienia integracji może zmieniać administrator organizacji.</p>
      ) : (
        <form
          className="space-y-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(i.configured ? undefined : true);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {i.fields.map((f) => (
              <SettingField
                key={f.key}
                field={f}
                stored={i.settings[f.key]}
                secretSet={i.secrets[f.key] === true && !cleared.has(f.key)}
                value={values[f.key]}
                onChange={(v) => {
                  setValues((prev) => ({ ...prev, [f.key]: v }));
                  setCleared((prev) => {
                    const next = new Set(prev);
                    next.delete(f.key);
                    return next;
                  });
                }}
                onClear={() => {
                  setCleared((prev) => new Set(prev).add(f.key));
                  setValues((prev) => {
                    const next = { ...prev };
                    delete next[f.key];
                    return next;
                  });
                }}
              />
            ))}
          </div>

          {mapping && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div>
                <p className="text-sm font-medium">{mapping.title}</p>
                <p className="text-xs text-muted">{mapping.help}</p>
              </div>
              {rows.map((r, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                  <Select value={r.projectId} onChange={(e) => setRows(rows.map((x, j) => (j === idx ? { ...x, projectId: e.target.value } : x)))} aria-label="Projekt Hive5">
                    <option value="">Projekt…</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  <Input value={r.value} onChange={(e) => setRows(rows.map((x, j) => (j === idx ? { ...x, value: e.target.value } : x)))} placeholder={mapping.placeholder} aria-label={mapping.valueLabel} className="font-mono text-sm" />
                  <Button variant="ghost" size="icon" aria-label="Usuń powiązanie" onClick={() => setRows(rows.filter((_, j) => j !== idx))}>
                    <X className="size-4" />
                  </Button>
                </div>
              ))}
              <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => setRows([...rows, { projectId: '', value: '' }])} disabled={projects.length === 0}>
                Dodaj powiązanie
              </Button>
            </div>
          )}

          {i.webhookUrl && i.webhookEvents.length > 0 && (
            <div className="space-y-2 rounded-lg bg-surface-2/60 p-3">
              <p className="text-sm font-medium">Webhook</p>
              <div className="flex gap-2">
                <Input readOnly value={i.webhookUrl} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" aria-label="Adres webhooka" />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Kopiuj adres"
                  onClick={() =>
                    void navigator.clipboard?.writeText(i.webhookUrl).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    })
                  }
                >
                  {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
                </Button>
              </div>
              {SETUP[i.slug] && (
                <ol className="list-decimal space-y-0.5 pl-5 text-xs text-muted">
                  {SETUP[i.slug]!.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              )}
              <p className="text-xs text-subtle">Zdarzenia: {i.webhookEvents.join(', ')}</p>
            </div>
          )}

          <DeliveryPanel integration={i} canEdit={canEdit} />

          {(i.tools.length > 0 || i.actions.length > 0) && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <Wrench className="size-3.5" aria-hidden />
              {[...i.tools, ...i.actions].map((t) => (
                <code key={t} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[11px]">
                  {t}
                </code>
              ))}
            </p>
          )}

          {test.data && (
            <p className={cn('rounded-lg px-3 py-2 text-sm', test.data.ok ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger')} role="status">
              {test.data.message}
            </p>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {(i.configured || i.enabled) && (
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                Odłącz
              </Button>
            )}
            <Button variant="outline" loading={test.isPending} disabled={!i.available} onClick={() => test.mutate({ slug: i.slug, settings: patch })}>
              Testuj połączenie
            </Button>
            <Button type="submit" variant="primary" loading={save.isPending} disabled={!i.available || (!dirty && i.configured)}>
              Zapisz
            </Button>
          </div>
        </form>
      )}
      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        danger
        loading={remove.isPending}
        title={`Odłączyć ${i.name}?`}
        description="Integracja zostanie wyłączona: agenci stracą jej narzędzia, a webhooki przestaną uruchamiać automatyzacje."
        confirmLabel="Odłącz"
        onConfirm={() =>
          remove.mutate(i.slug, {
            onSuccess: () => {
              setConfirmRemove(false);
              toast.success(`Odłączono ${i.name}`);
            },
            onError: (err) => toast.error('Nie udało się odłączyć', { description: (err as Error).message }),
          })
        }
      />
    </Card>
  );
}

function SettingField({
  field: f,
  stored,
  secretSet,
  value,
  onChange,
  onClear,
}: {
  field: IntegrationField;
  stored: JsonObject[string] | undefined;
  secretSet: boolean;
  value: Json | undefined;
  onChange: (v: Json) => void;
  onClear: () => void;
}) {
  const label = (
    <>
      {f.label}
      {f.required && <span className="text-danger"> *</span>}
    </>
  );
  if (f.type === 'secret') {
    return (
      <Field label={label} help={f.help}>
        {(p) => (
          <div className="flex gap-2">
            <Input {...p} type="password" autoComplete="off" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} placeholder={secretSet ? '•••••••• zapisany — wpisz, aby zmienić' : (f.placeholder ?? '')} />
            {secretSet && (
              <Button variant="ghost" size="icon" aria-label={`Usuń ${f.label}`} onClick={onClear}>
                <X className="size-4" />
              </Button>
            )}
          </div>
        )}
      </Field>
    );
  }
  if (f.type === 'boolean') {
    const checked = typeof value === 'boolean' ? value : stored === true;
    return (
      <label className="flex items-center gap-3 self-end pb-2 text-sm">
        <Switch checked={checked} onChange={onChange} label={f.label} />
        {f.label}
      </label>
    );
  }
  const current = value !== undefined ? String(value) : stored !== undefined && stored !== null ? String(stored) : '';
  if (f.type === 'select') {
    return (
      <Field label={label} help={f.help}>
        {(p) => (
          <Select {...p} value={current} onChange={(e) => onChange(e.target.value)}>
            <option value="">—</option>
            {(f.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
    );
  }
  return (
    <Field label={label} help={f.help}>
      {(p) => (
        <Input
          {...p}
          type={f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : 'text'}
          value={current}
          onChange={(e) => onChange(f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
          placeholder={f.placeholder ?? ''}
        />
      )}
    </Field>
  );
}
