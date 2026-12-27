import { useId, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { A2A_TOKEN_MAX_DAYS, errorMessage } from '@hive/contracts';
import { formatDate } from '@/shell';
import { Button, copyWithToast, Dialog, Field, Input, Select, Spinner, toast } from '@/ui';
import { useA2ATokens, useCreateA2AToken, useRevokeA2AToken } from './api';
import { a2aMessages } from './messages';
import type { ExposedAgentView } from './types';

const { t } = a2aMessages;
const DAY_CHOICES = [7, 30, A2A_TOKEN_MAX_DAYS];

export function TokensDialog({ agent, onClose }: { agent: ExposedAgentView; onClose: () => void }) {
  const tokens = useA2ATokens(agent.agentId);
  const create = useCreateA2AToken(agent.agentId);
  const revoke = useRevokeA2AToken(agent.agentId);
  const [name, setName] = useState('');
  const [days, setDays] = useState(A2A_TOKEN_MAX_DAYS);
  const formId = useId();
  const created = create.data?.token;

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('tokens.title', { name: agent.name })}
      description={t('tokens.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={!name.trim()} loading={create.isPending}>
            {t('tokens.create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <form
          id={formId}
          className="grid gap-3 sm:grid-cols-[1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            create.mutate({ name: name.trim(), expiresInDays: days }, { onSuccess: () => setName(''), onError: (err) => toast.error(t('tokens.createFailed'), { description: errorMessage(err) }) });
          }}
        >
          <Field label={t('tokens.name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} data-autofocus />}</Field>
          <Field label={t('tokens.days')}>
            {(p) => (
              <Select {...p} value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
                {DAY_CHOICES.map((d) => (
                  <option key={d} value={d}>
                    {t('tokens.dayCount', { days: d })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </form>
        {created && (
          <Field label={t('tokens.new')}>
            {(p) => (
              <div className="flex gap-2">
                <Input {...p} readOnly value={created} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
                <Button size="icon" variant="ghost" aria-label={t('tokens.copy')} onClick={() => void copyWithToast(created, { copied: t('copied', { what: t('tokens.what') }) })}>
                  <Copy className="size-4" />
                </Button>
              </div>
            )}
          </Field>
        )}
        {tokens.isLoading ? (
          <Spinner />
        ) : tokens.isError ? (
          <p className="text-danger">{t('tokens.loadFailed')}</p>
        ) : tokens.data?.length === 0 ? (
          <p className="text-muted">{t('tokens.empty')}</p>
        ) : (
          <ul role="list" className="divide-y divide-line">
            {tokens.data?.map((token) => (
              <li key={token.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{token.name}</p>
                  <p className="text-xs text-muted">{t('tokens.meta', { owner: token.userName, date: formatDate(token.expiresAt), used: token.lastUsedAt ? formatDate(token.lastUsedAt) : '–' })}</p>
                </div>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('tokens.revoke', { name: token.name })}
                  loading={revoke.isPending && revoke.variables === token.id}
                  onClick={() => revoke.mutate(token.id, { onError: (err) => toast.error(t('tokens.revokeFailed'), { description: errorMessage(err) }) })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
