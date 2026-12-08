import { SERVER_MESSAGES_EN, SERVER_MESSAGES_PL, isServerMessageKey, localizeKindParams, systemMessageI18n, type ServerMessage } from '@hive/contracts';
import { defineMessages, type Translation } from './i18n';

/**
 * PLQ-485 (D42): text the server sends as a message key (API errors, system messages in chat),
 * translated with the active language. The catalog itself lives in `@hive/contracts`
 * (`server-messages.*.ts`) because the server renders the same keys for notifications and seeded
 * names; it is registered here like every web catalog (completeness and em dash tests).
 */
export const serverMessages = defineMessages('server', SERVER_MESSAGES_EN, SERVER_MESSAGES_PL as Translation<typeof SERVER_MESSAGES_EN>);

type Params = Readonly<Record<string, string | number>>;
const translate = serverMessages.tKey;

/** The text of a server message key in the active language, or `fallback` (the server text) for a key this client does not know. */
export function serverMessageText(key: string | null | undefined, params: Params | undefined, fallback: string): string {
  if (!key || !isServerMessageKey(key)) return fallback;
  return translate(
    key,
    localizeKindParams(params, (k) => translate(k)),
  );
}

/**
 * PLQ-490: a text the server sends in English next to its message key (`{ key, params }`), e.g. the
 * object and outcome of an agent activity row: the active language, or `fallback` for a missing
 * or unknown key.
 */
export function serverText(i18n: ServerMessage | null | undefined, fallback: string): string {
  return serverMessageText(i18n?.key, i18n?.params, fallback);
}

/**
 * The body of a system chat message in the active language (`metadata.i18n`, or the viewer's own
 * version in `metadata.i18nFor`), else its stored body.
 */
export function systemMessageBody(message: { body: string; metadata?: unknown }, viewerId?: string): string {
  const i18n = systemMessageI18n(message.metadata, viewerId);
  return i18n ? serverMessageText(i18n.key, i18n.params, message.body) : message.body;
}
