import type { SERVER_MESSAGES_AUTH_EN } from './server-messages.auth.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_AUTH_PL: ServerTranslation<typeof SERVER_MESSAGES_AUTH_EN> = {
  passwordTooShort: 'Hasło musi mieć co najmniej {min} znaków',
  invalidEmailOrPassword: 'Nieprawidłowy e-mail lub hasło',
  signupNotPossible: 'Na ten e-mail nie można tu założyć konta. Jeśli masz już konto, zaloguj się; w przeciwnym razie poproś administratora o zaproszenie',
  passwordAuthDisabled: 'Logowanie e-mailem i hasłem jest wyłączone na tym serwerze',
  tooManyLoginAttempts: 'Zbyt wiele nieudanych prób. Spróbuj ponownie za {minutes} min',
};
