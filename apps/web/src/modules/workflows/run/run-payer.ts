import type { Id } from '@hive/contracts';
import type { Catalog, RunDetail } from '../types';
import { runMessages } from './run-messages';

const { t: rt } = runMessages;

export interface PayerFact {
  text: string;
  title: string;
}

export function runPayerFact(run: RunDetail['run'], catalog: Catalog | undefined, me: Id): PayerFact | null {
  if (run.payer === undefined) return null;
  if (run.payer === null) return { text: rt('paysNobody'), title: rt('paysNobodyTitle') };
  const { userId } = run.payer;
  const text = userId === me ? rt('paysYou') : (catalog?.members.find((m) => m.id === userId)?.name ?? rt('paysUnknown'));
  return { text, title: rt('paysTitle') };
}
