import { evaluate, truthy } from '../expression.ts';
import { runMatcher, withMatches } from '../matches.ts';
import type { Executor } from './context.ts';
import { s, toJson } from './util.ts';
import { errorMessage } from '@hive/contracts';

export const conditionExecutor: Executor = async (ec) => {
  const expr = s(ec.node.config['expression']);
  if (!expr) return { status: 'failed', error: 'Missing condition expression' };
  try {
    const value = await withMatches(runMatcher(ec.run.orgId), (match) => evaluate(expr, ec.scope, match));
    const result = truthy(value);
    ec.log(`Condition "${expr}" → ${result ? 'true' : 'false'}`);
    return { status: 'succeeded', output: { result, value: toJson(value) } };
  } catch (err) {
    return { status: 'failed', error: `Expression error: ${errorMessage(err)}` };
  }
};
