import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CanvasDocument, ChannelTemplateType, ChannelTemplateVariable, Id } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { mkKeys } from '../api';

/** Wire types of apps/server/src/modules/marketplace/template-channels.ts */

export interface TemplateVariableView extends ChannelTemplateVariable {
  builtin: boolean;
}

export interface ChannelTemplateView {
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  source: 'builtin' | 'org';
  latestVersion: string;
  installedVersion: string | null;
  enabled: boolean;
  type: ChannelTemplateType;
  visibility: 'public' | 'private';
  namePattern: string;
  topic: string;
  ttlDays: number | null;
  variables: TemplateVariableView[];
  canvas: { title: string; body: string } | null;
  agents: { slug: string; name: string }[];
  workflows: { slug: string; name: string }[];
  automations: { slug: string; name: string }[];
}

export interface RenderedTemplate {
  channelName: string;
  topic: string;
  canvas: { title: string; body: string } | null;
  missing: string[];
}

export interface ChannelPinView {
  id: Id;
  channelId: Id;
  kind: 'workflow' | 'automation';
  slug: string;
  refId: Id | null;
  label: string;
  position: number;
}

export interface TemplateInstanceView {
  slug: string;
  version: string;
  name: string;
  icon: string | null;
  createdAt: string;
}

export interface CreateFromTemplateResult {
  channel: { id: Id; name: string };
  canvas: CanvasDocument | null;
  pins: ChannelPinView[];
  agents: { slug: string; id: Id | null }[];
  ttlDays: number | null;
  warnings: string[];
}

export interface CreateFromTemplateInput {
  slug: string;
  projectId: Id | null;
  variables: Record<string, string>;
  /** creator's IANA time zone — the server renders {{date}} as today there */
  timeZone?: string;
  name?: string;
}

declare module '@hive/contracts' {
  interface HiveEventMap {
    /** pins of a channel changed (server: marketplace/template-channels.ts) */
    'marketplace.channel.pins.changed': { channelId: Id; pins: ChannelPinView[] };
  }
}

const B = '/api/marketplace';

export const templateKeys = {
  list: (orgId: Id) => [...mkKeys.all(orgId), 'channel-templates'] as const,
  preview: (orgId: Id, input: CreateFromTemplateInput) => [...mkKeys.all(orgId), 'channel-template-preview', input] as const,
  pins: (orgId: Id, channelId: Id) => [...mkKeys.all(orgId), 'channel-pins', channelId] as const,
};

export function useChannelTemplates(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: templateKeys.list(org.id),
    queryFn: () => api.get<{ templates: ChannelTemplateView[] }>(`${B}/channel-templates`).then((r) => r.templates),
    enabled,
  });
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Server-rendered name / topic / canvas for the form values (debounced). */
export function useTemplatePreview(input: CreateFromTemplateInput | null) {
  const { org } = useSession();
  const debounced = useDebounced(input, 250);
  return useQuery({
    queryKey: templateKeys.preview(org.id, debounced ?? { slug: '', projectId: null, variables: {} }),
    queryFn: () => api.post<{ preview: RenderedTemplate }>(`${B}/channel-templates/preview`, debounced).then((r) => r.preview),
    enabled: debounced !== null,
    placeholderData: (prev) => prev,
  });
}

export function useCreateFromTemplate() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (input: CreateFromTemplateInput) => api.post<CreateFromTemplateResult>(`${B}/channels/from-template`, input),
    onSuccess: () => {
      // a template may have been installed on the way; the new channel shows up through chat events
      void qc.invalidateQueries({ queryKey: mkKeys.all(org.id) });
    },
  });
}

export function useChannelPins(channelId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('marketplace.channel.pins.changed', (p) => {
    if (p.channelId !== channelId) return;
    qc.setQueryData<{ pins: ChannelPinView[]; template: TemplateInstanceView | null }>(templateKeys.pins(org.id, channelId), (prev) => (prev ? { ...prev, pins: p.pins } : prev));
  });
  return useQuery({
    queryKey: templateKeys.pins(org.id, channelId),
    queryFn: () => api.get<{ pins: ChannelPinView[]; template: TemplateInstanceView | null }>(`${B}/channels/${channelId}/pins`),
    staleTime: 60_000,
    retry: false,
  });
}

export function useUnpin(channelId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pinId: Id) => api.delete<{ pins: ChannelPinView[] }>(`${B}/channels/${channelId}/pins/${pinId}`),
    onSuccess: ({ pins }) =>
      qc.setQueryData<{ pins: ChannelPinView[]; template: TemplateInstanceView | null }>(templateKeys.pins(org.id, channelId), (prev) => (prev ? { ...prev, pins } : prev)),
  });
}
