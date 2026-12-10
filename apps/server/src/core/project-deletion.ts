import type { Project } from '@hive/contracts';
import type { Tx } from './db.ts';
import type { Logger } from './logger.ts';

export type ProjectDeleteHandler = (tx: Tx, project: Project) => Promise<void | (() => Promise<void>)>;

export class ProjectDeletion {
  readonly #handlers: { module: string; fn: ProjectDeleteHandler }[] = [];
  readonly #log: Logger | undefined;

  constructor(log?: Logger) {
    this.#log = log;
  }

  register(module: string, fn: ProjectDeleteHandler): void {
    this.#handlers.push({ module, fn });
  }

  async run(tx: Tx, project: Project): Promise<() => Promise<void>> {
    const after: { module: string; fn: () => Promise<void> }[] = [];
    for (const h of this.#handlers) {
      const next = await h.fn(tx, project);
      if (next) after.push({ module: h.module, fn: next });
    }
    return async () => {
      for (const a of after) {
        try {
          await a.fn();
        } catch (err) {
          this.#log?.error({ err, module: a.module, projectId: project.id }, 'project delete: cleanup after commit failed');
        }
      }
    };
  }
}
