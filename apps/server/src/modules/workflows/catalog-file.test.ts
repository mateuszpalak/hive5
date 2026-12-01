import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCatalogWorkflowFile } from './service.ts';

describe('readCatalogWorkflowFile', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-wf-file-'));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  const logger = () => {
    const seen: string[] = [];
    return { seen, log: { warn: (_obj: object, msg: string) => void seen.push(msg) } };
  };

  it('reads a workflow.json object', async () => {
    const path = join(root, 'ok.json');
    await writeFile(path, JSON.stringify({ name: 'Flow', nodes: [], edges: [] }));
    const { seen, log } = logger();
    expect(await readCatalogWorkflowFile(path, log)).toEqual({ name: 'Flow', nodes: [], edges: [] });
    expect(seen).toEqual([]);
  });

  it('reads a missing, corrupt or non-object file as {} and logs a warning', async () => {
    const corrupt = join(root, 'corrupt.json');
    const list = join(root, 'list.json');
    await writeFile(corrupt, '{not json');
    await writeFile(list, '[1, 2]');
    const { seen, log } = logger();
    for (const path of [join(root, 'missing.json'), corrupt, list]) expect(await readCatalogWorkflowFile(path, log)).toEqual({});
    expect(seen).toHaveLength(3);
  });
});
