import type { Executor } from './context.ts';
import { s } from './util.ts';

export const endExecutor: Executor = async (ec) => {
  const outcome = ec.input['outcome'] === 'failed' || ec.input['outcome'] === 'cancelled' ? ec.input['outcome'] : 'succeeded';
  const message = s(ec.input['message']);
  return { status: 'succeeded', output: { outcome, ...(message ? { message } : {}) } };
};
