import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { orgMembersResponseSchema } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, ListGroup, ListSection } from '@/ui';
import { InviteDialog, PendingInvites } from '../OrgInvites';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';
import { SettingsPageAction } from './header-actions';
import { MemberRow } from './MemberRow';

export function useOrgMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: coreKeys.members(org.id), queryFn: () => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema) });
}

export function OrgPanel() {
  const { org, user, hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const isOwner = hasRole('owner');
  const [inviting, setInviting] = useState(false);
  const members = useOrgMembers();
  return (
    <div className="space-y-5">
      <ListSection
        title={
          <>
            {org.name}
            {members.data && <span className="text-xs font-normal text-subtle tabular-nums">{settingsMessages.t('org.memberCount', { count: members.data.members.length })}</span>}
          </>
        }
        description={isAdmin ? settingsMessages.t('org.descriptionInvite') : settingsMessages.t('org.description')}
      >
        {isAdmin && (
          <SettingsPageAction>
            <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)}>
              {settingsMessages.t('org.invite')}
            </Button>
          </SettingsPageAction>
        )}
        <ListGroup aria-label={settingsMessages.t('org.members')}>
          {members.data?.members.map((m) => (
            <MemberRow key={m.userId} m={m} canEdit={isAdmin} isOwner={isOwner} canRemove={isAdmin && m.userId !== user.id && (isOwner || m.role !== 'owner')} removeSlot={isAdmin} />
          ))}
        </ListGroup>
      </ListSection>
      {isAdmin && <PendingInvites orgId={org.id} orgName={org.name} />}
      {isAdmin && <InviteDialog open={inviting} onClose={() => setInviting(false)} orgId={org.id} orgName={org.name} />}
    </div>
  );
}
