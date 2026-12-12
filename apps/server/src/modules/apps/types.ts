import type { Id } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';
import type { LoadedIntegration } from './store.ts';

declare module '@hive/contracts' {
  interface AppsService {
    tools(orgId: Id, slugs?: string[]): Promise<ToolDefinition[]>;
    load(orgId: Id, slug: string): Promise<LoadedIntegration | null>;
  }
}
