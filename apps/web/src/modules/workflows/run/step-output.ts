import { isHttpUrl, isUuid, type JsonObject } from '@hive/contracts';
import { latestSteps } from '../graph-utils';
import type { RunDetail, RunStep } from '../types';

const SHOWN_ELSEWHERE: ReadonlySet<string> = new Set(['result', 'provider', 'model', 'agentName', 'completedByName', 'reviewedByName', 'taskNumber', 'title', 'outcome', 'manual', 'error']);
const MAX_FACTS = 8;
const MAX_FACT_LENGTH = 300;

export interface OutputFact {
  name: string;
  value: string | number | boolean;
}

const namesAnId = (key: string) => /(^id|_id|Id|ID|Ids)$/.test(key);

export function outputFacts(output: JsonObject | null): OutputFact[] {
  return Object.entries(output ?? {})
    .flatMap(([name, value]) => {
      if (SHOWN_ELSEWHERE.has(name) && !(name === 'result' && typeof value === 'boolean')) return [];
      if (namesAnId(name)) return [];
      if (typeof value === 'number' || typeof value === 'boolean') return [{ name, value }];
      if (typeof value !== 'string' || !value.trim()) return [];
      const tooLong = value.length > MAX_FACT_LENGTH && !isHttpUrl(value);
      if (tooLong || isUuid(value)) return [];
      return [{ name, value }];
    })
    .slice(0, MAX_FACTS);
}

const TRAILING_JSON_BLOCK = /\n*```json\s*\n([\s\S]*?)\n```\s*$/;

export function readableResult(output: JsonObject | null): string | null {
  const result = output?.['result'];
  if (typeof result !== 'string') return null;
  const block = TRAILING_JSON_BLOCK.exec(result);
  const before = block ? result.slice(0, block.index).trim() : '';
  return before || result;
}

export function latestResultStep(detail: RunDetail): RunStep | null {
  const withResult = Object.values(latestSteps(detail.run.steps)).filter((s) => s.nodeKind === 'agent' && s.status === 'succeeded' && readableResult(s.output)?.trim());
  return withResult.reduce<RunStep | null>((last, s) => (!last || (s.finishedAt ?? '') >= (last.finishedAt ?? '') ? s : last), null);
}

export function endMessage(detail: RunDetail): string | null {
  const end = Object.values(latestSteps(detail.run.steps)).find((s) => s.nodeKind === 'end' && s.status === 'succeeded');
  const message = end?.output?.['message'];
  return typeof message === 'string' && message.trim() ? message : null;
}
