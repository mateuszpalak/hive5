import { SERVER_MESSAGES_EN, SERVER_MESSAGES_PL, isServerMessageKey, localizeKindParams, systemMessageI18n, type ServerMessage } from '@hive/contracts';
import { defineMessages, type Translation } from './i18n';

export const serverMessages = defineMessages('server', SERVER_MESSAGES_EN, SERVER_MESSAGES_PL as Translation<typeof SERVER_MESSAGES_EN>);

type Params = Readonly<Record<string, string | number>>;
const translate = serverMessages.tKey;

export function serverMessageText(key: string | null | undefined, params: Params | undefined, fallback: string): string {
  if (!key || !isServerMessageKey(key)) return fallback;
  return translate(
    key,
    localizeKindParams(params, (k) => translate(k)),
  );
}

export function serverText(i18n: ServerMessage | null | undefined, fallback: string): string {
  return serverMessageText(i18n?.key, i18n?.params, fallback);
}

export function systemMessageBody(message: { body: string; metadata?: unknown }, viewerId?: string): string {
  const i18n = systemMessageI18n(message.metadata, viewerId);
  return i18n ? serverMessageText(i18n.key, i18n.params, message.body) : message.body;
}
