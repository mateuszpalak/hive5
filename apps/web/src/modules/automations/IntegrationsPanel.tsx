import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Check, Copy, Plug, Plus, Store, Trash2, TriangleAlert, Wrench, X } from 'lucide-react';
import type { Json, JsonObject } from '@hive/contracts';
import { slotEntries, useSession } from '@/shell';
import { DeliveryBadge, DeliveryPanel } from './DeliveryPanel';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Select, Spinner, Switch, cn, toast } from '@/ui';
import { useIntegrations, useOrgRepos, useRemoveIntegration, useSaveIntegration, useTestIntegration } from './api';
import { buildSettingsPatch, githubRepoRows, MAPPINGS, mappingRows, type MappingRow } from './integration-logic';
import type { IntegrationField, IntegrationSummary } from './types';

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

/** The marketplace's own logo (slot `catalog.icon`), so Integracje and the Marketplace always match. */
function IntegrationMark({ integration }: { integration: IntegrationSummary }) {
  const Logo = slotEntries('catalog.icon')[0]?.component;
  if (Logo) return <Logo kind="app" slug={integration.slug} icon={integration.icon} />;
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-surface-2 text-muted" aria-hidden>
      <Plug className="size-6" />
    </span>
  );
}

/** link to the Marketplace „Aplikacje” category, where integrations are installed */
function MarketplaceAppsLink({ className }: { className?: string }) {
  return (
    <Link to="/marketplace" search={{ tab: 'app' } as never} className={cn('inline-flex shrink-0 items-center gap-1 text-sm font-medium text-link hover:text-link-hover hover:underline', className)}>
      Więcej integracji w Marketplace
      <ArrowUpRight className="size-3.5" aria-hidden />
    </Link>
  );
}

/**
 * Ustawienia → Integracje: apps installed in this org (the server lists only installed ones).
 * Installed apps whose plugin is missing stay listed with a „Niedostępna” state, so their
 * settings are not hidden; everything else is installed from the Marketplace.
 */
export function IntegrationsPanel() {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const integrations = useIntegrations();
  const navigate = useNavigate();
  if (integrations.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }
  if (integrations.isError) return <EmptyState icon={<Plug />} title="Nie udało się wczytać integracji" description={(integrations.error as Error).message} />;
  // available first, then by name — an unavailable leftover should not push working ones down
  const list = [...(integrations.data ?? [])].sort((a, b) => Number(b.available) - Number(a.available) || a.name.localeCompare(b.name, 'pl'));
  if (list.length === 0) {
    return (
      <EmptyState
        icon={<Plug />}
        title="Brak zainstalowanych integracji"
        description="Zainstaluj aplikację (GitHub, Sentry, Linear …) z Marketplace — pojawi się tutaj do skonfigurowania."
        action={
          <Button variant="outline" size="sm" icon={<Store className="size-4" />} onClick={() => void navigate({ to: '/marketplace', search: { tab: 'app' } as never })}>
            Przeglądaj integracje w Marketplace
          </Button>
        }
      />
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="max-w-prose text-sm text-muted">
          Zainstalowane integracje dostarczają agentom narzędzia (np. pobranie diffu PR, stacktrace błędu), akcje workflow i webhooki, które uruchamiają automatyzacje.
        </p>
        <MarketplaceAppsLink />
      </div>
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

  // reset local edits when the server state changes (after save / WS refresh)
  useEffect(() => {
    setValues({});
    setCleared(new Set());
    setRows(mappingRows(i.slug, i.settings));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the server state changes, not when the parent re-renders
  }, [i.updatedAt, i.slug]);

  const dirty = Object.keys(values).length > 0 || cleared.size > 0 || JSON.stringify(rows) !== JSON.stringify(mappingRows(i.slug, i.settings));
  const patch = useMemo(() => buildSettingsPatch(i, values, cleared, rows), [i, values, cleared, rows]);

  const status = !i.available
    ? { label: 'Niedostępna', tone: 'danger' as const }
    : i.configured && i.enabled
      ? { label: 'Połączono', tone: 'success' as const }
      : i.configured
        ? { label: 'Wyłączona', tone: 'neutral' as const }
        : { label: 'Nie skonfigurowano', tone: 'warning' as const };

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
        <IntegrationMark integration={i} />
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

      {!i.available ? (
        // settings stay stored server-side; nothing here can be saved or tested without the plugin
        <div className="space-y-3 p-4">
          <div className="flex gap-2.5 rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-sm" role="status">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <p className="text-muted">
              <span className="font-medium text-fg">Aplikacja jest zainstalowana, ale jej plugin nie jest dostępny na tym serwerze.</span> Agenci nie dostają jej narzędzi, a webhooki i odpytywanie nie
              działają. Ustawienia są zachowane i wrócą po przywróceniu aplikacji — zaktualizuj lub zainstaluj ją ponownie w{' '}
              <Link to={`/marketplace/item/app/${i.slug}`} className="font-medium text-link hover:text-link-hover hover:underline">
                Marketplace
              </Link>
              .
            </p>
          </div>
          {canEdit && i.enabled && (
            <div className="flex justify-end">
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                Odłącz
              </Button>
            </div>
          )}
        </div>
      ) : !canEdit ? (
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
                  <Input
                    value={r.value}
                    onChange={(e) => setRows(rows.map((x, j) => (j === idx ? { ...x, value: e.target.value } : x)))}
                    placeholder={mapping.placeholder}
                    aria-label={mapping.valueLabel}
                    className="font-mono text-sm"
                  />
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

          {i.slug === 'github' && <GithubReposList />}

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
            <Input
              {...p}
              type="password"
              autoComplete="off"
              value={typeof value === 'string' ? value : ''}
              onChange={(e) => onChange(e.target.value)}
              placeholder={secretSet ? '•••••••• zapisany — wpisz, aby zmienić' : (f.placeholder ?? '')}
            />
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

/**
 * PLQ-451 (D36): GitHub maps repositories, not projects. The list comes from each project's
 * „Repozytoria” (Ustawienia → Projekty); webhooks from a repository go to its project.
 */
function GithubReposList() {
  const { projects } = useSession();
  const repos = useOrgRepos();
  const rows = githubRepoRows(repos.data ?? [], projects);
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div>
        <p className="text-sm font-medium">Repozytoria projektów</p>
        <p className="text-xs text-muted">
          Webhooki z repozytorium trafiają do jego projektu, a narzędzia agentów domyślnie używają głównego repozytorium projektu. Repozytoria dodasz w ustawieniach projektu.
        </p>
      </div>
      {repos.isLoading ? (
        <Spinner className="size-4" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">Żaden projekt nie ma jeszcze repozytorium na GitHubie.</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((r) => (
            <li key={`${r.projectId}:${r.repo}`} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
              <code className="font-mono text-xs">{r.repo}</code>
              <span className="text-muted">{r.projectName}</span>
              {r.primary && <Badge tone="accent">Główne</Badge>}
            </li>
          ))}
        </ul>
      )}
      <Link to="/settings" search={{ tab: 'projects' } as never} className="inline-flex items-center gap-1 text-sm font-medium text-link hover:text-link-hover hover:underline">
        Ustawienia projektów <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}
