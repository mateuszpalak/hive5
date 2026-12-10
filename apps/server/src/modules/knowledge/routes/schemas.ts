import { z } from 'zod';
import { searchOptionsSchema, type KnowledgeScope } from '@hive/contracts';
import { MAX_BODY, MAX_TITLE } from '../service.ts';
import { ALL_DOC_TYPES, SCOPE_KINDS } from '../types.ts';

export const uuid = z.string().uuid();
export const idParams = z.object({ id: uuid });
export const versionParams = z.object({ id: uuid, version: z.coerce.number().int().positive() });
export const projectParams = z.object({ projectId: uuid });
export const repoParams = z.object({ repoId: uuid });
export const docType = z.enum(ALL_DOC_TYPES);
export const scopeKind = z.enum(SCOPE_KINDS);
export const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (v) =>
      typeof v === 'string' && v
        ? v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    z.array(item).optional(),
  );

export const scopeInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('org') }),
  z.object({ kind: z.literal('project'), projectId: uuid }),
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('agent'), agentId: uuid }),
]);
export type ScopeInput = z.infer<typeof scopeInputSchema>;

export function toKnowledgeScope(input: ScopeInput, orgId: string, userId: string): KnowledgeScope {
  switch (input.kind) {
    case 'org':
      return { kind: 'org', orgId };
    case 'project':
      return { kind: 'project', orgId, projectId: input.projectId };
    case 'user':
      return { kind: 'user', orgId, userId };
    case 'agent':
      return { kind: 'agent', orgId, agentId: input.agentId };
  }
}

export const tagsSchema = z.array(z.string().max(60)).max(50);

export const createDocSchema = z.object({
  scope: scopeInputSchema,
  type: docType.default('note'),
  title: z.string().trim().min(1).max(MAX_TITLE),
  body: z.string().max(MAX_BODY).default(''),
  tags: tagsSchema.default([]),
  links: z.array(uuid).max(200).default([]),
  message: z.string().max(500).optional(),
});

export const updateDocSchema = z.object({
  scope: scopeInputSchema.optional(),
  type: docType.optional(),
  title: z.string().trim().min(1).max(MAX_TITLE).optional(),
  body: z.string().max(MAX_BODY).optional(),
  tags: tagsSchema.optional(),
  links: z.array(uuid).max(200).optional(),
  expectedVersion: z.number().int().positive().optional(),
  message: z.string().max(500).optional(),
});

export const memoryOwnerQuery = z.object({ agentId: uuid.optional() });

export const searchOptions = searchOptionsSchema.extend({ mode: searchOptionsSchema.shape.mode.removeDefault().optional() });

export function strip<T extends Record<string, unknown>>(obj: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as never;
}
