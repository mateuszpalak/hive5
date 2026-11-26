import type { A2ATaskState, CreateRemoteAgentBody, RemoteAgent, RemoteAgentStatus } from '@hive/contracts';
import type { BadgeTone } from '@/ui';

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

/** Field errors of the "add remote agent" form (Polish, empty object = valid). */
export function validateForm(f: RemoteAgentForm, mode: 'create' | 'edit' = 'create'): Partial<Record<keyof RemoteAgentForm, string>> {
  const errors: Partial<Record<keyof RemoteAgentForm, string>> = {};
  if (mode === 'create') {
    try {
      const u = new URL(f.cardUrl.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') errors.cardUrl = 'Adres musi zaczynać się od http:// lub https://';
    } catch {
      errors.cardUrl = 'Podaj adres URL karty agenta lub jego bazowy adres';
    }
    if (f.slug.trim() && !SLUG_RE.test(f.slug.trim())) errors.slug = 'Dozwolone: małe litery, cyfry i myślniki';
  }
  if (f.authKind === 'bearer' && mode === 'create' && !f.token.trim()) errors.token = 'Podaj token';
  if (f.authKind === 'api_key') {
    if (!HEADER_RE.test(f.headerName.trim())) errors.headerName = 'Nazwa nagłówka: litery, cyfry i myślniki';
    if (mode === 'create' && !f.key.trim()) errors.key = 'Podaj klucz';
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

export const STATUS_TEXT: Record<RemoteAgentStatus, string> = {
  ok: 'Działa',
  unreachable: 'Nieosiągalny',
  auth_failed: 'Błąd uwierzytelnienia',
  invalid_card: 'Niepoprawna karta',
};

export function statusTone(status: RemoteAgentStatus, enabled: boolean): BadgeTone {
  if (!enabled) return 'neutral';
  return status === 'ok' ? 'success' : status === 'auth_failed' ? 'warning' : 'danger';
}

export const TASK_STATE_TEXT: Record<A2ATaskState, string> = {
  submitted: 'Wysłano',
  working: 'W toku',
  'input-required': 'Czeka na odpowiedź',
  'auth-required': 'Wymaga uwierzytelnienia',
  completed: 'Zakończono',
  canceled: 'Anulowano',
  failed: 'Błąd',
  rejected: 'Odrzucono',
  unknown: 'Nieznany',
};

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
      return 'bez uwierzytelnienia';
    case 'bearer':
      return a.configured ? 'token Bearer' : 'token Bearer (brak)';
    case 'api_key':
      return a.configured ? `klucz w nagłówku ${a.headerName}` : `klucz ${a.headerName} (brak)`;
  }
}

/** curl example for calling a published Hive5 agent (v0.3 JSON-RPC `message/send`). */
export function curlExample(endpointUrl: string): string {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'message/send',
    params: { message: { kind: 'message', messageId: 'm1', role: 'user', parts: [{ kind: 'text', text: 'Cześć!' }] } },
  });
  return `curl -s ${endpointUrl} \\\n  -H "Authorization: Bearer $HIVE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
}
