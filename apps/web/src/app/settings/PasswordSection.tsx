import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, KeyRound } from 'lucide-react';
import { PASSWORD_MIN_LENGTH, errorMessage, passwordChangedSchema, passwordStatusSchema } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, Dialog, Field, ListGroup, ListRow, ListSection, toast } from '@/ui';
import { SecretInput } from '../first-run/SecretInput';
import { settingsMessages } from '../settings.messages';

export function PasswordSection() {
  const { t } = settingsMessages.useT();
  const [open, setOpen] = useState(false);
  const status = useQuery({ queryKey: coreKeys.password, queryFn: () => api.get('/api/me/password', passwordStatusSchema) });
  if (!status.data?.changeable) return null;
  return (
    <ListSection title={t('password.title')}>
      <ListGroup>
        <ListRow
          onClick={() => setOpen(true)}
          leading={<KeyRound className="text-muted" aria-hidden />}
          title={t('password.change')}
          description={t('password.hint')}
          meta={<ChevronRight className="size-4 text-subtle" aria-hidden />}
        />
      </ListGroup>
      {open && <ChangePasswordDialog onClose={() => setOpen(false)} />}
    </ListSection>
  );
}

function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const { t } = settingsMessages.useT();
  const qc = useQueryClient();
  const formId = useId();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [tooShort, setTooShort] = useState(false);
  const change = useMutation({
    mutationFn: () => api.post('/api/me/password', { currentPassword, newPassword }, passwordChangedSchema),
    onSuccess: () => {
      toast.success(t('password.changed'));
      void qc.invalidateQueries({ queryKey: coreKeys.tokens });
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const short = [...newPassword].length < PASSWORD_MIN_LENGTH;
    setTooShort(short);
    if (!short) change.mutate();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      persistent={change.isPending}
      title={t('password.change')}
      description={t('password.hint')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={change.isPending}>
            {t('password.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={!currentPassword || !newPassword} loading={change.isPending}>
            {t('password.change')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-3">
        <Field label={t('password.current')} error={change.isError ? errorMessage(change.error) : undefined}>
          {(p) => <SecretInput {...p} controlSize="md" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} data-autofocus />}
        </Field>
        <Field label={t('password.new')} help={t('password.rule', { min: PASSWORD_MIN_LENGTH })} error={tooShort ? t('password.rule', { min: PASSWORD_MIN_LENGTH }) : undefined}>
          {(p) => <SecretInput {...p} controlSize="md" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}
