type FinishHandler = Animation['onfinish'];

function inheritedProperty(prototype: object, name: string): PropertyDescriptor | undefined {
  for (let owner: object | null = prototype; owner; owner = Object.getPrototypeOf(owner) as object | null) {
    const property = Object.getOwnPropertyDescriptor(owner, name);
    if (property) return property;
  }
  return undefined;
}

export function callOnfinishWithTheAnimation(): void {
  const original = inheritedProperty(Animation.prototype, 'onfinish');
  if (!original?.set) throw new Error('The simulated browser no longer has Animation.onfinish: remove this workaround');
  const setOriginal = original.set;
  const handlers = new WeakMap<Animation, NonNullable<FinishHandler>>();
  Object.defineProperty(Animation.prototype, 'onfinish', {
    configurable: true,
    enumerable: original.enumerable ?? true,
    get(this: Animation): FinishHandler {
      return handlers.get(this) ?? null;
    },
    set(this: Animation, handler: FinishHandler) {
      if (handler) handlers.set(this, handler);
      else handlers.delete(this);
      setOriginal.call(this, handler ? handler.bind(this) : null);
    },
  });
}
