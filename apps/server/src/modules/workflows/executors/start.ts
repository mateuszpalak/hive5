import type { Executor } from './context.ts';

export const startExecutor: Executor = async (ec) => ({ status: 'succeeded', output: { context: ec.run.context } });
