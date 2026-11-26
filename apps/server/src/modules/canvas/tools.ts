import { z } from 'zod';
import { CANVAS_MAX_BYTES, CANVAS_MCP_TOOLS, type Actor, type CanvasDocument, type Id } from '@hive/contracts';
import { defineTool, type ToolDefinition, type ToolResult } from '@hive/plugin-sdk';
import { HttpError } from '../../sdk.ts';
import type { CanvasServiceImpl } from './service.ts';
import type { CanvasAgentToolsInput } from './types.ts';

/** `canvas_append` (CANVAS_MCP_TOOLS.append). */
export const CANVAS_APPEND_TOOL = CANVAS_MCP_TOOLS.append;

const ok = (value: unknown): ToolResult => ({ content: JSON.parse(JSON.stringify(value ?? null)) as never });
const fail = (message: string): ToolResult => ({ content: message, isError: true });

const channelIdArg = z.string().uuid().optional().describe('kanał (domyślnie kanał, w którym działasz)');

function summary(c: CanvasDocument) {
  return { channelId: c.channelId, title: c.title, revision: c.revision, updatedAt: c.updatedAt, updatedBy: c.updatedBy };
}

/**
 * Agent tools of the channel canvas. The run acts for `actingUserId`: reads need their read access
 * to the channel, writes their write access (archived channels are read-only). Writes are recorded
 * as the agent.
 */
export function buildCanvasTools(service: CanvasServiceImpl, input: CanvasAgentToolsInput): ToolDefinition[] {
  const agent: Actor = { kind: 'agent', id: input.agentId };

  const resolve = async (channelId: Id | undefined, mode: 'read' | 'write'): Promise<Id | ToolResult> => {
    const id = channelId ?? input.channelId ?? null;
    if (!id) return fail('Nie wiem, o który kanał chodzi — podaj channelId.');
    if (!(await service.orgEnabled(input.orgId))) return fail('Dokument kanału jest wyłączony w tej organizacji.');
    try {
      const channel = mode === 'read' ? await service.assertRead(input.actingUserId, id, input.orgId) : await service.assertWrite(input.actingUserId, id, input.orgId);
      if (input.onlyRunChannelOrPublic && id !== input.channelId && channel.kind !== 'public') {
        return fail('Ten przebieg ma dostęp tylko do dokumentu swojej rozmowy i kanałów publicznych — uruchomił go webhook, zdarzenie albo ktoś inny niż właściciel.');
      }
      return id;
    } catch (err) {
      return fail(err instanceof HttpError ? err.message : 'Brak dostępu do kanału.');
    }
  };

  const guard = async (fn: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await fn();
    } catch (err) {
      return fail(err instanceof HttpError ? err.message : `Błąd dokumentu kanału: ${(err as Error).message}`);
    }
  };

  return [
    defineTool({
      name: CANVAS_MCP_TOOLS.get,
      description:
        'Przeczytaj dokument kanału (canvas): wspólną notatkę markdown kanału — plan, ustalenia, oś czasu. Zwraca treść i numer wersji (revision); podaj go potem jako expectedRevision w canvas_set.',
      readOnly: true,
      inputSchema: z.object({ channelId: channelIdArg }),
      handler: async ({ channelId }) =>
        guard(async () => {
          const id = await resolve(channelId, 'read');
          if (typeof id !== 'string') return id;
          const c = await service.get(id);
          return ok({ ...summary(c), body: c.body });
        }),
    }),
    defineTool({
      name: CANVAS_MCP_TOOLS.set,
      description:
        'Zastąp całą treść dokumentu kanału (markdown). Wymaga expectedRevision z canvas_get: jeśli ktoś zmienił dokument w międzyczasie, zapis zostanie odrzucony i dostaniesz aktualną wersję — połącz zmiany i spróbuj ponownie. Do dopisania kilku linii użyj canvas_append.',
      readOnly: false,
      inputSchema: z.object({
        channelId: channelIdArg,
        body: z.string().max(CANVAS_MAX_BYTES).describe('pełna nowa treść dokumentu (markdown)'),
        title: z.string().max(200).optional().describe('tytuł dokumentu (bez zmian, gdy pominięty)'),
        expectedRevision: z.number().int().min(0).describe('revision z canvas_get, na której opierasz zmianę'),
      }),
      handler: async ({ channelId, body, title, expectedRevision }) =>
        guard(async () => {
          const id = await resolve(channelId, 'write');
          if (typeof id !== 'string') return id;
          const res = await service.set(id, { body, expectedRevision, ...(title !== undefined ? { title } : {}) }, agent);
          if (!res.ok) {
            return {
              isError: true,
              content: ok({
                error: 'canvas_conflict',
                message: `Dokument zmienił się w międzyczasie (oczekiwano wersji ${expectedRevision}, aktualna: ${res.conflict.current.revision}). Połącz swoje zmiany z aktualną treścią i zapisz z expectedRevision=${res.conflict.current.revision}.`,
                current: { ...summary(res.conflict.current), body: res.conflict.current.body },
              }).content,
            } as ToolResult;
          }
          return ok({ saved: true, ...summary(res.canvas) });
        }),
    }),
    defineTool({
      name: CANVAS_APPEND_TOOL,
      description:
        'Dopisz markdown na końcu dokumentu kanału albo na końcu sekcji o podanym nagłówku (np. section: "Oś czasu"; brakująca sekcja zostanie dodana). Nie wymaga numeru wersji — bezpieczne przy równoczesnej pracy kilku osób.',
      readOnly: false,
      inputSchema: z.object({
        channelId: channelIdArg,
        text: z.string().min(1).max(20_000).describe('markdown do dopisania, np. "- 14:05 wdrożono poprawkę"'),
        section: z.string().max(200).optional().describe('nagłówek sekcji, do której dopisać'),
      }),
      handler: async ({ channelId, text, section }) =>
        guard(async () => {
          const id = await resolve(channelId, 'write');
          if (typeof id !== 'string') return id;
          const c = await service.append(id, { text, section: section ?? null }, agent);
          return ok({ saved: true, ...summary(c) });
        }),
    }),
  ];
}
