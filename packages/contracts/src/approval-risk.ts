/**
 * Risk traits of an agent approval (tool call in `ask_first` mode or `request_approval`), shown as
 * chips on the approval card. Derived from the tool name and its arguments with a small, readable
 * rule set (agents/README.md „Cechy ryzyka”) — a hint for the person deciding, never a permission
 * check. High risk (production / irreversible, or two traits at once) asks for press-and-hold.
 */

export type ApprovalRiskTrait = 'production' | 'irreversible' | 'external' | 'cost' | 'personal_data';
export type ApprovalRiskLevel = 'low' | 'medium' | 'high';

export interface ApprovalRisk {
  level: ApprovalRiskLevel;
  traits: ApprovalRiskTrait[];
}

/** chip labels (Polish UI), in display order */
export const APPROVAL_RISK_LABEL: Record<ApprovalRiskTrait, string> = {
  production: 'produkcja',
  irreversible: 'nieodwracalne',
  external: 'wychodzi poza firmę',
  cost: 'koszt',
  personal_data: 'dane osobowe',
};

/** one-sentence explanation of each chip (tooltip / screen readers) */
export const APPROVAL_RISK_HINT: Record<ApprovalRiskTrait, string> = {
  production: 'Dotyka środowiska produkcyjnego albo wdrożenia.',
  irreversible: 'Tej operacji nie da się łatwo cofnąć (usuwanie, nadpisanie historii).',
  external: 'Dane albo wiadomość opuszczają Hive5 (sieć, zewnętrzna usługa, e-mail).',
  cost: 'Może wygenerować koszt (płatności, zasoby w chmurze, publikacja).',
  personal_data: 'W argumentach są dane osobowe (e-mail, telefon, PESEL, IBAN).',
};

const ORDER: ApprovalRiskTrait[] = ['production', 'irreversible', 'external', 'cost', 'personal_data'];

export interface ApprovalRiskInput {
  kind: 'tool' | 'request';
  tool: string | null;
  input: unknown;
  title?: string;
  detail?: string;
}

// ---- rules -----------------------------------------------------------------------------------

/** shell commands (Bash): matched against the command text */
const SHELL: Record<ApprovalRiskTrait, RegExp> = {
  production:
    /\b(prod|production|produkcj\w*)\b|--prod\b|\bdeploy\b|\bkubectl\s+(apply|delete|rollout|scale|set)\b|\bhelm\s+(install|upgrade|uninstall)\b|\bterraform\s+(apply|destroy)\b|\b(fly|vercel|netlify|railway)\s+deploy\b|\bgit\s+push\b[^\n;&|]*\b(main|master|release)\b/i,
  irreversible:
    /\brm\s+-[a-z]*[rf]|\bgit\s+push\b[^\n;&|]*(--force|\s-f\b)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-z]*f|\bgit\s+branch\s+-D\b|\b(drop|truncate)\s+(table|database|schema)\b|\bdelete\s+from\b|\bmkfs\b|\bdd\s+if=|\bshred\b|\bterraform\s+destroy\b|\bkubectl\s+delete\b/i,
  external: /\b(curl|wget|ssh|scp|sftp|ftp|nc|telnet)\b|\brsync\b[^\n;&|]*:|\bgit\s+push\b|\b(npm|pnpm|yarn)\s+publish\b|\bgh\s+(pr|issue|release|api|gist)\b|\b(sendmail|mailx?)\b/i,
  cost: /\bterraform\s+apply\b|\b(aws|gcloud|az|doctl)\s+\S+\s+(create|run-instances|deploy)\b|\bkubectl\s+scale\b|\bstripe\b|\b(npm|pnpm|yarn)\s+publish\b/i,
  personal_data: /$^/,
};

/** files the agent writes or edits (Write / Edit / MultiEdit / NotebookEdit): matched against the path */
const PATH_PRODUCTION = /(^|\/)(\.env(\.[\w-]+)?|prod(uction)?[\w.-]*|deploy[\w.-]*|infra|terraform|k8s|helm|charts)(\/|$)|(^|\/)\.github\/workflows\/|docker-compose\.prod|\.tf$/i;
const PATH_SECRETS = /(^|\/)(\.env(\.[\w-]+)?|secrets?[\w.-]*|credentials[\w.-]*|id_rsa[\w.]*)$/i;

/** other tools (Hive5, apps, MCP integrations): matched against the tool's own name */
const TOOL_NAME: Record<ApprovalRiskTrait, RegExp> = {
  production: /(deploy|release|prod|rollout|publish_site)/i,
  irreversible: /(delete|remove|destroy|drop|purge|wipe|revoke|merge|force|archive|close_issue|truncate)/i,
  external: /(send|email|mail|sms|tweet|post_to|publish|share|invite|webhook|slack|notify_external|create_issue|create_pr|comment)/i,
  cost: /(pay|charge|invoice|purchase|buy|order|subscri|refund|transfer|checkout|billing)/i,
  personal_data: /(contact|customer|crm|person|people|employee|user_data|profile)/i,
};

