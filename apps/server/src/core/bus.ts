import type { Audience, AudienceSpec, HiveEventMap, HiveEventType, Id, WsServerMessage } from '@hive/contracts';
import type { Logger } from './logger.ts';

export interface EventMeta {
  type: HiveEventType;
  ts: string;
  audience?: Audience;
}

export type EventHandler<K extends HiveEventType> = (payload: HiveEventMap[K], meta: EventMeta) => void | Promise<void>;
export type AnyEventHandler = <K extends HiveEventType>(type: K, payload: HiveEventMap[K], meta: EventMeta) => void | Promise<void>;

export type AudienceResolver = (id: Id) => Promise<Id[]>;
export type TopicAuthorizer = (userId: Id, topic: string) => Promise<boolean> | boolean;

export interface BusTransport {
  sendToUsers(userIds: Iterable<Id>, message: WsServerMessage): void;
  sendToTopic(topic: string, message: WsServerMessage): void;
}

export interface EmitOptions {
  audience?: Audience;
}

type ResolverKind = 'org' | 'channel' | 'project';

export class EventBus {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one map for every event type; on() and emit() keep the type per key
  #handlers = new Map<string, Set<EventHandler<any>>>();
  #anyHandlers = new Set<AnyEventHandler>();
  #resolvers = new Map<ResolverKind, AudienceResolver>();
  #authorizers = new Map<string, TopicAuthorizer>();
  #transport: BusTransport | null = null;
  #pending = new Set<Promise<unknown>>();
  #lookups = new Set<Promise<unknown>>();
  #log: Logger | undefined;

  constructor(log?: Logger) {
    this.#log = log;
  }

  on<K extends HiveEventType>(type: K, handler: EventHandler<K>): () => void {
    let set = this.#handlers.get(type);
    if (!set) this.#handlers.set(type, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  once<K extends HiveEventType>(type: K, handler: EventHandler<K>): () => void {
    const off = this.on(type, (payload, meta) => {
      off();
      return handler(payload, meta);
    });
    return off;
  }

  onAny(handler: AnyEventHandler): () => void {
    this.#anyHandlers.add(handler);
    return () => this.#anyHandlers.delete(handler);
  }

  waitFor<K extends HiveEventType>(type: K, predicate: (payload: HiveEventMap[K]) => boolean = () => true, timeoutMs = 5000): Promise<HiveEventMap[K]> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timeout waiting for ${type}`));
      }, timeoutMs);
      const off = this.on(type, (payload) => {
        if (!predicate(payload)) return;
        clearTimeout(timer);
        off();
        resolve(payload);
      });
    });
  }

  async emit<K extends HiveEventType>(type: K, payload: HiveEventMap[K], options: EmitOptions = {}): Promise<void> {
    const meta: EventMeta = { type, ts: new Date().toISOString(), ...(options.audience ? { audience: options.audience } : {}) };

    for (const handler of this.#handlers.get(type) ?? []) this.#schedule(() => handler(payload, meta), type);
    for (const handler of this.#anyHandlers) this.#schedule(() => handler(type, payload, meta), type);

    if (options.audience && this.#transport) {
      const frame = { t: 'event', type, payload, ts: meta.ts } as WsServerMessage;
      await this.deliver(options.audience, frame);
    }
  }

  async deliver(audience: Audience, frame: WsServerMessage): Promise<void> {
    if (!this.#transport) return;
    const { userIds, topics } = await this.resolveAudience(audience);
    if (userIds.size > 0) this.#transport.sendToUsers(userIds, frame);
    for (const topic of topics) this.#transport.sendToTopic(topic, frame);
  }

  async resolveAudience(audience: Audience): Promise<{ userIds: Set<Id>; topics: string[] }> {
    const lookup = this.#resolve(audience);
    this.#lookups.add(lookup);
    try {
      return await lookup;
    } finally {
      this.#lookups.delete(lookup);
    }
  }

  async lookupsInFlightSettled(): Promise<void> {
    await Promise.allSettled([...this.#lookups]);
  }

  async #resolve(audience: Audience): Promise<{ userIds: Set<Id>; topics: string[] }> {
    const specs: AudienceSpec[] = Array.isArray(audience) ? audience : [audience];
    const userIds = new Set<Id>();
    const topics: string[] = [];
    for (const spec of specs) {
      if ('users' in spec) {
        const current = spec.org ? new Set(await this.#lookUp('org', spec.org)) : null;
        for (const id of spec.users) if (!current || current.has(id)) userIds.add(id);
      } else if ('topic' in spec) {
        topics.push(spec.topic);
      } else {
        const [kind, id] = 'org' in spec ? (['org', spec.org] as const) : 'channel' in spec ? (['channel', spec.channel] as const) : (['project', spec.project] as const);
        for (const uid of await this.#lookUp(kind, id)) userIds.add(uid);
      }
    }
    return { userIds, topics };
  }

  async #lookUp(kind: ResolverKind, id: Id): Promise<Id[]> {
    const resolver = this.#resolvers.get(kind);
    if (!resolver) {
      this.#log?.warn({ kind }, 'no audience resolver registered; event not delivered to this audience');
      return [];
    }
    try {
      return await resolver(id);
    } catch (err) {
      this.#log?.error({ err, kind, id }, 'audience resolver failed');
      return [];
    }
  }

  registerAudienceResolver(kind: ResolverKind, resolver: AudienceResolver): void {
    this.#resolvers.set(kind, resolver);
  }

  hasAudienceResolver(kind: ResolverKind): boolean {
    return this.#resolvers.has(kind);
  }

  registerTopicAuthorizer(prefix: string, authorizer: TopicAuthorizer): void {
    this.#authorizers.set(prefix, authorizer);
  }

  async authorizeTopic(userId: Id, topic: string): Promise<boolean> {
    const prefix = topic.includes(':') ? topic.slice(0, topic.indexOf(':')) : topic;
    const authorizer = this.#authorizers.get(prefix);
    if (!authorizer) return false;
    try {
      return await authorizer(userId, topic);
    } catch (err) {
      this.#log?.error({ err, topic }, 'topic authorizer failed');
      return false;
    }
  }

  setTransport(transport: BusTransport | null): void {
    this.#transport = transport;
  }

  async idle(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  #schedule(fn: () => void | Promise<void>, type: string): void {
    const p: Promise<void> = Promise.resolve()
      .then(fn)
      .catch((err) => this.#log?.error({ err, event: type }, 'event handler failed'))
      .finally(() => this.#pending.delete(p));
    this.#pending.add(p);
  }
}
