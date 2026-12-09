import {
  contractIssues,
  wsServerMessageSchema,
  type ContractIssue,
  type HiveEventMap,
  type HiveEventType,
  type Id,
  type PresenceStatus,
  type WsClientMessage,
  type WsServerMessage,
} from '@hive/contracts';
import { platform } from '@/platform';
import { orgModules } from './org-modules';
import { serverContract } from './server-contract';

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed';

type EventListener<K extends HiveEventType> = (payload: HiveEventMap[K], ts: string) => void;
type FrameListener = (msg: WsServerMessage) => void;

export interface TypingEntry {
  userId: Id;
  channelId: Id;
  threadId: Id | null;
  until: number;
}

const TYPING_TTL_MS = 4000;

/** what kind of frame was dropped, for the debug log (never its contents) */
function frameKind(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) return typeof raw;
  const t: unknown = Reflect.get(raw, 't');
  const type: unknown = Reflect.get(raw, 'type');
  const name = typeof t === 'string' ? t.slice(0, 40) : 'unknown';
  return typeof type === 'string' ? `${name}:${type.slice(0, 80)}` : name;
}

/**
 * WebSocket client with automatic reconnect (exponential backoff + jitter), topic subscriptions
 * that survive reconnects, presence and typing state. One shared instance: `ws`.
 */
export class WsClient {
  #socket: WebSocket | null = null;
  #status: WsStatus = 'idle';
  #attempt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #shouldRun = false;
  #topics = new Map<string, number>(); // ref counts
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one map for every event type; the typed on() keeps the type per key
  #eventListeners = new Map<string, Set<EventListener<any>>>();
  #frameListeners = new Set<FrameListener>();
  #statusListeners = new Set<() => void>();
  #presence = new Map<Id, PresenceStatus>();
  #presenceListeners = new Set<() => void>();
  #typing: TypingEntry[] = [];
  #typingListeners = new Set<() => void>();
  #queue: WsClientMessage[] = [];
  #dropped = 0;
  #urlFactory: () => string;
  #WebSocketImpl: typeof WebSocket;
  userId: Id | null = null;
  /** id of this connection (from the server's hello), e.g. to tell this device from others */
  connectionId: string | null = null;

  constructor(urlFactory: () => string = () => platform.wsUrl(), impl: typeof WebSocket = globalThis.WebSocket) {
    this.#urlFactory = urlFactory;
    this.#WebSocketImpl = impl;
  }

  get status(): WsStatus {
    return this.#status;
  }

  start(): void {
    if (this.#shouldRun) return;
    this.#shouldRun = true;
    this.#connect();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.#reconnectNow);
      document.addEventListener('visibilitychange', this.#onVisibility);
    }
  }

  stop(): void {
    this.#shouldRun = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#socket?.close(1000, 'client stop');
    this.#socket = null;
    this.#presence.clear();
    this.#setStatus('idle');
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.#reconnectNow);
      document.removeEventListener('visibilitychange', this.#onVisibility);
    }
  }

  /** Drop the connection and reconnect immediately (e.g. after login with a new token). */
  restart(): void {
    this.stop();
    this.start();
  }

  #reconnectNow = () => {
    if (!this.#shouldRun || this.#status === 'open' || this.#status === 'connecting') return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#attempt = 0;
    this.#connect();
  };

  // presence (online/away + activity heartbeat) is sent by the shell's activity tracker (lib/activity)
  #onVisibility = () => {
    if (document.visibilityState === 'visible') this.#reconnectNow();
  };

  #connect(): void {
    if (!this.#shouldRun) return;
    this.#setStatus('connecting');
    let socket: WebSocket;
    try {
      socket = new this.#WebSocketImpl(this.#urlFactory());
    } catch {
      this.#scheduleReconnect();
      return;
    }
    this.#socket = socket;
    socket.onopen = () => {
      this.#attempt = 0;
      this.#setStatus('open');
      const topics = [...this.#topics.keys()];
      if (topics.length) this.#rawSend({ t: 'subscribe', topics });
      for (const msg of this.#queue.splice(0)) this.#rawSend(msg);
    };
    socket.onmessage = (ev) => {
      const msg = this.#parse(ev.data);
      if (msg) this.#handle(msg);
    };
    socket.onclose = (ev) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#setStatus('closed');
      if (ev.code === 4401) return; // unauthorized → the app will show the login screen
      this.#scheduleReconnect();
    };
    socket.onerror = () => socket.close();
  }

  /** PLQ-515: a frame that is not JSON or not a valid server message is dropped and counted, never thrown */
  #parse(data: unknown): WsServerMessage | null {
    let raw: unknown;
    try {
      raw = JSON.parse(String(data));
    } catch {
      this.#drop('not JSON', []);
      return null;
    }
    const parsed = wsServerMessageSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    this.#drop(frameKind(raw), contractIssues(parsed.error));
    return null;
  }

