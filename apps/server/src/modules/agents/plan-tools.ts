import { z } from 'zod';
import { MAX_PLAN_CHARS } from '@hive/contracts';
import { defineTool, type ToolDefinition, type ToolResult } from '@hive/plugin-sdk';

/**
 * PLQ-433 „Najpierw plan” (D35): what a plan-first run gets on top of its tools, on every runtime
 * (in-process Agent SDK, Hive5 Core and devices reach the same tools through `/mcp/run`):
 * - `submit_plan` — hands the finished plan over (Claude's `ExitPlanMode` ends up in the same place);
 * - every Hive5 / app tool that is not read-only refuses to run while the run is still planning,
 *   whatever the provider or runtime let through.
 */

export const PLAN_READ_ONLY_REFUSAL =
  'Tryb „Najpierw plan”: dopóki człowiek nie zatwierdzi planu, pracujesz tylko do odczytu — ta operacja jest zablokowana. Przekaż plan narzędziem ExitPlanMode albo submit_plan.';

/** what the agent hears back after handing the plan over */
export const PLAN_SUBMITTED_MESSAGE =
  'Plan został przekazany człowiekowi do akceptacji. Zakończ teraz turę jednym krótkim zdaniem (np. że czekasz na akceptację) i nie wykonuj żadnych dalszych kroków — po decyzji dostaniesz kolejną wiadomość w tej samej sesji.';

export type SubmitPlan = (markdown: string, source: 'exit_plan_mode' | 'submit_plan') => Promise<{ ok: boolean; message: string }>;

export function submitPlanTool(submit: SubmitPlan): ToolDefinition {
  return defineTool({
    name: 'submit_plan',
    description:
      'Tryb „Najpierw plan”: przekaż gotowy plan (markdown: cel, kroki, pliki, ryzyka, jak sprawdzisz wynik) człowiekowi do akceptacji. Do akceptacji pracujesz tylko do odczytu; po wywołaniu zakończ turę — decyzja (zatwierdzenie albo uwagi do poprawy) przyjdzie jako kolejna wiadomość.',
    // handing a plan over changes nothing; it must never itself need an approval
    readOnly: true,
    inputSchema: z.object({ plan: z.string().min(1).max(MAX_PLAN_CHARS).describe('pełny plan w markdown') }),
    handler: async (input): Promise<ToolResult> => {
      const r = await submit(input.plan, 'submit_plan');
      return r.ok ? { content: r.message } : { content: r.message, isError: true };
    },
  });
}

/** Non-read-only tools refuse while `planning()` says the run is still planning. */
export function guardToolsWhilePlanning(tools: readonly ToolDefinition[], planning: () => boolean): ToolDefinition[] {
  return tools.map((tool) =>
    tool.readOnly
      ? tool
      : {
          ...tool,
          handler: async (input, ctx) => (planning() ? { content: PLAN_READ_ONLY_REFUSAL, isError: true } : tool.handler(input, ctx)),
        },
  );
}

/** the plan text of a Claude `ExitPlanMode` call (`{ plan }`), or null */
export function exitPlanModeText(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const plan = (input as { plan?: unknown }).plan;
  return typeof plan === 'string' && plan.trim() ? plan : null;
}
