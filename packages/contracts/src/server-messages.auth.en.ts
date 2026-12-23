import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_AUTH_EN = {
  passwordTooShort: 'The password must have at least {min} characters',
  apiTokenAppOnly: 'Create an API token in the Hive5 app; an API token cannot create another one',
  passwordChangeAppOnly: 'Change the password in the Hive5 app; an API token cannot do it',
  passwordNotSet: 'This account signs in without a password. An operator can set one on the server',
  currentPasswordWrong: 'The current password is wrong',
  invalidEmailOrPassword: 'Wrong e-mail or password',
  signupNotPossible:
    'The account could not be created. Use the link from an invite sent to this e-mail. If you have no such link, or the invite is old, ask an admin to send it again. If you already have an account, sign in',
  passwordAuthDisabled: 'E-mail and password sign-in is turned off on this server',
  tooManyLoginAttemptsSeconds: 'Too many failed attempts. Try again in {seconds} s',
  tooManyLoginAttempts: 'Too many failed attempts. Try again in {minutes} min',
} as const satisfies ServerMessageCatalog;
