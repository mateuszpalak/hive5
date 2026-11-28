import { useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import type { Id } from '@hive/contracts';
import { clientId } from '@/lib/activity';
import { useWsEvent } from '@/lib/hooks';
import { play, shouldPlay, soundPrefs } from '@/lib/notification-sound';
import type { SoundEvent } from '@/lib/sounds';
import { platform } from '@/platform';
import { useSession } from './session';

const ACTIVE_TAB_KEY = 'hive.sound.activeTab';

function markActive(): void {
  try {
    localStorage.setItem(ACTIVE_TAB_KEY, clientId);
  } catch {
    /* storage unavailable: every tab counts as the active one */
  }
}

/** the tab I used last on this device — the only one that may ring from the background */
function lastActiveTab(): boolean {
  try {
    const id = localStorage.getItem(ACTIVE_TAB_KEY);
    return !id || id === clientId;
  } catch {
    return true;
  }
}

/**
 * W6 — event sounds that aren't notifications: my message went out, an approval was granted, a run
 * I started finished or failed, someone took over my handoff. Same rules as the notification buzz
 * (per-event switch, silent for what's on screen, one shared throttle across tabs); from the
 * background only the tab I used last rings.
 */
export function SoundBridge() {
  const { user, settings } = useSession();
  // path + query: a message in another tab of the open DM (`?c=`) is not on screen
  const pathname = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const myRuns = useRef(new Set<Id>());

  useEffect(() => {
    if (platform.isForeground()) markActive();
    const onFocus = () => markActive();
    window.addEventListener('focus', onFocus);
    window.addEventListener('pointerdown', onFocus, { capture: true, passive: true });
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pointerdown', onFocus, { capture: true });
    };
  }, []);

  const ring = (event: SoundEvent, link: string | null) => {
    const prefs = soundPrefs(settings);
    const foreground = platform.isForeground();
    if (shouldPlay(event, link, { prefs, foreground, pathname, nativeAllowed: lastActiveTab() })) play(event, prefs.volume);
  };

  useWsEvent('chat.message.created', ({ message }) => {
    if (message.author.kind === 'user' && message.author.id === user.id) ring('sent', null);
  });
  useWsEvent('agent.run.started', ({ runId, actingUserId, executorUserId }) => {
    if (actingUserId === user.id || executorUserId === user.id) myRuns.current.add(runId);
  });
  useWsEvent('agent.run.finished', ({ runId, status }) => {
    if (!myRuns.current.delete(runId)) return;
    if (status === 'succeeded') ring('runDone', `/agents/runs/${runId}`);
    else if (status === 'failed') ring('error', `/agents/runs/${runId}`);
  });
  useWsEvent('agent.approval.decided', ({ approval }) => {
    if (approval.status === 'approved' && (approval.actingUserId === user.id || approval.decidedBy === user.id)) ring('approved', null);
  });
  useWsEvent('team.handoff.changed', ({ handoff }) => {
    if (handoff.status === 'accepted' && handoff.requesterId === user.id && handoff.executorId !== user.id) ring('handoff', null);
  });
  return null;
}
