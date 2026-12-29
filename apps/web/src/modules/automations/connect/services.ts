import { GITHUB_REPO_RE, isHttpUrl, SENTRY_PROJECT_RE, type CreateProjectRepoBody } from '@hive/contracts';
import type { IntegrationSummary } from '../types';

export const CONNECT_SLUGS = ['github', 'sentry'] as const;
export type ConnectSlug = (typeof CONNECT_SLUGS)[number];

interface ConnectService {
  name: string;
  tokenKey: string;
  tokenExample: string;
  urlKey: string;
  defaultUrl: string;
  orgKey: string | null;
  permissions: readonly { name: string; level: 'read' | 'write'; use: 'pulls' | 'contents' | 'actions' | 'statuses' | 'metadata' | 'issues' | 'organization' | 'releases' }[];
}

export const CONNECT_SERVICES: Readonly<Record<ConnectSlug, ConnectService>> = {
  github: {
    name: 'GitHub',
    tokenKey: 'token',
    tokenExample: 'github_pat_…',
    urlKey: 'apiUrl',
    defaultUrl: 'https://api.github.com',
    orgKey: null,
    permissions: [
      { name: 'Pull requests', level: 'write', use: 'pulls' },
      { name: 'Contents', level: 'write', use: 'contents' },
      { name: 'Actions', level: 'read', use: 'actions' },
      { name: 'Commit statuses', level: 'read', use: 'statuses' },
      { name: 'Metadata', level: 'read', use: 'metadata' },
    ],
  },
  sentry: {
    name: 'Sentry',
    tokenKey: 'authToken',
    tokenExample: 'sntrys_…',
    urlKey: 'baseUrl',
    defaultUrl: 'https://sentry.io',
    orgKey: 'org',
    permissions: [
      { name: 'Issue & Event', level: 'write', use: 'issues' },
      { name: 'Organization', level: 'read', use: 'organization' },
      { name: 'Project', level: 'read', use: 'releases' },
    ],
  },
};

export const WEBHOOK_SECRET_KEY = 'webhookSecret';

export const GITHUB_WEBHOOK_EVENTS = ['Pull requests', 'Check suites', 'Statuses', 'Pull request reviews', 'Pull request review comments', 'Pushes'] as const;

export function isConnectSlug(slug: string): slug is ConnectSlug {
  return (CONNECT_SLUGS as readonly string[]).includes(slug);
}

const SENTRY_ORG_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export interface ConnectionDraft {
  token: string;
  org: string;
  url: string;
}

const storedText = (integration: IntegrationSummary, key: string | null): string => {
  const value = key ? integration.settings[key] : undefined;
  return typeof value === 'string' ? value : '';
};

const withoutEndSlash = (url: string) => url.trim().replace(/\/+$/, '');

export function storedConnection(slug: ConnectSlug, integration: IntegrationSummary): ConnectionDraft {
  const { orgKey, urlKey, defaultUrl } = CONNECT_SERVICES[slug];
  return { token: '', org: storedText(integration, orgKey), url: storedText(integration, urlKey) || defaultUrl };
}

export function customUrl(slug: ConnectSlug, url: string): string | null {
  const typed = withoutEndSlash(url);
  return typed && typed !== CONNECT_SERVICES[slug].defaultUrl ? typed : null;
}

export type ConnectionError = 'token' | 'org' | 'orgFormat' | 'url';

export function connectionErrors(slug: ConnectSlug, integration: IntegrationSummary, draft: ConnectionDraft): Partial<Record<keyof ConnectionDraft, ConnectionError>> {
  const { tokenKey, orgKey } = CONNECT_SERVICES[slug];
  const errors: Partial<Record<keyof ConnectionDraft, ConnectionError>> = {};
  if (!draft.token.trim() && !integration.secrets[tokenKey]) errors.token = 'token';
  if (orgKey && !draft.org.trim()) errors.org = 'org';
  else if (orgKey && !SENTRY_ORG_RE.test(draft.org.trim())) errors.org = 'orgFormat';
  if (draft.url.trim() && !isHttpUrl(draft.url.trim())) errors.url = 'url';
  return errors;
}

