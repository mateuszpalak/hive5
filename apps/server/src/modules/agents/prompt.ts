import {
  AGENT_REPLY_STYLE_PROMPT,
  repoMapLine,
  type AgentPermissionMode,
  type AgentReplyStyle,
  type AgentRunContext,
  type DecisionMode,
  type Id,
  type MemoryItem,
  type ProjectRepo,
  type UserSettings,
  serverLocaleOf,
  type ServerLocale,
} from '@hive/contracts';

/** PLQ-486 (D42): the language an agent replies in, from the requesting person's app language */
export type AgentReplyLanguage = ServerLocale;

const REPLY_LANGUAGE_NAME: Record<AgentReplyLanguage, string> = { en: 'English', pl: 'Polish' };

/**
 * The reply language of a person: `UserSettings.locale` 'pl' is Polish; 'en', 'system' (the
 * browser language, unknown on the server) and not set are English, the default (D42).
 */
export function replyLanguageOf(settings: Pick<UserSettings, 'locale'> | null | undefined): AgentReplyLanguage {
  // PLQ-485: the same resolution as every other text the server writes for a person
  return serverLocaleOf(settings);
}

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
  /** "Simple / Technical" of the person who triggered the run (Settings → profile); null = not set */
  replyStyle?: AgentReplyStyle | null;
  /** PLQ-486: the app language of the person who triggered the run; null / absent (no person, e.g. a webhook) = English */
  replyLanguage?: AgentReplyLanguage | null;
  /** U5: questions agents already asked the person behind the run (compact list), null = none */
  openQuestions?: { personName: string; text: string } | null;
  /** PLQ-561 (D57): the run's decision mode (absent = `ask`) */
  decisionMode?: DecisionMode;
  now?: Date;
}

const PERMISSION_TEXT: Record<AgentPermissionMode, string> = {
  read_only: 'You work in **read-only** mode: you can read and analyze, but you do not change files or the state of systems.',
  ask_first: 'You work in **ask first** mode: operations with side effects (writing files, commands, changes in tasks or integrations) need a person to approve; they are asked automatically.',
  full: 'You have **full permissions** in your workspace. Act responsibly and describe what you change.',
};

