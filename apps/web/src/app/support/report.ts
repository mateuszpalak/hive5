import { API_CONTRACT_REVISION, contractCompatibility, missingCapabilities, type ServerContract } from '@hive/contracts';
import type { PlatformKind } from '@/platform';
import { supportMessages } from './messages';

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

const kindLabel = (k: PlatformKind): string => supportMessages.t(`kind.${k}`);

/** the operating system, from the user agent (no version details beyond the family) */
export function osName(ua: string): string {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return supportMessages.t('unknownM');
}

/** browser engine family and major version, e.g. "Chrome 140" (web only; the desktop app is a webview) */
export function browserName(ua: string): string {
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name} ${m[1]}` : null;
  };
  return pick(/Edg\/(\d+)/, 'Edge') ?? pick(/Firefox\/(\d+)/, 'Firefox') ?? pick(/Chrome\/(\d+)/, 'Chrome') ?? pick(/Version\/(\d+)[\d.]* .*Safari/, 'Safari') ?? supportMessages.t('unknownF');
}

function contractLine(contract: ServerContract | null): string {
  const { t } = supportMessages;
  if (!contract) return t('unknownM');
  const c = contractCompatibility(contract.revision);
  const state = c.status === 'server-outdated' ? t('contract.serverOutdated', { required: c.required }) : c.status === 'client-outdated' ? t('contract.clientOutdated') : t('contract.ok');
  return t('contract.line', { revision: contract.revision, state });
}

export function buildReport(input: ReportInput): string {
  const { contract } = input;
  const missing = contract ? missingCapabilities(contract) : [];
  const { t } = supportMessages;
  const app = input.kind === 'web' ? kindLabel('web') : `${kindLabel(input.kind)} ${input.appVersion ?? t('versionUnknown')}`;
  const lines = [
    t('report.title'),
    '',
    t('report.date', { date: input.now.toISOString() }),
    t('report.app', { app }),
    t('report.appContract', { revision: API_CONTRACT_REVISION }),
    t('report.server', { version: input.serverVersion ?? t('unknownF') }),
    t('report.serverContract', { line: contractLine(contract) }),
    ...(missing.length ? [t('report.missing', { list: missing.join(', ') })] : []),
    t('report.os', { os: osName(input.userAgent) }),
    ...(input.kind === 'web' ? [t('report.browser', { browser: browserName(input.userAgent) })] : []),
    t('report.language', { language: input.language || t('unknownM') }),
    t('report.connection', { state: input.connection }),
    '',
    t('report.what'),
    '',
    t('report.steps'),
    '',
    t('report.expected'),
    '',
  ];
  return lines.join('\n');
}
