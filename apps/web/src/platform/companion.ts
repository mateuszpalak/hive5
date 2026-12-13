import type { CompanionLook_Serialize, CompanionSettings_Serialize } from './bindings';
import { desktopCommands, run, type DesktopCommands } from './commands';
import { platformMessages } from './messages';

export type CompanionSettings = CompanionSettings_Serialize;
export type CompanionSize = CompanionSettings['size'];
export type CompanionLook = CompanionLook_Serialize;

export const COMPANION_SIZES: readonly CompanionSize[] = ['small', 'medium'];
export const COMPANION_LOOK_EVENT = 'companion-look';
export const COMPANION_OPEN_GUIDE_EVENT = 'companion-open-guide';

function need<F>(fn: F | undefined, name: string): F {
  if (!fn) throw new Error(platformMessages.t('error.noCommand', { name }));
  return fn;
}

type Listen = (event: string, handler: () => void) => Promise<() => void>;

async function tauriListen(event: string, handler: () => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen(event, handler);
}

export class PlatformCompanion {
  readonly available: boolean;
  readonly #commands: () => Promise<Partial<DesktopCommands>>;
  readonly #listen: Listen;
  #lastLook: string | null = null;

  constructor(available: boolean, deps: { commands?: () => Promise<Partial<DesktopCommands>>; listen?: Listen } = {}) {
    this.available = available;
    this.#commands = deps.commands ?? desktopCommands;
    this.#listen = deps.listen ?? tauriListen;
  }

  async #native(): Promise<Partial<DesktopCommands>> {
    return this.#commands();
  }

  async status(): Promise<CompanionSettings> {
    const c = await this.#native();
    return run(need(c.companionStatus, 'companionStatus')());
  }

  async configure(settings: CompanionSettings): Promise<CompanionSettings> {
    const c = await this.#native();
    return run(need(c.companionConfigure, 'companionConfigure')(settings));
  }

  async resetPosition(): Promise<void> {
    const c = await this.#native();
    await run(need(c.companionResetPosition, 'companionResetPosition')());
  }

  async setLook(look: CompanionLook): Promise<void> {
    if (!this.available) return;
    const key = JSON.stringify(look);
    if (key === this.#lastLook) return;
    this.#lastLook = key;
    const c = await this.#commands();
    await run(need(c.companionSetLook, 'companionSetLook')(look)).catch(() => {
      this.#lastLook = null;
    });
  }

  onOpenGuide(listener: () => void): () => void {
    if (!this.available) return () => {};
    let stop: (() => void) | null = null;
    let stopped = false;
    void this.#listen(COMPANION_OPEN_GUIDE_EVENT, listener).then((un) => {
      if (stopped) un();
      else stop = un;
    });
    return () => {
      stopped = true;
      stop?.();
    };
  }
}

export interface CompanionWindow {
  look(): Promise<CompanionLook>;
  onLook(handler: (look: CompanionLook) => void): Promise<() => void>;
  openGuide(): Promise<void>;
  hide(): Promise<void>;
  startDragging(): Promise<void>;
  moveBy(dx: number, dy: number): Promise<void>;
}

export const companionWindow: CompanionWindow = {
  async look() {
    const c = await desktopCommands();
    return run(c.companionLook());
  },
  async onLook(handler) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<CompanionLook>(COMPANION_LOOK_EVENT, (e) => handler(e.payload));
  },
  async openGuide() {
    const c = await desktopCommands();
    await run(c.companionOpenGuide());
  },
  async hide() {
    const c = await desktopCommands();
    await run(c.companionHide());
  },
  async startDragging() {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  },
  async moveBy(dx, dy) {
    const { getCurrentWindow, PhysicalPosition } = await import('@tauri-apps/api/window');
    const w = getCurrentWindow();
    const at = await w.outerPosition();
    await w.setPosition(new PhysicalPosition(at.x + dx, at.y + dy));
  },
};
