import type { SupportContact } from '@hive/contracts';
import { z } from 'zod';
import type { AuthApi } from '../auth/guards.ts';
import type { SessionStore } from '../auth/sessions.ts';
import type { EventBus } from '../bus.ts';
import type { Db } from '../db.ts';
import type { Identity } from '../identity.ts';
import type { OrgInvites } from '../invites.ts';
import type { ProjectDeletion } from '../project-deletion.ts';
import type { RepoSourcePolicy } from '../repo-sources.ts';
import type { WsHub } from '../ws.ts';

export const uuid = z.string().uuid();
export const idParams = z.object({ id: uuid });

export interface CoreRoutesDeps {
  db: Db;
  auth: AuthApi;
  identity: Identity;
  invites: OrgInvites;
  sessions: SessionStore;
  bus: EventBus;
  hub: WsHub;
  version: string;
  serverUrl: string;
  support?: SupportContact;
  repoSources: RepoSourcePolicy;
  projectDeletion?: ProjectDeletion;
}
