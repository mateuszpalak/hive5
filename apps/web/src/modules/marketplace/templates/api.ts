import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  channelPinsResponseSchema,
  channelTemplatePreviewResponseSchema,
  channelTemplatesResponseSchema,
  channelUnpinResponseSchema,
  createFromTemplateResultSchema,
  type ChannelPinsResponse,
  type CreateChannelFromTemplateBody,
  type Id,
} from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { mkKeys } from '../api';

const B = '/api/marketplace';

export const templateKeys = {
  list: (orgId: Id) => [...mkKeys.all(orgId), 'channel-templates'] as const,
  preview: (orgId: Id, input: CreateChannelFromTemplateBody) => [...mkKeys.all(orgId), 'channel-template-preview', input] as const,
  pins: (orgId: Id, channelId: Id) => [...mkKeys.all(orgId), 'channel-pins', channelId] as const,
};

export function useChannelTemplates(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: templateKeys.list(org.id),
    queryFn: () => api.get(`${B}/channel-templates`, channelTemplatesResponseSchema).then((r) => r.templates),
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

export function useTemplatePreview(input: CreateChannelFromTemplateBody | null) {
  const { org } = useSession();
  const debounced = useDebounced(input, 250);
  return useQuery({
    queryKey: templateKeys.preview(org.id, debounced ?? { slug: '', projectId: null, variables: {} }),
    queryFn: () => api.post(`${B}/channel-templates/preview`, debounced, channelTemplatePreviewResponseSchema).then((r) => r.preview),
    enabled: debounced !== null,
    placeholderData: (prev) => prev,
  });
}

export function useCreateFromTemplate() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (input: CreateChannelFromTemplateBody) => api.post(`${B}/channels/from-template`, input, createFromTemplateResultSchema),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: mkKeys.all(org.id) });
    },
  });
}

export function useChannelPins(channelId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('marketplace.channel.pins.changed', (p) => {
    if (p.channelId !== channelId) return;
    qc.setQueryData<ChannelPinsResponse>(templateKeys.pins(org.id, channelId), (prev) => (prev ? { ...prev, pins: p.pins } : prev));
  });
  return useQuery({
    queryKey: templateKeys.pins(org.id, channelId),
    queryFn: () => api.get(`${B}/channels/${channelId}/pins`, channelPinsResponseSchema),
    staleTime: 60_000,
    retry: false,
  });
}

export function useUnpin(channelId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pinId: Id) => api.delete(`${B}/channels/${channelId}/pins/${pinId}`, channelUnpinResponseSchema),
    onSuccess: ({ pins }) => qc.setQueryData<ChannelPinsResponse>(templateKeys.pins(org.id, channelId), (prev) => (prev ? { ...prev, pins } : prev)),
  });
}
