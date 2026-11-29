import { chatChannelsResponseSchema } from '@hive/contracts';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, PlugZap, Save } from 'lucide-react';
import { api, useSession } from '@/shell';
import { Button, Field, Input, Select, Spinner, Switch, toast } from '@/ui';
import { useInstallationSettings, usePatchInstallation, useTestConnection } from './api';
import type { SettingsFieldView, CatalogKind } from './types';

type Value = string | number | boolean | null;

/** Values to send: only changed fields; secrets only when typed (null = clear). */
export function settingsPatch(fields: SettingsFieldView[], initial: Record<string, unknown>, draft: Record<string, Value | undefined>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const f of fields) {
    if (!(f.key in draft)) continue;
    const v = draft[f.key];
    if (v === undefined) continue;
    if (f.type === 'secret') {
      if (v === null || (typeof v === 'string' && v.length > 0)) out[f.key] = v;
      continue;
    }
    if (v !== (initial[f.key] ?? (f.type === 'boolean' ? (f.default ?? false) : ''))) out[f.key] = v === '' ? null : v;
  }
  return out;
}

/** Chat channels (not DMs) for `channel` settings. */
function useChannelOptions(enabled: boolean) {
  return useQuery({
    queryKey: ['marketplace', 'channel-options'],
    queryFn: async () => (await api.get('/api/chat/channels', chatChannelsResponseSchema)).channels.filter((c) => c.kind === 'public' || c.kind === 'private'),
    enabled,
    staleTime: 60_000,
  });
}

export function SettingsForm({ kind, slug, canTest }: { kind: CatalogKind; slug: string; canTest: boolean }) {
  const { projects } = useSession();
  const q = useInstallationSettings(kind, slug, true);
  const channels = useChannelOptions(Boolean(q.data?.fields.some((f) => f.type === 'channel')));
  const patch = usePatchInstallation();
  const test = useTestConnection();
  const [draft, setDraft] = useState<Record<string, Value | undefined>>({});
  useEffect(() => setDraft({}), [q.data]);

  const changes = useMemo(() => (q.data ? settingsPatch(q.data.fields, q.data.settings, draft) : {}), [q.data, draft]);
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <p className="text-sm text-danger">{(q.error as Error | null)?.message ?? 'Nie udało się wczytać ustawień.'}</p>;
  const { fields, settings, secretsSet, webhookUrl } = q.data;

  const value = (f: SettingsFieldView): Value => {
    if (f.key in draft) return draft[f.key] ?? '';
    const v = settings[f.key];
    if (v === undefined) return f.type === 'boolean' ? Boolean(f.default ?? false) : '';
    return v as Value;
  };
  const set = (key: string, v: Value) => setDraft((d) => ({ ...d, [key]: v }));

  const save = () =>
    patch.mutate(
      { kind, slug, settings: changes },
      {
        onSuccess: () => toast.success('Zapisano ustawienia'),
        onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
      },
    );

  const missing = fields.filter((f) => f.required && (value(f) === '' || value(f) === null));

  return (
    <div className="space-y-4">
      {fields.length === 0 && <p className="text-sm text-muted">Ten element nie ma ustawień.</p>}
      {kind === 'automation' && missing.length > 0 && (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          Automatyzacja jest wyłączona, dopóki nie uzupełnisz: <strong>{missing.map((f) => f.label).join(', ')}</strong>. Po zapisaniu włączy się sama.
        </p>
      )}
      {fields.map((f) => (
        <Field
          key={f.key}
          label={
            <>
              {f.label}
              {f.required && <span className="text-danger"> *</span>}
            </>
          }
          help={f.help}
        >
          {(p) => {
            if (f.type === 'boolean') return <Switch checked={Boolean(value(f))} onChange={(v) => set(f.key, v)} label={f.label} />;
            if (f.type === 'project')
              return (
                <Select {...p} value={String(value(f) ?? '')} onChange={(e) => set(f.key, e.target.value)}>
                  <option value="">{f.required ? 'Wybierz projekt…' : '— brak —'}</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </Select>
              );
            if (f.type === 'channel')
              return (
                <Select {...p} value={String(value(f) ?? '')} onChange={(e) => set(f.key, e.target.value)} disabled={channels.isLoading}>
                  <option value="">{f.required ? 'Wybierz kanał…' : '— brak —'}</option>
                  {(channels.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.kind === 'private' ? '🔒 ' : '#'}
                      {c.name}
                    </option>
                  ))}
                </Select>
              );
            if (f.type === 'select')
              return (
                <Select {...p} value={String(value(f) ?? '')} onChange={(e) => set(f.key, e.target.value)}>
                  <option value="">—</option>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              );
            if (f.type === 'secret') {
              const isSet = secretsSet.includes(f.key) && draft[f.key] !== null;
              return (
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <KeyRound className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" />
                    <Input
                      {...p}
                      type="password"
                      autoComplete="off"
                      className="pl-8"
                      placeholder={isSet ? '•••••••• (ustawiony — wpisz, aby zmienić)' : (f.placeholder ?? 'Nie ustawiono')}
                      value={typeof draft[f.key] === 'string' ? (draft[f.key] as string) : ''}
                      onChange={(e) => set(f.key, e.target.value)}
                    />
                  </div>
                  {isSet && (
                    <Button variant="ghost" onClick={() => set(f.key, null)}>
                      Wyczyść
                    </Button>
                  )}
                </div>
              );
            }
            return (
              <Input
                {...p}
                type={f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : 'text'}
                placeholder={f.placeholder}
                value={String(value(f) ?? '')}
                onChange={(e) => set(f.key, f.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
              />
            );
          }}
        </Field>
      ))}

      {kind === 'app' && (
        <div className="rounded-lg border border-border bg-surface-2 p-3 text-sm">
          <p className="font-medium">Adres webhooka</p>
          <p className="mt-0.5 text-xs text-muted">Skonfiguruj go w serwisie zewnętrznym (typ treści: application/json).</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-surface px-2 py-1 font-mono text-xs">{webhookUrl}</code>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Kopiuj adres webhooka"
              onClick={() =>
                void navigator.clipboard
                  .writeText(webhookUrl)
                  .then(() => toast.success('Skopiowano adres'))
                  .catch(() => toast.error('Nie udało się skopiować'))
              }
            >
              <Copy className="size-4" />
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={<Save className="size-4" />} onClick={save} loading={patch.isPending} disabled={Object.keys(changes).length === 0}>
          Zapisz ustawienia
        </Button>
        {canTest && (
          <Button
            variant="outline"
            icon={<PlugZap className="size-4" />}
            loading={test.isPending}
            onClick={() =>
              test.mutate(slug, {
                onSuccess: (r) => (r.ok ? toast.success('Połączenie działa', { description: r.message }) : toast.error('Połączenie nie działa', { description: r.message })),
                onError: (err) => toast.error('Test nie powiódł się', { description: (err as Error).message }),
              })
            }
          >
            Testuj połączenie
          </Button>
        )}
      </div>
    </div>
  );
}
