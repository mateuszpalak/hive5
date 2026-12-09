/**
 * PLQ-580 (D60 h3), PLQ-635: right after the first admin was created (PLQ-527, the first-run setup
 * in the shell) the next screen offers registering this server's host as their runner. The shell
 * sets the offer; the runners module's "Add a device" card reads and clears it (`@/shell`). Session
 * storage: the offer lives only in this browser tab.
 */

/** set by the first-run admin setup so the first screen offers this host as a runner */
const OFFER_HOST_KEY = 'hive5.offerHostRunner';

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The first admin was just created: the next screen offers registering this host as their runner
 * (h3). `sshHost`: the SSH host the desktop's VPS wizard installed the server on (PLQ-588), which
 * the host card then uses instead of guessing it from the server address.
 */
export function markOfferHostRunner(sshHost?: string): void {
  try {
    session()?.setItem(OFFER_HOST_KEY, sshHost || '1');
  } catch {
    // private mode / blocked storage: no offer
  }
}

/** The pending offer: `null` when there is none, else the SSH host stored with it (if any). */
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

/** The offer was shown (a device was added, or the person dismissed the card). */
export function clearHostRunnerOffer(): void {
  try {
    session()?.removeItem(OFFER_HOST_KEY);
  } catch {
    // private mode / blocked storage: nothing stored
  }
}
