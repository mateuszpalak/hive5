import { readFile } from 'node:fs/promises';
import { agentManifestSchema, type AgentManifest } from '@hive/plugin-sdk';
import { isGuideAgent, pendingAccessOf, withoutPendingAccess } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, parseRequest, resolveItemFile, sm } from '../../sdk.ts';
import type { AgentRowPatch } from './repo.ts';
import { agentPatchSchema, type AgentDetails, type AgentInput } from './types.ts';

type CatalogDefinition = AgentInput & Pick<AgentDetails, 'permissions' | 'skills' | 'apps'>;

export async function readAgentManifest(
  ctx: Pick<ModuleContext, 'log'>,
  input: { manifest: Record<string, unknown>; dir?: string | null },
): Promise<{ m: AgentManifest; definition: CatalogDefinition }> {
  const m = parseRequest(agentManifestSchema, input.manifest);
  let instructions = m.agent.instructions ?? '';
  if (!instructions && m.agent.instructionsFile && input.dir) {
    const file = await resolveItemFile(input.dir, m.agent.instructionsFile);
    if (!file.ok && file.reason !== 'missing') {
      ctx.log.warn({ slug: m.slug, entry: m.agent.instructionsFile, reason: file.reason }, 'agent instructionsFile is not a file inside the item directory; not installing it');
      throw badRequest(sm('instructionsfileOutsideItemDirectory'));
    }
    instructions = file.ok ? await readFile(file.path, 'utf8') : '';
  } else if (!instructions && input.dir) {
    const file = await resolveItemFile(input.dir, 'AGENT.md');
    if (file.ok) instructions = await readFile(file.path, 'utf8');
    else if (file.reason === 'outside') ctx.log.warn({ slug: m.slug, entry: 'AGENT.md' }, 'AGENT.md leaves the item directory; ignoring it');
  }
  const { avatar, role, persona, model, provider, skills, apps, permissions } = m.agent;
  return { m, definition: { name: m.name, avatar, role, description: m.description, persona, instructions, model, provider, skills, apps, permissions } };
}

export function catalogUpdateFor(existing: AgentDetails, definition: CatalogDefinition, version: string): AgentRowPatch {
  const patch = agentPatchSchema.parse({ ...definition, version }) as AgentRowPatch;
  if (isGuideAgent(existing)) return { ...patch, pendingAccess: null };
  return { ...patch, ...withoutPendingAccess(existing, definition), pendingAccess: pendingAccessOf(existing, { ...definition, version }) };
}
