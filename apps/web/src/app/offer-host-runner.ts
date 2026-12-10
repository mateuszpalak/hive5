const OFFER_HOST_KEY = 'hive5.offerHostRunner';

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function markOfferHostRunner(sshHost?: string): void {
  try {
    session()?.setItem(OFFER_HOST_KEY, sshHost || '1');
  } catch {}
}

export function hostRunnerOffer(): { sshHost?: string } | null {
  let value: string | null = null;
  try {
    value = session()?.getItem(OFFER_HOST_KEY) ?? null;
  } catch {
    return null;
  }
  if (value === null) return null;
  return value && value !== '1' ? { sshHost: value } : {};
}

export function clearHostRunnerOffer(): void {
  try {
    session()?.removeItem(OFFER_HOST_KEY);
  } catch {}
}