  #drop(kind: string, issues: ContractIssue[]): void {
    this.#dropped++;
    console.debug('[ws] dropped an invalid server message', { kind, issues, dropped: this.#dropped });
  }

  /** how many server messages were dropped as invalid since this client was created */
  get droppedMessages(): number {
    return this.#dropped;
  }

  #scheduleReconnect(): void {
    if (!this.#shouldRun) return;
    const delay = Math.min(30_000, 500 * 2 ** this.#attempt) * (0.7 + Math.random() * 0.6);
    this.#attempt++;
    this.#timer = setTimeout(() => this.#connect(), delay);
  }

  #handle(msg: WsServerMessage): void {
    switch (msg.t) {
      case 'hello':
        this.userId = msg.userId;
        this.connectionId = msg.connectionId;
        // PLQ-421: compared on every connect: a reconnect may land on an updated server
        serverContract.announce(msg);
        // PLQ-639 (D86): the modules switched off in each org of the connection (absent on older servers)
        orgModules.announce(msg.modulesOff);
        this.#presence = new Map(msg.online.map((o) => [o.userId, o.status]));
        this.#presence.set(msg.userId, 'online');
        this.#emitPresence();
        break;
      case 'presence':
        if (msg.status === 'offline') this.#presence.delete(msg.userId);
        else this.#presence.set(msg.userId, msg.status);
        this.#emitPresence();
        break;
      case 'typing': {
        const now = Date.now();
        this.#typing = this.#typing.filter((t) => t.until > now && !(t.userId === msg.userId && t.channelId === msg.channelId && t.threadId === msg.threadId));
        this.#typing.push({ userId: msg.userId, channelId: msg.channelId, threadId: msg.threadId, until: now + TYPING_TTL_MS });
        this.#typingListeners.forEach((l) => l());
        setTimeout(() => this.#typingListeners.forEach((l) => l()), TYPING_TTL_MS + 50);
        break;
      }
      case 'event':
        // PLQ-639 (D86): an admin switched a module; kept here so the state is current before any listener runs
        if (msg.type === 'modules.changed') orgModules.setStates(msg.payload.orgId, msg.payload.modules);
        for (const l of this.#eventListeners.get(msg.type) ?? []) l(msg.payload, msg.ts);
        break;
    }
    for (const l of this.#frameListeners) l(msg);
  }

  #rawSend(msg: WsClientMessage): void {
    this.#socket?.send(JSON.stringify(msg));
  }

  /** Send now, or queue until the connection is open (ping/typing are dropped instead). */
  send(msg: WsClientMessage): void {
    if (this.#status === 'open' && this.#socket?.readyState === 1) this.#rawSend(msg);
    else if (msg.t !== 'typing' && msg.t !== 'ping') this.#queue.push(msg);
  }

  /** Subscribe to a server topic (ref-counted); returns unsubscribe. */
  subscribe(topic: string): () => void {
    const n = this.#topics.get(topic) ?? 0;
    this.#topics.set(topic, n + 1);
    if (n === 0 && this.#status === 'open') this.#rawSend({ t: 'subscribe', topics: [topic] });
    return () => {
      const left = (this.#topics.get(topic) ?? 1) - 1;
      if (left > 0) this.#topics.set(topic, left);
      else {
        this.#topics.delete(topic);
        if (this.#status === 'open') this.#rawSend({ t: 'unsubscribe', topics: [topic] });
      }
    };
  }

  on<K extends HiveEventType>(type: K, listener: EventListener<K>): () => void {
    let set = this.#eventListeners.get(type);
    if (!set) this.#eventListeners.set(type, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  onFrame(listener: FrameListener): () => void {
    this.#frameListeners.add(listener);
    return () => this.#frameListeners.delete(listener);
  }

  onStatus(listener: () => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  sendTyping(channelId: Id, threadId: Id | null = null): void {
    this.send({ t: 'typing', channelId, threadId });
  }

  presence(userId: Id): PresenceStatus {
    return this.#presence.get(userId) ?? 'offline';
  }
  presenceSnapshot(): ReadonlyMap<Id, PresenceStatus> {
    return this.#presence;
  }
  onPresence(listener: () => void): () => void {
    this.#presenceListeners.add(listener);
    return () => this.#presenceListeners.delete(listener);
  }
  #emitPresence(): void {
    this.#presence = new Map(this.#presence); // new identity for useSyncExternalStore
    this.#presenceListeners.forEach((l) => l());
  }

  typing(channelId: Id, threadId: Id | null = null): TypingEntry[] {
    const now = Date.now();
    return this.#typing.filter((t) => t.until > now && t.channelId === channelId && t.threadId === threadId && t.userId !== this.userId);
  }
  onTyping(listener: () => void): () => void {
    this.#typingListeners.add(listener);
    return () => this.#typingListeners.delete(listener);
  }

  #setStatus(status: WsStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    this.#statusListeners.forEach((l) => l());
  }
}

export const ws = new WsClient();
