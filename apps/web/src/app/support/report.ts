import { API_CONTRACT_REVISION, contractCompatibility, missingCapabilities, type ServerContract } from '@hive/contracts';
import type { PlatformKind } from '@/platform';

/**
 * PLQ-466: the text of "Report a problem" on the Support page. Only what helps to reproduce a bug in
 * the app itself — versions, contract revisions, platform — never a token, a server URL, a name, an
 * e-mail address or any message content. The person adds the description by hand.
 */

export interface ReportInput {
  /** when the report was prepared */
  now: Date;
  kind: PlatformKind;
  /** version of the native app (null in the browser) */
  appVersion: string | null;
  /** from /api/health (null = not known: the server did not answer or does not say) */
  serverVersion: string | null;
  /** what the server announced (null = not known yet) */
  contract: ServerContract | null;
  userAgent: string;
  language: string;
  /** live connection (WS) state */
  connection: string;
}

const KIND_LABEL: Record<PlatformKind, string> = { web: 'przeglądarka', desktop: 'aplikacja desktop', mobile: 'aplikacja mobilna' };

/** the operating system, from the user agent (no version details beyond the family) */
export function osName(ua: string): string {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'nieznany';
}

/** browser engine family and major version, e.g. "Chrome 140" (web only; the desktop app is a webview) */
export function browserName(ua: string): string {
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name} ${m[1]}` : null;
  };
  return pick(/Edg\/(\d+)/, 'Edge') ?? pick(/Firefox\/(\d+)/, 'Firefox') ?? pick(/Chrome\/(\d+)/, 'Chrome') ?? pick(/Version\/(\d+)[\d.]* .*Safari/, 'Safari') ?? 'nieznana';
}

function contractLine(contract: ServerContract | null): string {
  if (!contract) return 'nieznany';
  const c = contractCompatibility(contract.revision);
  const state = c.status === 'server-outdated' ? `serwer wymaga aktualizacji, potrzebna rewizja ${c.required}` : c.status === 'client-outdated' ? 'aplikacja wymaga aktualizacji' : 'zgodne';
  return `rewizja ${contract.revision} (${state})`;
}

export function buildReport(input: ReportInput): string {
  const { contract } = input;
  const missing = contract ? missingCapabilities(contract) : [];
  const app = input.kind === 'web' ? KIND_LABEL.web : `${KIND_LABEL[input.kind]} ${input.appVersion ?? '(wersja nieznana)'}`;
  const lines = [
    'Hive5 — zgłoszenie problemu',
    '',
    `Data: ${input.now.toISOString()}`,
    `Aplikacja: ${app}`,
    `Kontrakt aplikacji: rewizja ${API_CONTRACT_REVISION}`,
    `Serwer: wersja ${input.serverVersion ?? 'nieznana'}`,
    `Kontrakt serwera: ${contractLine(contract)}`,
    ...(missing.length ? [`Brakujące funkcje serwera: ${missing.join(', ')}`] : []),
    `System: ${osName(input.userAgent)}`,
    ...(input.kind === 'web' ? [`Przeglądarka: ${browserName(input.userAgent)}`] : []),
    `Język: ${input.language || 'nieznany'}`,
    `Połączenie na żywo: ${input.connection}`,
    '',
    'Co się stało:',
    '',
    'Jak to powtórzyć (kroki):',
    '',
    'Czego się spodziewałem(-am):',
    '',
  ];
  return lines.join('\n');
}
