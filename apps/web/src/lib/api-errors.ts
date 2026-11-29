import { apiErrorBodySchema, isApiErrorCode, type ApiErrorCode } from '@hive/contracts';

/**
 * Codes the client produces itself: no response, a blocked request, a code this version does not
 * know, or a 2xx body that does not match its contract schema (PLQ-422, `ContractError`).
 */
export type ClientErrorCode = 'network' | 'blocked' | 'unknown' | 'contract_mismatch';
export type ErrorCode = ApiErrorCode | ClientErrorCode;

export const GENERIC_ERROR_MESSAGE = 'Coś poszło nie tak. Spróbuj ponownie.';

export const CONTRACT_ERROR_MESSAGE = 'Serwer zwrócił nieoczekiwane dane — zaktualizuj serwer lub aplikację.';

/** Polish fallback text per code, used when the server sent no message of its own. */
export function errorCodeMessage(code: ErrorCode): string {
  switch (code) {
    case 'network':
      return 'Brak połączenia z serwerem Hive5';
    case 'blocked':
      return 'Serwer Hive5 zablokował to żądanie. Sprawdź, czy serwer jest zaktualizowany.';
    case 'contract_mismatch':
      return CONTRACT_ERROR_MESSAGE;
    case 'unknown':
    case 'internal':
      return GENERIC_ERROR_MESSAGE;
    case 'bad_request':
      return 'Niepoprawne żądanie';
    case 'validation_failed':
    case 'invalid_settings':
    case 'settings_invalid':
      return 'Niepoprawne dane — popraw formularz i spróbuj ponownie.';
    case 'unauthorized':
      return 'Wymagane logowanie';
    case 'forbidden':
    case 'owner_command_denied':
    case 'agent_invocation_denied':
      return 'Brak uprawnień do tej operacji';
    case 'not_found':
      return 'Nie znaleziono';
    case 'gone':
      return 'To już nie jest dostępne';
    case 'conflict':
    case 'canvas_conflict':
      return 'Dane zmieniły się w międzyczasie. Odśwież i spróbuj ponownie.';
    case 'payload_too_large':
    case 'file_too_large':
    case 'canvas_too_large':
      return 'Za duże dane do wysłania';
    case 'unsupported_media_type':
      return 'Nieobsługiwany typ danych';
    case 'range_not_satisfiable':
      return 'Nieprawidłowy zakres pliku';
    case 'rate_limited':
    case 'too_many_uploads':
      return 'Za dużo prób naraz — odczekaj chwilę i spróbuj ponownie.';
    case 'service_unavailable':
    case 'unavailable':
    case 'chat_unavailable':
    case 'knowledge_unavailable':
    case 'plugin_unavailable':
    case 'provider_unavailable':
    case 'limits_unavailable':
      return 'Ta funkcja jest chwilowo niedostępna na serwerze';
    case 'shutting_down':
      return 'Serwer jest właśnie zamykany. Spróbuj ponownie za chwilę.';
    case 'google_disabled':
      return 'Logowanie Google nie jest skonfigurowane na tym serwerze';
    case 'invalid_signature':
      return 'Niepoprawny podpis webhooka';
    case 'misconfigured':
      return 'Integracja jest źle skonfigurowana';
    case 'feature_disabled':
    case 'disabled':
      return 'Ta funkcja jest wyłączona w organizacji';
    case 'dependency_missing':
      return 'Brakuje wymaganej zależności';
    case 'dependency_conflict':
      return 'Zależności się wykluczają';
    case 'provider_error':
    case 'provider_update_failed':
      return 'Błąd providera AI';
    case 'provider_coming_soon':
      return 'Ten provider będzie dostępny wkrótce';
    case 'provider_cli_missing':
      return 'Brak CLI providera na serwerze';
    case 'provider_no_link':
    case 'provider_not_waiting':
    case 'provider_expired':
    case 'provider_no_login':
      return 'Logowanie wygasło — zacznij od nowa.';
    case 'provider_start_failed':
      return 'Nie udało się rozpocząć logowania';
    case 'provider_not_confirmed':
      return 'Logowanie nie zostało jeszcze potwierdzone — dokończ je w przeglądarce.';
    case 'provider_failed':
      return 'Logowanie nie powiodło się';
    case 'provider_bad_code':
      return 'Niepoprawny kod logowania';
    case 'provider_refused':
      return 'Provider odrzucił logowanie';
    case 'provider_not_saved':
      return 'Nie udało się zapisać logowania';
    case 'limit_exhausted':
      return 'Limit konta AI jest wyczerpany';
    case 'agent_disabled':
      return 'Ten agent jest wyłączony';
    case 'not_steerable':
      return 'Tego przebiegu nie można teraz korygować';
    case 'not_paused':
      return 'Ten przebieg nie jest wstrzymany';
    case 'run_paused':
      return 'Ten przebieg jest wstrzymany przy limicie';
    case 'not_waiting':
      return 'Ten przebieg nie czeka na urządzenie';
    case 'no_job':
      return 'Brak danych zlecenia — przenieś przebieg na serwer';
    case 'plan_first_unsupported':
      return 'Ten provider nie obsługuje trybu „Najpierw plan”';
    case 'plan_not_waiting':
      return 'Ten plan nie czeka już na decyzję';
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

/** Code for a response without a parseable error body (proxy page, empty body), by status. */
const STATUS_CODES: Readonly<Record<number, ApiErrorCode>> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  410: 'gone',
  413: 'payload_too_large',
  429: 'rate_limited',
  500: 'internal',
  502: 'service_unavailable',
  503: 'service_unavailable',
  504: 'service_unavailable',
};

export interface ParsedApiError {
  code: ErrorCode;
  /** the code as sent by the server (also when this client does not know it) */
  rawCode: string | null;
  message: string;
  details: unknown;
}

/**
 * Parse the body of a failed response. Known codes keep the server's (Polish) message; a code
 * from a newer server becomes `unknown` and keeps its message, so nothing breaks; a missing or
 * malformed body falls back to the status.
 */
export function parseApiError(status: number, data: unknown): ParsedApiError {
  const parsed = apiErrorBodySchema.safeParse(data);
  if (!parsed.success) {
    const code = STATUS_CODES[status] ?? 'unknown';
    return { code, rawCode: null, message: errorCodeMessage(code), details: undefined };
  }
  const { code: rawCode, message, details } = parsed.data.error;
  const code: ErrorCode = isApiErrorCode(rawCode) ? rawCode : 'unknown';
  return { code, rawCode, message: message.trim() || errorCodeMessage(code), details };
}
