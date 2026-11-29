import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Hash, KeyRound, Trash2 } from 'lucide-react';
import { DEFAULT_DECISION_TOKEN_DAYS, type DecisionTokenInfo } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, Select, toast } from '@/ui';
import { chatApi } from '../api';
import { useChannels } from '../hooks';

const EXPIRY_CHOICES = [
  { days: 30, label: '30 dni' },
  { days: DEFAULT_DECISION_TOKEN_DAYS, label: '90 dni' },
  { days: 365, label: 'rok' },
] as const;

export const decisionTokensKey = (orgId: string) => ['chat', 'decision-tokens', orgId] as const;

/** The shell lines shown once with a new token (the token never appears again). */
export function decisionTokenSnippet(origin: string, token: string): string {
  return [`export HIVE_URL=${origin}`, `export HIVE_TOKEN=${token}`, 'hive ask "Puścić migrację na prod?" --wait'].join('\n');
}

/**
 * PLQ-432 — Ustawienia → Tokeny API → „Tokeny decyzji”: tokens for `hive ask` in scripts and CI. A
 * decision token can only ask questions (scope `decisions:ask`) as me, optionally in one channel;
 * it is stored hashed and shown once.
 */
export function DecisionTokensCard() {
  const { org } = useSession();
  const qc = useQueryClient();
  // PLQ-421: a server older than PLQ-432 has no decision tokens — the card stays away
  const supported = useServerCapability('decisions') !== false;
  const tokens = useQuery({ queryKey: decisionTokensKey(org.id), queryFn: chatApi.decisionTokens, enabled: supported });
  const { data: channels } = useChannels();
  const pickable = (channels ?? []).filter((c) => (c.kind === 'public' || c.kind === 'private') && c.isMember && !c.archivedAt);
  const [name, setName] = useState('');
  const [channelId, setChannelId] = useState('');
  const [days, setDays] = useState<number>(DEFAULT_DECISION_TOKEN_DAYS);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<DecisionTokenInfo | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: decisionTokensKey(org.id) });

  const create = useMutation({
    mutationFn: () => chatApi.createDecisionToken({ name: name.trim(), channelId: channelId || null, expiresInDays: days }),
    onSuccess: ({ token }) => {
      setCreated(token);
      setName('');
      refresh();
    },
    onError: (err) => toast.error('Nie udało się utworzyć tokenu', { description: (err as Error).message }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => chatApi.revokeDecisionToken(id),
    onSuccess: () => {
      setRevoking(null);
      refresh();
    },
    onError: (err) => toast.error('Nie udało się unieważnić tokenu', { description: (err as Error).message }),
  });

  const snippet = created ? decisionTokenSnippet(window.location.origin, created) : '';
  if (!supported) return null;

  return (
    <Card>
      <CardHeader title="Tokeny decyzji" description="Dla skryptów i CI: hive ask zadaje pytanie i czeka na odpowiedź. Token może tylko pytać w Twoim imieniu — nie daje dostępu do niczego innego." />
      <form
        className="grid gap-3 border-b border-border p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_minmax(0,8rem)_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <Field label="Nazwa">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="np. CI – wdrożenia" maxLength={80} />}</Field>
        <Field label="Kanał">
          {(p) => (
            <Select {...p} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              <option value="">Dowolny kanał</option>
              {pickable.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Ważny">
          {(p) => (
            <Select {...p} value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
              {EXPIRY_CHOICES.map((o) => (
                <option key={o.days} value={o.days}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" variant="primary" disabled={!name.trim()} loading={create.isPending}>
          Utwórz token
        </Button>
      </form>
      <ul className="divide-y divide-border">
        {tokens.data?.map((t) => (
          <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
            <KeyRound className="size-4 shrink-0 text-muted" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <span className="truncate">{t.name}</span>
                <Badge>{t.channelName ? `#${t.channelName}` : 'dowolny kanał'}</Badge>
              </p>
              <p className="text-xs text-muted">
                Ważny do {new Date(t.expiresAt).toLocaleDateString('pl-PL')} · {t.lastUsedAt ? `ostatnio ${new Date(t.lastUsedAt).toLocaleString('pl-PL')}` : 'nieużywany'}
              </p>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label={`Unieważnij token ${t.name}`} onClick={() => setRevoking(t)}>
              <Trash2 className="size-4" />
            </Button>
          </li>
        ))}
        {tokens.data?.length === 0 && (
          <li className="flex items-center gap-2 p-4 text-sm text-muted">
            <Hash className="size-4" aria-hidden /> Brak tokenów decyzji.
          </li>
        )}
        {tokens.isError && <li className="p-4 text-sm text-muted">Nie udało się wczytać tokenów decyzji.</li>}
      </ul>
      <Dialog open={created !== null} onClose={() => setCreated(null)} title="Nowy token decyzji" description="Skopiuj go teraz — nie będzie można go zobaczyć ponownie.">
        <div className="space-y-3">
          <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs leading-5 whitespace-pre text-fg">{snippet}</pre>
          <div className="flex flex-wrap justify-end gap-2">
            <Button icon={<Copy className="size-4" />} onClick={() => void navigator.clipboard.writeText(created ?? '').then(() => toast.success('Skopiowano token'))}>
              Kopiuj token
            </Button>
            <Button variant="primary" icon={<Copy className="size-4" />} onClick={() => void navigator.clipboard.writeText(snippet).then(() => toast.success('Skopiowano polecenia'))}>
              Kopiuj polecenia
            </Button>
          </div>
        </div>
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        loading={revoke.isPending}
        danger
        title="Unieważnić token decyzji?"
        description={`Skrypty używające tokenu „${revoking?.name}” nie będą mogły zadawać pytań.`}
        confirmLabel="Unieważnij"
      />
    </Card>
  );
}