/** request_approval and free text: matched against title + detail (Polish and English) */
const TEXT: Record<ApprovalRiskTrait, RegExp> = {
  production: /\b(produkcj\w*|wdro\w*|deploy\w*|release|production|prod)\b/i,
  irreversible: /\b(usu[nń]\w*|skasuj\w*|nieodwracaln\w*|nadpisz\w*|delete|drop|destroy|force[- ]push|irreversible)\b/i,
  external: /\b(wy[sś]lij\w*|wysła\w*|e-?mail\w*|mail\w*|klient\w*|zewn[eę]trzn\w*|opublikuj\w*|publikacj\w*|send|publish|external)\b/i,
  cost: /\b(koszt\w*|p[lł]atno\w*|zap[lł]a\w*|faktur\w*|zakup\w*|kup\w*|bud[zż]et\w*|subskrypcj\w*|payment|invoice|purchase|cost)\b/i,
  personal_data: /\b(dane osobowe|danych osobowych|pesel|rodo|gdpr|pii|personal data)\b/i,
};

/** personal data in the arguments, whatever the tool (e-mail, Polish phone/PESEL, IBAN) */
const PII = [
  /[\w.+-]+@[\w-]+\.[\w.-]+/,
  /(?<!\d)\d{11}(?!\d)/, // PESEL
  /(?<![\d+])(\+48[\s-]?)?\d{3}[\s-]\d{3}[\s-]\d{3}(?!\d)/, // phone
  /\b[A-Z]{2}\d{2}(?:\s?\d{4}){4,7}\b/, // IBAN
];

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const WEB_TOOLS = new Set(['WebFetch', 'WebSearch']);

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function flatten(v: unknown, depth = 0): string {
  if (depth > 4 || v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => flatten(x, depth + 1)).join('\n');
  if (typeof v === 'object')
    return Object.values(v as Record<string, unknown>)
      .map((x) => flatten(x, depth + 1))
      .join('\n');
  return '';
}

/** `mcp__server__tool_name` → `tool_name` (and the server, e.g. `github`) */
function splitMcp(tool: string): { server: string | null; name: string } {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  return m ? { server: m[1]!, name: m[2]! } : { server: null, name: tool };
}

/** The risk chips of an approval (see the rule tables above). */
export function approvalRisk(a: ApprovalRiskInput): ApprovalRisk {
  const traits = new Set<ApprovalRiskTrait>();
  const rec = (a.input && typeof a.input === 'object' ? a.input : {}) as Record<string, unknown>;
  const args = flatten(a.input).slice(0, 20_000);

  if (a.kind === 'request' || !a.tool) {
    const text = `${a.title ?? ''}\n${a.detail ?? ''}`;
    for (const t of ORDER) if (TEXT[t].test(text)) traits.add(t);
  } else if (a.tool === 'Bash') {
    const cmd = str(rec['command']);
    for (const t of ORDER) if (SHELL[t].test(cmd)) traits.add(t);
  } else if (WRITE_TOOLS.has(a.tool)) {
    const path = str(rec['file_path']) || str(rec['notebook_path']);
    if (PATH_PRODUCTION.test(path)) traits.add('production');
    // a new secrets file overwrites the old one; there is no undo outside git
    if (PATH_SECRETS.test(path) && a.tool === 'Write') traits.add('irreversible');
  } else if (WEB_TOOLS.has(a.tool)) {
    traits.add('external');
  } else {
    const { server, name } = splitMcp(a.tool);
    for (const t of ORDER) if (TOOL_NAME[t].test(name)) traits.add(t);
    // integrations (GitHub, Linear, Sentry, apps) live outside Hive5: writing there leaves the company
    if (server && server !== 'hive' && !/^(get|list|search|read|fetch|find|query)_?/i.test(name)) traits.add('external');
  }

  // request_approval carries its data in the text (e.g. the e-mail it wants to send)
  const scanned = a.kind === 'request' ? `${args}\n${a.title ?? ''}\n${(a.detail ?? '').slice(0, 20_000)}` : args;
  if (PII.some((re) => re.test(scanned))) traits.add('personal_data');

  const list = ORDER.filter((t) => traits.has(t));
  const level: ApprovalRiskLevel = traits.has('production') || traits.has('irreversible') || list.length >= 2 ? 'high' : list.length === 1 ? 'medium' : 'low';
  return { level, traits: list };
}

/** compact form for string maps (dashboard decision `ref`): `production,external` */
export function riskToRef(r: ApprovalRisk): { riskLevel: ApprovalRiskLevel; riskTraits: string } {
  return { riskLevel: r.level, riskTraits: r.traits.join(',') };
}

export function riskFromRef(ref: Record<string, string>): ApprovalRisk | null {
  const level = ref['riskLevel'];
  if (level !== 'low' && level !== 'medium' && level !== 'high') return null;
  const traits = (ref['riskTraits'] ?? '').split(',').filter((t): t is ApprovalRiskTrait => (ORDER as string[]).includes(t));
  return { level, traits };
}
