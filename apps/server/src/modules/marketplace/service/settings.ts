import { isPermanentItem, type Id, type Json, type JsonObject } from '@hive/contracts';
import { badRequest, conflict, notFound, sm } from '../../../sdk.ts';
import { itemKey, type CatalogKind } from '../kinds.ts';
import { revealSettings } from '../secrets.ts';
import type { InstallationView } from '../types.ts';
import type { MarketplaceDeps } from './deps.ts';
import { asInstallation, view, type InstallationRow } from './views.ts';

type SettingsInput = { orgId: Id; kind: CatalogKind; slug: string; patch: Record<string, Json | undefined>; actingUserId: Id; readerId?: Id };

export function createInstallationSettings(deps: Pick<MarketplaceDeps, 'ctx' | 'db' | 'bus' | 'log' | 'box' | 'orgIndex' | 'getRow' | 'settingsFieldsFor'>) {
  const { ctx, db, bus, log, box, orgIndex, getRow, settingsFieldsFor } = deps;

  return {
    async setEnabled({ orgId, kind, slug, enabled, actingUserId }: { orgId: Id; kind: CatalogKind; slug: string; enabled: boolean; actingUserId: Id }): Promise<InstallationView> {
      if (!enabled && isPermanentItem({ kind, slug })) throw conflict(sm('permanentItemStays'));
      const [row] = await db<InstallationRow[]>`
        UPDATE installations SET enabled = ${enabled} WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug} RETURNING *`;
      if (!row) throw notFound(sm('itemNotInstalled', { slug }));
      const index = await orgIndex(orgId);
      const installation = view(row, index);
      await bus.emit('marketplace.settings.updated', { installation: asInstallation(installation), updatedBy: actingUserId }, { audience: { org: orgId } });
      await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: enabled ? 'marketplace.enable' : 'marketplace.disable', target: itemKey(kind, slug) });
      return installation;
    },

    async settingsFields({ orgId, kind, slug }: { orgId: Id; kind: CatalogKind; slug: string }) {
      const row = await getRow(orgId, kind, slug);
      return settingsFieldsFor(orgId, kind, slug, row?.version);
    },

    async updateSettings({ orgId, kind, slug, patch, actingUserId, readerId }: SettingsInput): Promise<InstallationView> {
      const row = await getRow(orgId, kind, slug);
      if (!row) throw notFound(sm('itemNotInstalled', { slug }));
      const fields = await settingsFieldsFor(orgId, kind, slug, row.version);
      const byKey = new Map(fields.map((f) => [f.key, f]));
      const next: JsonObject = { ...row.settings };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        const field = byKey.get(key);
        if (!field) throw badRequest(sm('unknownSetting', { key }));
        if (value === null || value === '') {
          delete next[key];
          continue;
        }
        switch (field.type) {
          case 'secret':
            if (typeof value !== 'string') throw badRequest(sm('expectedText', { label: field.label }));
            next[key] = box.encrypt(value);
            break;
          case 'number': {
            const n = typeof value === 'number' ? value : Number(value);
            if (!Number.isFinite(n)) throw badRequest(sm('expectedNumber', { label: field.label }));
            next[key] = n;
            break;
          }
          case 'boolean':
            if (typeof value !== 'boolean') throw badRequest(sm('expectedYesNoValue', { label: field.label }));
            next[key] = value;
            break;
          case 'select':
            if (typeof value !== 'string' || (field.options && !field.options.some((o) => o.value === value))) throw badRequest(sm('valueNotAllowed', { label: field.label }));
            next[key] = value;
            break;
          case 'url':
            if (typeof value !== 'string' || !URL.canParse(value)) throw badRequest(sm('invalidUrl', { label: field.label }));
            next[key] = value;
            break;
          case 'string':
            if (typeof value !== 'string') throw badRequest(sm('expectedText', { label: field.label }));
            next[key] = value;
            break;
          case 'project': {
            const project = typeof value === 'string' ? await ctx.identity.getProject(value).catch(() => null) : null;
            if (!project || project.orgId !== orgId) throw badRequest(sm('chooseProjectOrganization', { label: field.label }));
            next[key] = value;
            break;
          }
          case 'channel': {
            const chat = ctx.services.optional('chat');
            const channel = chat && typeof value === 'string' ? await chat.getChannel(value).catch(() => null) : null;
            if (!channel || channel.orgId !== orgId || channel.kind === 'dm' || channel.kind === 'group_dm') throw badRequest(sm('chooseChannelOrganization', { label: field.label }));
            if (readerId && !(await chat!.canRead(readerId, channel.id))) throw badRequest(sm('channelNotReadable', { label: field.label }));
            next[key] = value;
            break;
          }
        }
      }
      const [updated] = await db<InstallationRow[]>`UPDATE installations SET settings = ${db.json(next)} WHERE id = ${row.id} RETURNING *`;
      const installation = view(updated!, await orgIndex(orgId));
      await bus.emit('marketplace.settings.updated', { installation: asInstallation(installation), updatedBy: actingUserId }, { audience: { org: orgId } });
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: actingUserId },
        action: 'marketplace.settings',
        target: itemKey(kind, slug),
        data: { keys: Object.keys(patch) },
      });
      return installation;
    },

    async getAppSettings({ orgId, slug }: { orgId: Id; slug: string }) {
      const row = (await getRow(orgId, 'app', slug)) ?? (await getRow(orgId, 'provider', slug));
      if (!row) return null;
      return revealSettings(box, row.settings, (key, err) => log.warn({ err, slug, key }, 'cannot decrypt setting'));
    },
  };
}
