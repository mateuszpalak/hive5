import type { HiveServiceName, HiveServices } from '@hive/contracts';
import { ServiceUnavailableError } from './errors.ts';

export interface ServiceRegistryApi {
  /** Provide a service implementation (normally once, from the owning module's register()). */
  provide<K extends HiveServiceName>(name: K, impl: HiveServices[K]): void;
  has(name: HiveServiceName): boolean;
  /** The service or undefined — for optional dependencies. */
  optional<K extends HiveServiceName>(name: K): HiveServices[K] | undefined;
  /** The service or throws ServiceUnavailableError. Same as `services.<name>`. */
  get<K extends HiveServiceName>(name: K): HiveServices[K];
}

/**
 * `ctx.services.<name>` resolves lazily on property access, so modules can reference each other
 * regardless of registration order — as long as they access the service at call time.
 */
export type ServiceRegistry = ServiceRegistryApi & Readonly<HiveServices>;

const API_KEYS = new Set(['provide', 'has', 'optional', 'get']);

export function createServiceRegistry(): ServiceRegistry {
  const impls = new Map<string, unknown>();
  const api: ServiceRegistryApi = {
    provide(name, impl) {
      if (impls.has(name)) throw new Error(`Serwis "${name}" został już zarejestrowany`);
      impls.set(name, impl);
    },
    has: (name) => impls.has(name),
    optional: (name) => impls.get(name) as never,
    get(name) {
      const impl = impls.get(name);
      if (impl === undefined) throw new ServiceUnavailableError(name);
      return impl as never;
    },
  };
  return new Proxy(api, {
    get(target, prop, receiver) {
      if (typeof prop !== 'string' || API_KEYS.has(prop)) return Reflect.get(target, prop, receiver);
      if (prop === 'then') return undefined; // not a thenable
      return api.get(prop as HiveServiceName);
    },
  }) as ServiceRegistry;
}
