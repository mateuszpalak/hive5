import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_AUTH_EN = {
  passwordTooShort: 'The password must have at least {min} characters',
  invalidEmailOrPassword: 'Wrong e-mail or password',
  signupNotPossible:
    'The account could not be created. Use the link from an invite sent to this e-mail. If you have no such link, or the invite is old, ask an admin to send it again. If you already have an account, sign in',
  passwordAuthDisabled: 'E-mail and password sign-in is turned off on this server',
  tooManyLoginAttempts: 'Too many failed attempts. Try again in {minutes} minutes',
} as const satisfies ServerMessageCatalog;
