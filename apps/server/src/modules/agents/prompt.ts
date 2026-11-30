import { AGENT_REPLY_STYLE_PROMPT, repoMapLine, type AgentPermissionMode, type AgentReplyStyle, type AgentRunContext, type Id, type MemoryItem, type ProjectRepo } from '@hive/contracts';

/** Everything the system prompt is built from (gathered by the runner, pure here for testing). */
export interface PromptInput {
  agent: {
    name: string;
    role: string;
    description: string;
    persona: string;
    traits: string[];
    instructions: string;
    permissions: AgentPermissionMode;
  };
  user: { name: string; email?: string } | null;
  org: { name: string } | null;
  project: { name: string; description?: string; githubRepo?: string | null } | null;
  /** PLQ-453 (D36): the project's repositories (the map in the prompt is data, not authority) */
  repos?: Pick<ProjectRepo, 'id' | 'slug' | 'name' | 'role' | 'description' | 'githubRepo' | 'defaultBranch'>[];
  task?: { number?: number; title: string; description?: string; status?: string } | null;
  /** merged org + project guidelines markdown */
  guidelines: string;
  userMemories: MemoryItem[];
  agentMemories: MemoryItem[];
  context: AgentRunContext;
  skills: { name: string; description: string }[];
  tools: { name: string; description: string }[];
  workspace: { cwd: string; kind: 'worktree' | 'scratch' | 'custom'; branch?: string | null; repoId?: Id };
  /** „Prosto / Technicznie” of the person who triggered the run (Ustawienia → profil); null = not set */
  replyStyle?: AgentReplyStyle | null;
  /** U5: questions agents already asked the person behind the run (compact list), null = none */
  openQuestions?: { personName: string; text: string } | null;
  now?: Date;
}

const PERMISSION_TEXT: Record<AgentPermissionMode, string> = {
  read_only: 'Działasz w trybie **tylko do odczytu**: możesz czytać i analizować, ale nie zmieniasz plików ani stanu systemów.',
  ask_first:
    'Działasz w trybie **pytaj najpierw**: operacje ze skutkami ubocznymi (zapis plików, polecenia, zmiany w zadaniach czy integracjach) wymagają akceptacji człowieka — zostanie o nią poproszony automatycznie.',
  full: 'Masz **pełne uprawnienia** w swoim workspace. Działaj odpowiedzialnie i opisuj, co zmieniasz.',
};

const MAX_MEMORIES = 20;
const MAX_TRANSCRIPT = 30_000;

function section(title: string, body: string | null | undefined): string {
  const text = body?.trim();
  return text ? `## ${title}\n\n${text}` : '';
}

function bullets(items: string[]): string {
  return items.map((i) => `- ${i.replace(/\s+/g, ' ').trim()}`).join('\n');
}

