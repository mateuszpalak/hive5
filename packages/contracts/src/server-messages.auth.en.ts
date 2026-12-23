import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_AUTH_EN = {
  passwordTooShort: 'The password must have at least {min} characters',
  apiTokenAppOnly: 'Create an API token in the Hive5 app; an API token cannot create another one',
  passwordChangeAppOnly: 'Change the password in the Hive5 app; an API token cannot do it',
  passwordNotSet: 'This account signs in without a password. An operator can set one on the server',
  currentPasswordWrong: 'The current password is wrong',
  invalidEmailOrPassword: 'Wrong e-mail or password',
  signupNotPossible: 'This e-mail cannot create an account here. If you already have one, sign in; otherwise ask an admin for an invite',
  passwordAuthDisabled: 'E-mail and password sign-in is turned off on this server',
  tooManyLoginAttempts: 'Too many failed attempts. Try again in {minutes} minutes',
} as const satisfies ServerMessageCatalog;
