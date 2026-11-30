import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Mail, RotateCw, X } from 'lucide-react';
import { inviteJoinLink, type InviteRole, type OrgInvite, type OrgInviteResponse, type OrgInvitesResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, Select, toast } from '@/ui';

/**
 * PLQ-477: inviting people from Settings → Członkowie. An invite lets one e-mail sign in with
 * Google even without the server allowlist; the person joins with the invited role.
 */

export const INVITE_ROLE_LABEL: Record<InviteRole, string> = { member: 'Członek', admin: 'Administrator' };

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' });

/** the text an admin sends to the invited person (any messenger): steps, server address, deep link */
export function inviteMessage(opts: { orgName: string; email: string; serverUrl: string; expiresAt: string }): string {
  return [
    `Zapraszam Cię do zespołu „${opts.orgName}” w Hive5.`,
    '',
    `1. Pobierz aplikację Hive5 na komputer albo otwórz ${opts.serverUrl} w przeglądarce.`,
    `2. Przy pierwszym uruchomieniu aplikacji wpisz adres serwera: ${opts.serverUrl}`,
    `   (albo otwórz ten link, a aplikacja uzupełni go sama: ${inviteJoinLink(opts.serverUrl)})`,
    `3. Zaloguj się przez Google kontem ${opts.email}.`,
    '',
    `Zaproszenie jest ważne do ${fmtDate(opts.expiresAt)}.`,
  ].join('\n');
}

function copy(text: string) {
  void navigator.clipboard
    ?.writeText(text)
    .then(() => toast.success('Skopiowano zaproszenie'))
    .catch(() => toast.error('Nie udało się skopiować'));
}

const GOOGLE_TEST_MODE_HINT = 'Jeśli aplikacja Google OAuth tego serwera jest w trybie testowym, administrator serwera musi też dodać ten adres jako użytkownika testowego w Google Cloud Console.';

/** „Zaproś” dialog: e-mail and role, then the invite text to copy */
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
        title="Zaproszenie utworzone"
        description={`Wyślij ten tekst osobie ${created.invite.email}. Po zalogowaniu przez Google dołączy jako ${INVITE_ROLE_LABEL[created.invite.role].toLowerCase()}.`}
        footer={
          <>
            <Button variant="ghost" onClick={close}>
              Zamknij
            </Button>
            <Button variant="primary" icon={<Copy className="size-4" />} onClick={() => copy(text)} data-autofocus>
              Kopiuj zaproszenie
            </Button>
          </>
        }
      >
        <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-surface-2 p-3 text-xs">{text}</pre>
        <p className="mt-3 text-xs text-muted">{GOOGLE_TEST_MODE_HINT}</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Zaproś do zespołu"
      description="Zaproszona osoba może zalogować się przez Google, nawet jeśli jej adresu nie ma na liście dozwolonych serwera."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Anuluj
          </Button>
          <Button type="submit" form="org-invite-form" variant="primary" icon={<Mail className="size-4" />} loading={create.isPending} disabled={!email.trim()}>
            Zaproś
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
        <Field label="Adres e-mail (konto Google)" error={error} help={GOOGLE_TEST_MODE_HINT}>
          {(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ala@firma.example" autoFocus autoCapitalize="off" autoCorrect="off" />}
        </Field>
        <Field label="Rola">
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
    onError: (err) => toast.error('Nie udało się odnowić zaproszenia', { description: (err as Error).message }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/api/orgs/${orgId}/invites/${id}`),
    onSuccess: () => {
      setRevoking(null);
      refresh();
    },
    onError: (err) => toast.error('Nie udało się anulować zaproszenia', { description: (err as Error).message }),
  });
  const list = invites.data?.invites ?? [];
  if (list.length === 0) return null;
  const serverUrl = invites.data?.serverUrl ?? '';
  return (
    <section className="border-t border-border">
      <h3 className="px-4 pt-3 pb-1 text-xs font-semibold tracking-wide text-muted uppercase">Oczekujące zaproszenia</h3>
      <ul className="divide-y divide-border">
        {list.map((inv) => (
          <li key={inv.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
            <Mail className="size-4 shrink-0 text-muted" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium">
                <span className="min-w-0 truncate">{inv.email}</span>
                <Badge>{INVITE_ROLE_LABEL[inv.role]}</Badge>
                {inv.expired && <Badge tone="warning">Wygasło</Badge>}
              </p>
              <p className="truncate text-xs text-muted">
                {[inv.invitedBy ? `zaprasza ${inv.invitedBy.name}` : null, inv.expired ? `wygasło ${fmtDate(inv.expiresAt)}` : `ważne do ${fmtDate(inv.expiresAt)}`].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="flex items-center gap-1">
              {!inv.expired && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Kopiuj zaproszenie"
                  title="Kopiuj zaproszenie"
                  onClick={() => copy(inviteMessage({ orgName, email: inv.email, serverUrl, expiresAt: inv.expiresAt }))}
                >
                  <Copy className="size-4" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Wyślij ponownie"
                title="Wyślij ponownie (odnawia ważność i kopiuje zaproszenie)"
                loading={resend.isPending && resend.variables === inv.id}
                icon={<RotateCw className="size-4" />}
                onClick={() => resend.mutate(inv.id)}
              />
              <Button variant="ghost" size="icon-sm" aria-label="Anuluj zaproszenie" title="Anuluj zaproszenie" onClick={() => setRevoking(inv)}>
                <X className="size-4" />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        loading={revoke.isPending}
        danger
        title="Anulować zaproszenie?"
        description={`Adres ${revoking?.email ?? ''} nie zaloguje się już dzięki temu zaproszeniu.`}
        confirmLabel="Anuluj zaproszenie"
      />
    </section>
  );
}
