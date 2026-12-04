import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Mail, RotateCw, X } from 'lucide-react';
import { inviteJoinLink, type InviteRole, type OrgInvite, type OrgInviteResponse, type OrgInvitesResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { formatDate, lazyRecord } from '@/lib/i18n';
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, ListGroup, ListRow, Select, toast } from '@/ui';
import { settingsMessages } from './settings.messages';

const { t } = settingsMessages;

/**
 * PLQ-477: inviting people from Settings → Members. An invite lets one e-mail sign in with
 * Google even without the server allowlist; the person joins with the invited role.
 */

export const INVITE_ROLE_LABEL: Readonly<Record<InviteRole, string>> = lazyRecord(['member', 'admin'], (r) => t(`invite.role.${r}`));

const fmtDate = (iso: string) => formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });

/** the text an admin sends to the invited person (any messenger): steps, server address, deep link */
export function inviteMessage(opts: { orgName: string; email: string; serverUrl: string; expiresAt: string }): string {
  return [
    t('invite.msg.intro', { org: opts.orgName }),
    '',
    t('invite.msg.step1', { url: opts.serverUrl }),
    t('invite.msg.step2', { url: opts.serverUrl }),
    t('invite.msg.step2link', { link: inviteJoinLink(opts.serverUrl) }),
    t('invite.msg.step3', { email: opts.email }),
    '',
    t('invite.msg.valid', { date: fmtDate(opts.expiresAt) }),
  ].join('\n');
}

function copy(text: string) {
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast.success(t('invite.copied')))
    .catch(() => toast.error(t('invite.copyFailed')));
}

/** "Invite" dialog: e-mail and role, then the invite text to copy */
export function InviteDialog({ open, onClose, orgId, orgName }: { open: boolean; onClose: () => void; orgId: string; orgName: string }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('member');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<OrgInviteResponse | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<OrgInviteResponse>(`/api/orgs/${orgId}/invites`, { email, role }),
    onSuccess: (res) => {
      setCreated(res);
      void qc.invalidateQueries({ queryKey: coreKeys.invites(orgId) });
    },
    onError: (err) => setError((err as Error).message),
  });
  const close = () => {
    setEmail('');
    setRole('member');
    setError(null);
    setCreated(null);
    onClose();
  };

  if (created) {
    const text = inviteMessage({ orgName, email: created.invite.email, serverUrl: created.serverUrl, expiresAt: created.invite.expiresAt });
    return (
      <Dialog
        open={open}
        onClose={close}
        title={t('invite.created.title')}
        description={t('invite.created.description', { email: created.invite.email, role: INVITE_ROLE_LABEL[created.invite.role].toLowerCase() })}
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              {t('invite.close')}
            </Button>
            <Button variant="primary" icon={<Copy className="size-4" />} onClick={() => copy(text)} data-autofocus>
              {t('invite.copy')}
            </Button>
          </>
        }
      >
        <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-surface-2 p-3 text-xs">{text}</pre>
        <p className="mt-3 text-xs text-muted">{t('invite.googleTestHint')}</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('invite.title')}
      description={t('invite.description')}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t('invite.cancel')}
          </Button>
          <Button type="submit" form="org-invite-form" variant="primary" icon={<Mail className="size-4" />} loading={create.isPending} disabled={!email.trim()}>
            {t('invite.submit')}
          </Button>
        </>
      }
    >
      <form
        id="org-invite-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          create.mutate();
        }}
      >
        <Field label={t('invite.email')} error={error} help={t('invite.googleTestHint')}>
          {(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('invite.emailPlaceholder')} autoFocus autoCapitalize="off" autoCorrect="off" />}
        </Field>
        <Field label={t('invite.role')}>
          {(p) => (
            <Select {...p} value={role} onChange={(e) => setRole(e.target.value as InviteRole)}>
              <option value="member">{INVITE_ROLE_LABEL.member}</option>
              <option value="admin">{INVITE_ROLE_LABEL.admin}</option>
            </Select>
          )}
        </Field>
      </form>
    </Dialog>
  );
}

/** pending invites with copy, resend and cancel (owners and admins) */
export function PendingInvites({ orgId, orgName }: { orgId: string; orgName: string }) {
  const qc = useQueryClient();
  const invites = useQuery({ queryKey: coreKeys.invites(orgId), queryFn: () => api.get<OrgInvitesResponse>(`/api/orgs/${orgId}/invites`) });
  const [revoking, setRevoking] = useState<OrgInvite | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: coreKeys.invites(orgId) });
  const resend = useMutation({
    mutationFn: (id: string) => api.post<OrgInviteResponse>(`/api/orgs/${orgId}/invites/${id}/resend`),
    onSuccess: (res) => {
      refresh();
      copy(inviteMessage({ orgName, email: res.invite.email, serverUrl: res.serverUrl, expiresAt: res.invite.expiresAt }));
    },
    onError: (err) => toast.error(t('invite.resendFailed'), { description: (err as Error).message }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/api/orgs/${orgId}/invites/${id}`),
    onSuccess: () => {
      setRevoking(null);
      refresh();
    },
    onError: (err) => toast.error(t('invite.revokeFailed'), { description: (err as Error).message }),
  });
  const list = invites.data?.invites ?? [];
  if (list.length === 0) return null;
  const serverUrl = invites.data?.serverUrl ?? '';
  return (
    <>
      <ListGroup label={t('invite.pending')}>
        {list.map((inv) => (
          <ListRow
            key={inv.id}
            leading={<Mail className="text-muted" aria-hidden />}
            title={inv.email}
            titleExtra={
              <>
                <Badge>{INVITE_ROLE_LABEL[inv.role]}</Badge>
                {inv.expired && <Badge tone="warning">{t('invite.expired')}</Badge>}
              </>
            }
            description={[
              inv.invitedBy ? t('invite.invitedBy', { name: inv.invitedBy.name }) : null,
              inv.expired ? t('invite.expiredOn', { date: fmtDate(inv.expiresAt) }) : t('invite.validUntil', { date: fmtDate(inv.expiresAt) }),
            ]
              .filter(Boolean)
              .join(' · ')}
            actions={
              <>
                {!inv.expired && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('invite.copy')}
                    title={t('invite.copy')}
                    onClick={() => copy(inviteMessage({ orgName, email: inv.email, serverUrl, expiresAt: inv.expiresAt }))}
                  >
                    <Copy className="size-4" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('invite.resend')}
                  title={t('invite.resendHint')}
                  loading={resend.isPending && resend.variables === inv.id}
                  icon={<RotateCw className="size-4" />}
                  onClick={() => resend.mutate(inv.id)}
                />
                <Button variant="ghost" size="icon-sm" aria-label={t('invite.revoke')} title={t('invite.revoke')} onClick={() => setRevoking(inv)}>
                  <X className="size-4" />
                </Button>
              </>
            }
          />
        ))}
      </ListGroup>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        loading={revoke.isPending}
        danger
        title={t('invite.revokeTitle')}
        description={t('invite.revokeDescription', { email: revoking?.email ?? '' })}
        confirmLabel={t('invite.revoke')}
      />
    </>
  );
}
