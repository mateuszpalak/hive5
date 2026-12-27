import { z } from 'zod';

export const WATCH_LIST_LIMIT = 20;
export const WATCH_TEXT_LIMIT = 120;

const text = z.string().max(WATCH_TEXT_LIMIT);
const path = z.string().startsWith('/').max(512);

export const watchSnapshotSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  waiting: z.array(z.object({ key: text, kind: text, title: text, path, since: z.string() })).max(WATCH_LIST_LIMIT),
  agents: z.array(z.object({ id: text, name: text, status: z.enum(['working', 'blocked']), path })).max(WATCH_LIST_LIMIT),
  notifications: z.array(z.object({ id: text, title: text, from: text.nullable(), unread: z.boolean(), at: z.string(), path })).max(WATCH_LIST_LIMIT),
  unread: z.number().int().nonnegative(),
});

export type WatchSnapshot = z.infer<typeof watchSnapshotSchema>;

const PLUGIN = 'watch-bridge';

export class PlatformWatch {
  readonly available: boolean;

  constructor(available: boolean) {
    this.available = available;
  }

  async publish(snapshot: WatchSnapshot): Promise<void> {
    if (!this.available) return;
    const checked = watchSnapshotSchema.parse(snapshot);
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke(`plugin:${PLUGIN}|publish`, { snapshot: JSON.stringify(checked) });
  }

  async onOpen(handler: (path: string) => void): Promise<() => void> {
    if (!this.available) return () => {};
    const { addPluginListener } = await import('@tauri-apps/api/core');
    const listener = await addPluginListener(PLUGIN, 'open', (event: unknown) => {
      const parsed = z.object({ path }).safeParse(event);
      if (parsed.success && !parsed.data.path.startsWith('//')) handler(parsed.data.path);
    });
    return () => void listener.unregister();
  }
}
