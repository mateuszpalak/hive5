import { describe, expect, it } from 'vitest';
import type { DiffLine, ResultFileDiff } from '@hive/contracts';
import { readingOrder } from '../reading-order.ts';

function file(path: string, ...added: string[]): ResultFileDiff {
  const lines = added.map((text, i): DiffLine => ({ kind: 'add', oldNo: null, newNo: i + 1, text }));
  return { path, oldPath: null, change: 'added', additions: added.length, deletions: 0, binary: false, tooLarge: false, hunks: [{ header: '@@', oldStart: 0, newStart: 1, lines }] };
}

describe('readingOrder', () => {
  it('starts with what the rest builds on and ends with the tests', () => {
    expect(
      readingOrder([
        file('test/refund.test.ts', "import { refund } from '../src/refund';"),
        file('src/ui/Button.tsx', "import { send } from '@/bank/send';"),
        file('src/bank/send.ts', "import { refund } from '../refund.ts';"),
        file('src/refund.ts', "import { z } from 'zod';"),
        file('db/migrations/001_refunds.sql', 'CREATE TABLE refunds ();'),
        file('src/locales/pl.json', '{}'),
        file('src/app.css', 'a {}'),
        file('package.json', '{}'),
      ]),
    ).toEqual([
      { step: 'data', paths: ['db/migrations/001_refunds.sql'] },
      { step: 'base', paths: ['src/refund.ts'] },
      { step: 'code', paths: ['src/bank/send.ts'] },
      { step: 'screens', paths: ['src/ui/Button.tsx'] },
      { step: 'styles', paths: ['src/app.css'] },
      { step: 'texts', paths: ['src/locales/pl.json'] },
      { step: 'configuration', paths: ['package.json'] },
      { step: 'tests', paths: ['test/refund.test.ts'] },
    ]);
  });

  it('puts a file after the changed files it imports, in other languages too, and survives a circle', () => {
    const paths = (files: ResultFileDiff[]) => readingOrder(files).flatMap((s) => s.paths);
    expect(paths([file('app/a.py', 'from app.b import run'), file('app/b.py', 'import app.c'), file('app/c.py', 'x = 1')])).toEqual(['app/c.py', 'app/b.py', 'app/a.py']);
    expect(paths([file('src/a.ts', "import './b'"), file('src/b.ts', "import './a'")]).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(paths([file('src/a.ts', "import { x } from './lib'"), file('src/lib/index.ts', 'export const x = 1')])).toEqual(['src/lib/index.ts', 'src/a.ts']);
  });

  it('names every changed file exactly once', () => {
    const files = ['a.ts', 'b.md', 'c.lock', 'Dockerfile', 'd.svg'].map((p) => file(p, 'x'));
    expect(
      readingOrder(files)
        .flatMap((s) => s.paths)
        .sort(),
    ).toEqual(files.map((f) => f.path).sort());
  });
});
