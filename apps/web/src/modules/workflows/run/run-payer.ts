import type { Id, WorkflowNode } from '@hive/contracts';
import type { Catalog, RunDetail } from '../types';
import { runMessages } from './run-messages';

const { t: rt } = runMessages;

export interface PayerFact {
  text: string;
  title: string;
}

function payerName(userId: Id, catalog: Catalog | undefined, me: Id): string {
  return userId === me ? rt('paysYou') : (catalog?.members.find((m) => m.id === userId)?.name ?? rt('paysUnknown'));
}

export function runPayerFact(run: RunDetail['run'], catalog: Catalog | undefined, me: Id): PayerFact | null {
  if (run.payer === undefined) return null;
  if (run.payer === null) return { text: rt('paysNobody'), title: rt('paysNobodyTitle') };
  return { text: payerName(run.payer.userId, catalog, me), title: rt('paysTitle') };
}

export function stepPayerFact(run: RunDetail['run'], node: WorkflowNode, catalog: Catalog | undefined, me: Id): PayerFact | null {
  const remote = Boolean(node.config['remoteAgent'] || node.config['remoteAgentId']);
  if (node.kind !== 'decision' && (node.kind !== 'agent' || remote)) return null;
  const handedOffTo = run.stepPayers?.[node.id];
  return handedOffTo ? { text: payerName(handedOffTo, catalog, me), title: rt('paysHandoffTitle') } : runPayerFact(run, catalog, me);
}
