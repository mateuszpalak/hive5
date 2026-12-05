import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Hash, KeyRound, Plus, Trash2 } from 'lucide-react';
import { DEFAULT_DECISION_TOKEN_DAYS, type DecisionTokenInfo } from '@hive/contracts';
import { formatDate, formatDateTime, useServerCapability, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, ListEmpty, ListGroup, ListRow, ListSection, Select, toast } from '@/ui';
import { chatApi } from '../api';
import { useChannels } from '../hooks';
import { chatDecisionMessages } from './messages';

const { t: tr } = chatDecisionMessages;

const EXPIRY_CHOICES = [
  { days: 30, label: () => tr('days30') },
  { days: DEFAULT_DECISION_TOKEN_DAYS, label: () => tr('days90') },
  { days: 365, label: () => tr('year') },
] as const;

export const decisionTokensKey = (orgId: string) => ['chat', 'decision-tokens', orgId] as const;

/** The shell lines shown once with a new token (the token never appears again). */
export function decisionTokenSnippet(origin: string, token: string): string {
  return [`export HIVE_URL=${origin}`, `export HIVE_TOKEN=${token}`, `hive ask "${tr('example')}" --wait`].join('\n');
}

/**
 * PLQ-432: Settings → API tokens → "Decision tokens": tokens for `hive ask` in scripts and CI. A
 * decision token can only ask questions (scope `decisions:ask`) as me, optionally in one channel;
 * it is stored hashed and shown once. A flat section with a grouped list (D69); the token is made
 * in a dialog form (D63: [Cancel] [Create token] in the footer).
 */
export function DecisionTokensCard() {
  const { org } = useSession();
  const qc = useQueryClient();
  // PLQ-421: a server older than PLQ-432 has no decision tokens: the card stays away
  const supported = useServerCapability('decisions') !== false;
  const tokens = useQuery({ queryKey: decisionTokensKey(org.id), queryFn: chatApi.decisionTokens, enabled: supported });
  const { data: channels } = useChannels();
  const pickable = (channels ?? []).filter((c) => (c.kind === 'public' || c.kind === 'private') && c.isMember && !c.archivedAt);
  const [name, setName] = useState('');
  const [channelId, setChannelId] = useState('');
  const [days, setDays] = useState<number>(DEFAULT_DECISION_TOKEN_DAYS);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<DecisionTokenInfo | null>(null);
  const [creating, setCreating] = useState(false);
  const formId = useId();
  const refresh = () => void qc.invalidateQueries({ queryKey: decisionTokensKey(org.id) });

  const create = useMutation({
    mutationFn: () => chatApi.createDecisionToken({ name: name.trim(), channelId: channelId || null, expiresInDays: days }),
    onSuccess: ({ token }) => {
      setCreating(false);
      setCreated(token);
      setName('');
      refresh();
    },
    onError: (err) => toast.error(tr('createFailed'), { description: (err as Error).message }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => chatApi.revokeDecisionToken(id),
    onSuccess: () => {
      setRevoking(null);
      refresh();
    },
    onError: (err) => toast.error(tr('revokeFailed'), { description: (err as Error).message }),
  });

  const snippet = created ? decisionTokenSnippet(window.location.origin, created) : '';
  if (!supported) return null;

  const openCreate = () => {
    create.reset();
    setCreating(true);
  };
  const createButton = (
    <Button variant="primary" icon={<Plus className="size-4" />} onClick={openCreate}>
      {tr('create')}
    </Button>
  );
  const list = tokens.data ?? [];

  return (
    <ListSection title={tr('title')} description={tr('description')} actions={list.length > 0 && createButton}>
      {tokens.isError ? (
        <ListEmpty>{tr('loadFailed')}</ListEmpty>
      ) : tokens.data?.length === 0 ? (
        <ListEmpty action={createButton}>{tr('empty')}</ListEmpty>
      ) : (
        list.length > 0 && (
          <ListGroup aria-label={tr('title')}>
            {list.map((t) => (
              <ListRow
                key={t.id}
                leading={<KeyRound className="text-muted" aria-hidden />}
                title={t.name}
                titleExtra={
                  <Badge>
                    <Hash aria-hidden />
                    {t.channelName ?? tr('anyChannelBadge')}
                  </Badge>
                }
                description={`${tr('validUntil', { date: formatDate(t.expiresAt) })} · ${t.lastUsedAt ? tr('lastUsed', { when: formatDateTime(t.lastUsedAt) }) : tr('unused')}`}
                actions={
                  <Button variant="ghost" size="icon" aria-label={tr('revoke', { name: t.name })} title={tr('revoke', { name: t.name })} onClick={() => setRevoking(t)}>
                    <Trash2 className="size-4" />
                  </Button>
                }
              />
            ))}
          </ListGroup>
        )
      )}
      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        persistent={create.isPending}
        title={tr('createTitle')}
        description={tr('description')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)} disabled={create.isPending}>
              {tr('cancel')}
            </Button>
            <Button type="submit" form={formId} variant="primary" disabled={!name.trim()} loading={create.isPending}>
              {tr('create')}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label={tr('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('namePlaceholder')} maxLength={80} data-autofocus />}</Field>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)]">
            <Field label={tr('channel')}>
              {(p) => (
                <Select {...p} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                  <option value="">{tr('anyChannel')}</option>
                  {pickable.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={tr('valid')}>
              {(p) => (
                <Select {...p} value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
                  {EXPIRY_CHOICES.map((o) => (
                    <option key={o.days} value={o.days}>
                      {o.label()}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </form>
      </Dialog>
      <Dialog open={created !== null} onClose={() => setCreated(null)} title={tr('newTitle')} description={tr('newHint')}>
        <div className="space-y-3">
          <pre className="overflow-x-auto rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs leading-5 whitespace-pre text-fg">{snippet}</pre>
          <div className="flex flex-wrap justify-end gap-2">
            <Button icon={<Copy className="size-4" />} onClick={() => void navigator.clipboard.writeText(created ?? '').then(() => toast.success(tr('tokenCopied')))}>
              {tr('copyToken')}
            </Button>
            <Button variant="primary" icon={<Copy className="size-4" />} onClick={() => void navigator.clipboard.writeText(snippet).then(() => toast.success(tr('commandsCopied')))}>
              {tr('copyCommands')}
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
        title={tr('revokeTitle')}
        description={tr('revokeHint', { name: revoking?.name ?? '' })}
        confirmLabel={tr('revokeConfirm')}
      />
    </ListSection>
  );
}