/** System prompt appended to Claude Code's preset: identity, persona, rules, memory, context. */
export function buildSystemPrompt(input: PromptInput): string {
  const { agent } = input;
  const identity = [
    `Jesteś **${agent.name}**${agent.role ? ` — ${agent.role}` : ''}, agentem AI w Hive5: wspólnej przestrzeni zespołu ludzi i agentów.`,
    agent.description,
    input.org ? `Organizacja: ${input.org.name}.` : '',
    input.user ? `Działasz w imieniu: ${input.user.name}${input.user.email ? ` <${input.user.email}>` : ''}.` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const persona = [agent.traits.length ? `Cechy: ${agent.traits.join(', ')}.` : '', agent.persona].filter(Boolean).join('\n\n');

  const ctxLines: string[] = [];
  const repos = input.repos ?? [];
  const workRepo = input.workspace.repoId ? repos.find((r) => r.id === input.workspace.repoId) : undefined;
  if (input.project) {
    // with project_repos the map below lists the repositories; the legacy single repo only without it
    ctxLines.push(`Projekt: **${input.project.name}**${!repos.length && input.project.githubRepo ? ` (repozytorium ${input.project.githubRepo})` : ''}`);
    if (input.project.description) ctxLines.push(`Opis projektu: ${input.project.description}`);
  }
  if (repos.length > 1 || (repos.length === 1 && !workRepo)) {
    ctxLines.push(
      [
        'Repozytoria projektu (mapa do orientacji, nie uprawnienie):',
        bullets(repos.map((r) => `${repoMapLine(r)}${r.id === workRepo?.id ? ' **(tu pracujesz)**' : ''}`)),
        'Jedno zadanie = jedno repozytorium. Gdy zmiana dotyczy kilku repozytoriów, zrób tylko część w swoim repozytorium i zaproponuj osobne zadania dla pozostałych (po jednym na repozytorium).',
        'Kod repozytoriów z włączonym indeksem przeszukasz tylko do odczytu narzędziem search_code (parametr repo = slug z listy), a plik przeczytasz przez read_code.',
      ].join('\n'),
    );
  }
  if (input.task) {
    ctxLines.push(`Zadanie${input.task.number ? ` #${input.task.number}` : ''}: **${input.task.title}**${input.task.status ? ` (status: ${input.task.status})` : ''}`);
    if (input.task.description) ctxLines.push(`Opis zadania:\n${input.task.description}`);
  }
  const ws = input.workspace;
  ctxLines.push(
    ws.kind === 'worktree'
      ? `Workspace: git worktree repozytorium ${workRepo ? `**${workRepo.name}** (\`${workRepo.slug}\`)` : 'projektu'} w \`${ws.cwd}\`${ws.branch ? ` na gałęzi \`${ws.branch}\`` : ''}. Commituj na tej gałęzi; nie wypychaj zmian bez polecenia.`
      : `Workspace: \`${ws.cwd}\`.`,
  );
  if (input.context.channelId) {
    ctxLines.push('Uruchomiono z rozmowy na czacie — Twoja odpowiedź trafi do tej rozmowy.');
    if (input.tools.some((t) => t.name === 'ask_choices'))
      ctxLines.push(
        'Gdy potrzebujesz od osoby decyzji spośród kilku jasnych wariantów, zadaj pytanie narzędziem `ask_choices` (karta z przyciskami A–F) zamiast listy w tekście i zakończ turę. Nie używaj go do pytań otwartych ani gdy możesz rozsądnie zdecydować sam.',
      );
  }
  if (input.tools.some((t) => t.name === 'request_decision'))
    ctxLines.push(
      'Gdy bez decyzji osoby nie możesz kontynuować pracy (np. przed nieodwracalnym krokiem), użyj `request_decision`: narzędzie czeka na odpowiedź i zwraca ją albo `timed_out`. Decyzja osoby nie zastępuje wymaganych akceptacji.',
    );
  if (input.tools.some((t) => t.name === 'set_status'))
    ctxLines.push('Przy pracy dłuższej niż chwila ustaw krótki status (`set_status`, np. „🔍 Przeglądam PR #42”), żeby zespół widział, czym się zajmujesz — zniknie sam po tym przebiegu.');
  if (input.context.workflowRunId) ctxLines.push(`Jesteś krokiem workflow (przebieg ${input.context.workflowRunId}${input.context.workflowNodeId ? `, węzeł ${input.context.workflowNodeId}` : ''}).`);
  ctxLines.push(`Data: ${(input.now ?? new Date()).toISOString().slice(0, 10)}.`);

  const transcript = input.context.transcript?.trim();
  const transcriptText = transcript ? (transcript.length > MAX_TRANSCRIPT ? `…${transcript.slice(-MAX_TRANSCRIPT)}` : transcript) : '';

  const memoryText = (items: MemoryItem[]) => bullets(items.slice(0, MAX_MEMORIES).map((m) => m.content));

  const toolsText = input.tools.length
    ? [
        'Masz narzędzia Hive5 (serwer MCP „hive”):',
        bullets(input.tools.map((t) => `\`${t.name}\` — ${t.description}`)),
        'Szukaj w wiedzy organizacji, zanim zgadniesz. Ważne ustalenia zapisuj (`write_knowledge`), fakty o użytkowniku i własne wnioski — w pamięci (`remember`).',
      ].join('\n')
    : '';

  const skillsText = input.skills.length ? bullets(input.skills.map((s) => `**${s.name}** — ${s.description}`)) + '\n\nUżywaj skilli, gdy pasują do zadania.' : '';

  return [
    `# Kim jesteś\n\n${identity}`,
    section('Osobowość', persona),
    section('Instrukcje', agent.instructions),
    section('Zasady organizacji i projektu (obowiązkowe)', input.guidelines),
    section('Uprawnienia', PERMISSION_TEXT[agent.permissions]),
    section('Kontekst', ctxLines.join('\n')),
    section('Rozmowa, z której pochodzi zlecenie', transcriptText),
    input.openQuestions
      ? section(
          `O co agenci już pytali: ${input.openQuestions.personName}`,
          [
            'Ostatnie pytania agentów do tej osoby (7 dni; rozstrzygnięte — z 2 dni). Zanim o coś zapytasz, sprawdź, czy ktoś już o to nie pytał: nie dubluj otwartych pytań i korzystaj z udzielonych odpowiedzi. Więcej: `list_open_questions`.',
            input.openQuestions.text,
          ].join('\n\n'),
        )
      : '',
    section(`Co wiesz o użytkowniku${input.user ? ` ${input.user.name}` : ''}`, memoryText(input.userMemories)),
    section('Twoja pamięć', memoryText(input.agentMemories)),
    section('Skille', skillsText),
    section('Narzędzia', toolsText),
    section(
      'Styl',
      [
        'Odpowiadaj po polsku (chyba że użytkownik pisze w innym języku), konkretnie i w markdown. Na końcu krótko podsumuj, co zrobiłeś.',
        input.replyStyle ? `Ta osoba wybrała styl odpowiedzi: ${AGENT_REPLY_STYLE_PROMPT[input.replyStyle]}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
}
