import { PASSWORD_MIN_LENGTH } from '@hive/contracts';
import { ApiError } from '@/lib/api';
import { firstRunMessages } from './messages';

function fallback(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function setupErrorText(err: unknown): string {
  const { t } = firstRunMessages;
  if (!(err instanceof ApiError)) return fallback(err);
  switch (err.code) {
    case 'invalid_setup_token':
      return t('error.invalidSetupToken');
    case 'already_set_up':
      return t('error.alreadySetUp');
    case 'weak_password':
      return t('error.weakPassword', { min: PASSWORD_MIN_LENGTH });
    case 'rate_limited':
      return t('error.rateLimited');
    case 'validation_failed':
      return t('error.validation');
    case 'network':
      return t('error.network');
    default:
      return err.message;
  }
}

export function passwordLoginErrorText(err: unknown): string {
  const { t } = firstRunMessages;
  if (!(err instanceof ApiError)) return fallback(err);
  switch (err.code) {
    case 'invalid_credentials':
    case 'validation_failed':
      return t('error.invalidCredentials');
    case 'forbidden':
      return t('error.forbidden');
    case 'rate_limited':
      return t('error.rateLimited');
    case 'network':
      return t('error.network');
    default:
      return err.message;
  }
}

export function signupErrorText(err: unknown): string {
  const { t } = firstRunMessages;
  if (!(err instanceof ApiError)) return fallback(err);
  switch (err.code) {
    case 'forbidden':
      return t('error.signupRefused');
    case 'feature_disabled':
      return t('error.passwordDisabled');
    case 'weak_password':
      return t('error.weakPassword', { min: PASSWORD_MIN_LENGTH });
    case 'rate_limited':
      return t('error.rateLimited');
    case 'validation_failed':
      return t('error.validation');
    case 'network':
      return t('error.network');
    default:
      return err.message;
  }
}
