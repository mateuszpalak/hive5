import { UserMinus } from 'lucide-react';
import type { OrgMembersResponse, OrgRole } from '@hive/contracts';
import { usePresence } from '@/lib/hooks';
import { lazyRecord } from '@/lib/i18n';
import { Avatar, Badge, Button, ConfirmDialog, Select, StatusMark, personStatus } from '@/ui';
import { ProfileTrigger } from '../profile/ProfileTrigger';
import { settingsMessages } from '../settings.messages';
import { useMemberActions } from './use-member-actions';

const ROLE_LABEL: Readonly<Record<OrgRole, string>> = lazyRecord(['owner', 'admin', 'member'], (r) => settingsMessages.t(`role.${r}`));

export function MemberRow({ m, canEdit, isOwner, canRemove }: { m: OrgMembersResponse['members'][number]; canEdit: boolean; isOwner: boolean; canRemove: boolean }) {
  const presence = usePresence(m.userId);
  const { removing, setRemoving, remove, change } = useMemberActions(m.userId);
  return (
    <li className="flex min-h-12 items-center gap-3 px-4 py-2">
      <ProfileTrigger target={{ kind: 'user', id: m.userId }} name={m.user.name} labelled className="-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 transition-colors hover:bg-hover">
        <Avatar name={m.user.name} src={m.user.avatarUrl} size="md" status={presence} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <span className="min-w-0 truncate">{m.user.name}</span>
            <StatusMark status={personStatus(m.user)} />
          </span>
          <span className="block truncate text-xs text-muted">{[m.user.title, m.user.email].filter(Boolean).join(' · ')}</span>
        </span>
      </ProfileTrigger>
      {canEdit && (isOwner || m.role !== 'owner') ? (
        <Select value={m.role} onChange={(e) => change.mutate(e.target.value as OrgRole)} className="w-40" disabled={change.isPending}>
          <option value="member">{ROLE_LABEL.member}</option>
          <option value="admin">{ROLE_LABEL.admin}</option>
          {isOwner && <option value="owner">{ROLE_LABEL.owner}</option>}
        </Select>
      ) : (
        <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[m.role]}</Badge>
      )}
      {canRemove && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={settingsMessages.t('member.removeLabel', { name: m.user.name })}
          title={settingsMessages.t('member.removeHint')}
          onClick={() => setRemoving(true)}
        >
          <UserMinus className="size-4" />
        </Button>
      )}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        danger
        title={settingsMessages.t('member.removeTitle', { name: m.user.name })}
        description={settingsMessages.t('member.removeDescription')}
        confirmLabel={settingsMessages.t('member.remove')}
      />
    </li>
  );
}