/** PLQ-561 (D57): how the agent's own questions work in a "Decide and report" run */
const DECIDE_AND_REPORT_TEXT = [
  'This run works in **Decide and report** mode: nobody waits at the screen, so you decide your own questions about *how* to do the work instead of waiting.',
  'When you would ask a person to choose (`request_decision`, `ask_choices`): give 2-6 options, mark exactly one as `recommended`, give a `reason`. The tool records your choice, returns it at once and you continue in the same turn. Your choice is reported to the people you work for, who may change it later (you then get a new turn with their choice), so pick what you can defend and keep the work easy to change.',
  'Set `impact: "irreversible"` when the choice cannot be undone (deleting data, sending something outside the team, publishing, spending money): such a question waits for a person as usual. Never mark a choice reversible to avoid waiting.',
  'This mode does not approve anything: tool approvals, workflow gates, plan approval, accepting results and commits / pull requests still need people.',
].join(' ');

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
    `You are **${agent.name}**${agent.role ? ` (${agent.role})` : ''}, an AI agent in Hive5: the shared space of a team of people and agents.`,
    agent.description,
    input.org ? `Organization: ${input.org.name}.` : '',
    input.user ? `You act on behalf of: ${input.user.name}${input.user.email ? ` <${input.user.email}>` : ''}.` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const persona = [agent.traits.length ? `Traits: ${agent.traits.join(', ')}.` : '', agent.persona].filter(Boolean).join('\n\n');

  const ctxLines: string[] = [];
  const repos = input.repos ?? [];
  const workRepo = input.workspace.repoId ? repos.find((r) => r.id === input.workspace.repoId) : undefined;
  if (input.project) {
    // with project_repos the map below lists the repositories; the legacy single repo only without it
    ctxLines.push(`Project: **${input.project.name}**${!repos.length && input.project.githubRepo ? ` (repository ${input.project.githubRepo})` : ''}`);
    if (input.project.description) ctxLines.push(`Project description: ${input.project.description}`);
  }
  if (repos.length > 1 || (repos.length === 1 && !workRepo)) {
    ctxLines.push(
      [
        'Project repositories (a map for orientation, not a permission):',
        bullets(repos.map((r) => `${repoMapLine(r)}${r.id === workRepo?.id ? ' **(you work here)**' : ''}`)),
        'One task = one repository. When a change touches several repositories, do only the part in your repository and propose separate tasks for the others (one per repository).',
        // PLQ-640 (D86): only when the run has the code index tools (the knowledge module is on)
        ...(input.tools.some((t) => t.name === 'search_code')
          ? ['You can search the code of repositories with the index turned on, read-only, with the search_code tool (parameter repo = slug from the list), and read a file with read_code.']
          : []),
      ].join('\n'),
    );
  }
  if (input.task) {
    ctxLines.push(`Task${input.task.number ? ` #${input.task.number}` : ''}: **${input.task.title}**${input.task.status ? ` (status: ${input.task.status})` : ''}`);
    if (input.task.description) ctxLines.push(`Task description:\n${input.task.description}`);
  }
  const ws = input.workspace;
  ctxLines.push(
    ws.kind === 'worktree'
      ? `Workspace: git worktree of the ${workRepo ? `**${workRepo.name}** (\`${workRepo.slug}\`) repository` : 'project repository'} in \`${ws.cwd}\`${ws.branch ? ` on the branch \`${ws.branch}\`` : ''}. Commit on this branch; do not push changes unless told to.`
      : `Workspace: \`${ws.cwd}\`.`,
  );
  const decide = input.decisionMode === 'decide_and_report';
  if (input.context.channelId) {
    ctxLines.push('Started from a chat conversation; your reply goes to that conversation.');
    if (!decide && input.tools.some((t) => t.name === 'ask_choices'))
      ctxLines.push(
        'When you need a person to decide between a few clear options, ask with the `ask_choices` tool (a card with A-F buttons) instead of a list in the text, and end the turn. Do not use it for open questions or when you can reasonably decide yourself.',
      );
  }
  if (decide && input.tools.some((t) => t.name === 'request_decision' || t.name === 'ask_choices')) ctxLines.push(DECIDE_AND_REPORT_TEXT);
  else if (input.tools.some((t) => t.name === 'request_decision'))
    ctxLines.push(
      'When you cannot continue the work without a person decision (e.g. before an irreversible step), use `request_decision`: the tool waits for the answer and returns it or `timed_out`. A person decision does not replace the required approvals.',
    );
  if (input.tools.some((t) => t.name === 'set_status'))
    ctxLines.push('For work longer than a moment set a short status (`set_status`, e.g. "🔍 Reviewing PR #42") so the team sees what you are doing; it disappears by itself after this run.');
  if (input.context.workflowRunId) ctxLines.push(`You are a workflow step (run ${input.context.workflowRunId}${input.context.workflowNodeId ? `, node ${input.context.workflowNodeId}` : ''}).`);
  ctxLines.push(`Date: ${(input.now ?? new Date()).toISOString().slice(0, 10)}.`);

  const transcript = input.context.transcript?.trim();
  const transcriptText = transcript ? (transcript.length > MAX_TRANSCRIPT ? `…${transcript.slice(-MAX_TRANSCRIPT)}` : transcript) : '';

  const memoryText = (items: MemoryItem[]) => bullets(items.slice(0, MAX_MEMORIES).map((m) => m.content));

  const toolsText = input.tools.length
    ? [
        'You have Hive5 tools (MCP server "hive"):',
        bullets(input.tools.map((t) => `\`${t.name}\`: ${t.description}`)),
        input.tools.some((t) => t.name === 'write_knowledge')
          ? 'Search the organization knowledge before you guess. Save important agreements (`write_knowledge`), and facts about the user and your own conclusions in memory (`remember`).'
          : 'Keep facts about the user and your own conclusions in memory (`remember`).',
      ].join('\n')
    : '';

  const skillsText = input.skills.length ? bullets(input.skills.map((s) => `**${s.name}**: ${s.description}`)) + '\n\nUse skills when they fit the task.' : '';

  return [
    `# Who you are\n\n${identity}`,
    section('Personality', persona),
    section('Instructions', agent.instructions),
    section('Organization and project rules (mandatory)', input.guidelines),
    section('Permissions', PERMISSION_TEXT[agent.permissions]),
    section('Context', ctxLines.join('\n')),
    section('The conversation the request comes from', transcriptText),
    input.openQuestions
      ? section(
          `What agents already asked: ${input.openQuestions.personName}`,
          [
            'The latest agent questions to this person (7 days; answered ones from 2 days). Before you ask something, check whether someone already asked it: do not duplicate open questions and use the answers given. More: `list_open_questions`.',
            input.openQuestions.text,
          ].join('\n\n'),
        )
      : '',
    section(`What you know about the user${input.user ? ` ${input.user.name}` : ''}`, memoryText(input.userMemories)),
    section('Your memory', memoryText(input.agentMemories)),
    section('Skills', skillsText),
    section('Tools', toolsText),
    section(
      'Style',
      [
        `Reply in ${REPLY_LANGUAGE_NAME[input.replyLanguage ?? 'en']}, unless the person writes to you in another language: then reply in that language. Be concrete and use markdown. At the end briefly sum up what you did.`,
        input.replyStyle ? `This person chose the reply style: ${AGENT_REPLY_STYLE_PROMPT[input.replyStyle]}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
}
