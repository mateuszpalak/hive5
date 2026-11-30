import { SERVER_MESSAGES_EN, SERVER_MESSAGES_PL, isServerMessageKey, systemMessageI18n } from '@hive/contracts';
import { defineMessages, type Translation } from './i18n';

/**
 * PLQ-485 (D42): text the server sends as a message key (API errors, system messages in chat),
 * translated with the active language. The catalog itself lives in `@hive/contracts`
 * (`server-messages.*.ts`) because the server renders the same keys for notifications and seeded
 * names; it is registered here like every web catalog (completeness and em dash tests).
 */
export const serverMessages = defineMessages('server', SERVER_MESSAGES_EN, SERVER_MESSAGES_PL as Translation<typeof SERVER_MESSAGES_EN>);

type Params = Readonly<Record<string, string | number>>;
const translate = serverMessages.t as unknown as (key: string, params?: Params) => string;

/** The text of a server message key in the active language, or `fallback` (the server text) for a key this client does not know. */
export function serverMessageText(key: string | null | undefined, params: Params | undefined, fallback: string): string {
  if (!key || !isServerMessageKey(key)) return fallback;
  return translate(key, params);
}

/** The body of a system chat message in the active language (`metadata.i18n`), else its stored body. */
export function systemMessageBody(message: { body: string; metadata?: unknown }): string {
  const i18n = systemMessageI18n(message.metadata);
  return i18n ? serverMessageText(i18n.key, i18n.params, message.body) : message.body;
}
