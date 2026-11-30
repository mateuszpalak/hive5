import type { A2ATaskState, CreateRemoteAgentBody, RemoteAgent, RemoteAgentStatus } from '@hive/contracts';
import type { BadgeTone } from '@/ui';
import { lazyRecord } from '@/shell';
import { a2aMessages } from './messages';

const { t } = a2aMessages;

export type AuthKind = 'none' | 'bearer' | 'api_key';

export interface RemoteAgentForm {
  cardUrl: string;
  name: string;
  slug: string;
  authKind: AuthKind;
  token: string;
  headerName: string;
  key: string;
}

export const emptyForm: RemoteAgentForm = { cardUrl: '', name: '', slug: '', authKind: 'none', token: '', headerName: 'X-API-Key', key: '' };

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HEADER_RE = /^[A-Za-z0-9-]{1,80}$/;

/** Field errors of the "add remote agent" form (in the active language, empty object = valid). */
export function validateForm(f: RemoteAgentForm, mode: 'create' | 'edit' = 'create'): Partial<Record<keyof RemoteAgentForm, string>> {
  const errors: Partial<Record<keyof RemoteAgentForm, string>> = {};
  if (mode === 'create') {
    try {
      const u = new URL(f.cardUrl.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') errors.cardUrl = t('error.cardUrlScheme');
    } catch {
      errors.cardUrl = t('error.cardUrl');
    }
    if (f.slug.trim() && !SLUG_RE.test(f.slug.trim())) errors.slug = t('error.slug');
  }
  if (f.authKind === 'bearer' && mode === 'create' && !f.token.trim()) errors.token = t('error.token');
  if (f.authKind === 'api_key') {
    if (!HEADER_RE.test(f.headerName.trim())) errors.headerName = t('error.headerName');
    if (mode === 'create' && !f.key.trim()) errors.key = t('error.key');
  }
  return errors;
}

/** Auth part of the request; on edit an empty secret keeps the stored one. */
export function authBody(f: RemoteAgentForm): CreateRemoteAgentBody['auth'] {
  switch (f.authKind) {
    case 'none':
      return { kind: 'none' };
    case 'bearer':
      return f.token.trim() ? { kind: 'bearer', token: f.token.trim() } : { kind: 'bearer' };
    case 'api_key':
      return f.key.trim() ? { kind: 'api_key', headerName: f.headerName.trim(), key: f.key.trim() } : { kind: 'api_key', headerName: f.headerName.trim() };
  }
}

export function toCreateBody(f: RemoteAgentForm): CreateRemoteAgentBody {
  return {
    cardUrl: f.cardUrl.trim(),
    ...(f.name.trim() ? { name: f.name.trim() } : {}),
    ...(f.slug.trim() ? { slug: f.slug.trim() } : {}),
    auth: authBody(f),
  };
}

export function formFromAgent(a: RemoteAgent): RemoteAgentForm {
  return {
    ...emptyForm,
    cardUrl: a.cardUrl,
    name: a.name,
    slug: a.slug,
    authKind: a.auth.kind,
    headerName: a.auth.kind === 'api_key' ? a.auth.headerName : emptyForm.headerName,
  };
}

const REMOTE_STATUSES = ['ok', 'unreachable', 'auth_failed', 'invalid_card'] as const satisfies readonly RemoteAgentStatus[];
export const STATUS_TEXT: Readonly<Record<RemoteAgentStatus, string>> = lazyRecord(REMOTE_STATUSES, (s) => t(`status.${s}`));

export function statusTone(status: RemoteAgentStatus, enabled: boolean): BadgeTone {
  if (!enabled) return 'neutral';
  return status === 'ok' ? 'success' : status === 'auth_failed' ? 'warning' : 'danger';
}

const TASK_STATES = ['submitted', 'working', 'input-required', 'auth-required', 'completed', 'canceled', 'failed', 'rejected', 'unknown'] as const satisfies readonly A2ATaskState[];
export const TASK_STATE_TEXT: Readonly<Record<A2ATaskState, string>> = lazyRecord(TASK_STATES, (s) => t(`task.${s}`));

export function taskTone(state: A2ATaskState): BadgeTone {
  switch (state) {
    case 'completed':
      return 'success';
    case 'failed':
    case 'rejected':
      return 'danger';
    case 'input-required':
    case 'auth-required':
      return 'warning';
    case 'submitted':
    case 'working':
      return 'info';
    default:
      return 'neutral';
  }
}

export function authLabel(a: RemoteAgent['auth']): string {
  switch (a.kind) {
    case 'none':
      return t('auth.none');
    case 'bearer':
      return a.configured ? t('auth.bearer') : t('auth.bearerMissing');
    case 'api_key':
      return a.configured ? t('auth.apiKey', { header: a.headerName }) : t('auth.apiKeyMissing', { header: a.headerName });
  }
}

/** curl example for calling a published Hive5 agent (v0.3 JSON-RPC `message/send`). */
export function curlExample(endpointUrl: string): string {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'message/send',
    params: { message: { kind: 'message', messageId: 'm1', role: 'user', parts: [{ kind: 'text', text: t('test.curlHello') }] } },
  });
  return `curl -s ${endpointUrl} \\\n  -H "Authorization: Bearer $HIVE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
}