export function connectionPatch(slug: ConnectSlug, integration: IntegrationSummary, draft: ConnectionDraft): Record<string, string> {
  const { tokenKey, orgKey, urlKey, defaultUrl } = CONNECT_SERVICES[slug];
  const before = storedConnection(slug, integration);
  const url = withoutEndSlash(draft.url) || defaultUrl;
  return {
    ...(draft.token.trim() ? { [tokenKey]: draft.token.trim() } : {}),
    ...(orgKey && draft.org.trim() !== before.org ? { [orgKey]: draft.org.trim() } : {}),
    ...(url !== withoutEndSlash(before.url) ? { [urlKey]: url } : {}),
  };
}

function websiteOf(slug: ConnectSlug, apiUrl: string): string {
  const custom = customUrl(slug, apiUrl);
  if (!custom || !isHttpUrl(custom)) return slug === 'github' ? 'https://github.com' : CONNECT_SERVICES.sentry.defaultUrl;
  const { protocol, host } = new URL(custom);
  if (slug === 'github') return `${protocol}//${host.replace(/^api\./, '')}`;
  return host.endsWith('.sentry.io') ? CONNECT_SERVICES.sentry.defaultUrl : custom;
}

export function tokenPage(slug: ConnectSlug, draft: Pick<ConnectionDraft, 'org' | 'url'>): string {
  const website = websiteOf(slug, draft.url);
  if (slug === 'github') return `${website}/settings/personal-access-tokens/new?name=Hive5&pull_requests=write&contents=write&actions=read&statuses=read`;
  const org = draft.org.trim();
  return SENTRY_ORG_RE.test(org) ? `${website}/settings/${org}/developer-settings/` : `${website}/orgredirect/organizations/:orgslug/settings/developer-settings/`;
}

export function webhookPage(slug: ConnectSlug, connection: Pick<ConnectionDraft, 'org' | 'url'>, repo: string | null): string | null {
  if (slug === 'sentry') return tokenPage(slug, connection);
  return repo ? `${websiteOf(slug, connection.url)}/${repo}/settings/hooks/new` : null;
}

export function repositoryBody(repo: string, apiUrl: string): CreateProjectRepoBody {
  const name = repo.split('/')[1] ?? repo;
  if (!customUrl('github', apiUrl)) return { name, sourceKind: 'github', source: repo };
  return { name, sourceKind: 'url', source: `${websiteOf('github', apiUrl)}/${repo}.git`, githubRepo: repo };
}

export function isMappingValue(slug: ConnectSlug, value: string): boolean {
  return (slug === 'github' ? GITHUB_REPO_RE : SENTRY_PROJECT_RE).test(value.trim());
}

const LOCAL_NAME_RE = /^localhost$|\.(?:localhost|local|lan|internal|home\.arpa|ts\.net)$|^[^.:]+$/i;
const LOCAL_IPV4_RE = /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
const LOCAL_IPV6_RE = /^\[(?:::1?|f[cd][0-9a-f]{2}:.*|fe80:.*)\]$/i;

export function isLocalAddress(url: string): boolean {
  if (!isHttpUrl(url)) return false;
  const { hostname } = new URL(url);
  return LOCAL_NAME_RE.test(hostname) || LOCAL_IPV4_RE.test(hostname) || LOCAL_IPV6_RE.test(hostname);
}

const SECRET_BYTES = 32;

export function newWebhookSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(SECRET_BYTES))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export type TestHint = 'token' | 'permission' | 'address' | 'access' | 'other';

export function testHint(message: string): TestHint {
  const status = /HTTP status (\d{3})/.exec(message)?.[1];
  if (status === '401') return 'token';
  if (status === '403') return 'permission';
  if (status === '404') return 'address';
  return message.includes('but no access to') ? 'access' : 'other';
}
