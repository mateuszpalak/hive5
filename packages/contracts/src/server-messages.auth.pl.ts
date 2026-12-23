import type { SERVER_MESSAGES_AUTH_EN } from './server-messages.auth.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_AUTH_PL: ServerTranslation<typeof SERVER_MESSAGES_AUTH_EN> = {
  passwordTooShort: 'Hasło musi mieć co najmniej {min} znaków',
  invalidEmailOrPassword: 'Nieprawidłowy e-mail lub hasło',
  signupNotPossible:
    'Nie udało się założyć konta. Użyj linku z zaproszenia wysłanego na ten e-mail. Jeśli nie masz takiego linku albo zaproszenie jest stare, poproś administratora o ponowne wysłanie. Jeśli masz już konto, zaloguj się',
  passwordAuthDisabled: 'Logowanie e-mailem i hasłem jest wyłączone na tym serwerze',
  tooManyLoginAttempts: 'Zbyt wiele nieudanych prób. Spróbuj ponownie za {minutes} min',
};
