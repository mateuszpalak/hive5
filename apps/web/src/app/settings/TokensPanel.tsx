import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { apiTokenCreatedSchema, apiTokensResponseSchema, errorMessage, type ApiTokenInfo } from '@hive/contracts';
import { api } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/i18n';
import { coreKeys } from '@/lib/query';
import { Button, ConfirmDialog, Dialog, Field, Input, ListEmpty, ListGroup, ListRow, ListSection, copyWithToast } from '@/ui';
import { settingsMessages } from '../settings.messages';
import { SettingsPageAction } from './header-actions';

export function useApiTokens() {
  return useQuery({ queryKey: coreKeys.tokens, queryFn: () => api.get('/api/me/tokens', apiTokensResponseSchema) });
}

export function TokensPanel() {
  const qc = useQueryClient();
  const { t } = settingsMessages.useT();
  const tokens = useApiTokens();
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenInfo | null>(null);
  const formId = useId();
  const create = useMutation({
    mutationFn: () => api.post('/api/me/tokens', { name: name.trim() }, apiTokenCreatedSchema),
    onSuccess: ({ token }) => {
      setCreating(false);
      setCreated(token);
      setName('');
      void qc.invalidateQueries({ queryKey: coreKeys.tokens });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/api/me/tokens/${id}`),
    onSuccess: () => {
      setRevoking(null);
      void qc.invalidateQueries({ queryKey: coreKeys.tokens });
    },
  });
  const openCreate = () => {
    create.reset();
    setCreating(true);
  };
  const list = tokens.data?.tokens ?? [];
  return (
    <ListSection title={t('tokens.title')} description={t('tokens.description')}>
      <SettingsPageAction>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={openCreate}>
          {t('tokens.create')}
        </Button>
      </SettingsPageAction>
      {tokens.data?.tokens.length === 0 ? (
        <ListEmpty icon={<KeyRound />} title={t('tokens.emptyTitle')}>
          {t('tokens.empty')}
        </ListEmpty>
      ) : (
        list.length > 0 && (
          <ListGroup aria-label={t('tokens.title')}>
            {list.map((tk) => (
              <ListRow
                key={tk.id}
                leading={<KeyRound className="text-muted" aria-hidden />}
                title={tk.name}
                description={`${t('tokens.created', { date: formatDate(tk.createdAt) })} · ${tk.lastUsedAt ? t('tokens.lastUsed', { date: formatDateTime(tk.lastUsedAt) }) : t('tokens.unused')}`}
                actions={
                  <Button variant="ghost" size="icon" aria-label={t('tokens.revoke')} title={t('tokens.revoke')} onClick={() => setRevoking(tk)}>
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
        title={t('tokens.createTitle')}
        description={t('tokens.description')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreating(false)} disabled={create.isPending}>
              {t('tokens.cancel')}
            </Button>
            <Button type="submit" form={formId} variant="primary" disabled={!name.trim()} loading={create.isPending}>
              {t('tokens.create')}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label={t('tokens.name')} error={create.isError ? errorMessage(create.error) : undefined}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('tokens.namePlaceholder')} maxLength={80} data-autofocus />}
          </Field>
        </form>
      </Dialog>
      <Dialog open={created !== null} onClose={() => setCreated(null)} title={t('tokens.newTitle')} description={t('tokens.newDescription')}>
        <div className="flex gap-2">
          <Input readOnly value={created ?? ''} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
          <Button onClick={() => void copyWithToast(created ?? '', { copied: t('tokens.copied') })}>{t('tokens.copy')}</Button>
        </div>
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        loading={revoke.isPending}
        danger
        title={t('tokens.revokeConfirm')}
        description={t('tokens.revokeBody', { name: revoking?.name ?? '' })}
        confirmLabel={t('tokens.revoke')}
      />
    </ListSection>
  );
}
