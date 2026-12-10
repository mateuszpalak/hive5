import type { Project } from '@hive/contracts';
import type { Tx } from './db.ts';
import type { Logger } from './logger.ts';

/**
 * PLQ-631 (D89): a module's part of deleting an archived project for good. It runs inside the
 * transaction that deletes the project row and removes (or unlinks) the module's own rows only.
 * Throwing (e.g. a 409) cancels the whole delete. It may return work for after the commit (files on
 * disk), which runs once the project is gone; its errors are logged, not returned to the caller.
 */
export type ProjectDeleteHandler = (tx: Tx, project: Project) => Promise<void | (() => Promise<void>)>;

/** The handlers modules register with `ctx.onProjectDelete`, run by `DELETE /api/projects/:id`. */
export class ProjectDeletion {
  readonly #handlers: { module: string; fn: ProjectDeleteHandler }[] = [];
  readonly #log: Logger | undefined;

  constructor(log?: Logger) {
    this.#log = log;
  }

  register(module: string, fn: ProjectDeleteHandler): void {
    this.#handlers.push({ module, fn });
  }

  /** run every module's handler in the transaction; returns the work to do after the commit */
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
