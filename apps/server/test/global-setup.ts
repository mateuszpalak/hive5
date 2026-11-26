import type { TestProject } from 'vitest/node';
import { createTemplate, dropDatabase, newRunId } from './test-db.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    /** URL of the migrated template database for this test run */
    hiveTemplateDbUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const templateUrl = await createTemplate(newRunId());
  project.provide('hiveTemplateDbUrl', templateUrl);
  return async () => {
    await dropDatabase(templateUrl);
  };
}
