import type { Id, JsonObject, KnowledgeDocType, WorkflowNode } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { GraphIndex } from '../graph.ts';
import type { RunRow, StepOutcome, StepRow, WorkflowArtifact } from '../types.ts';

export interface ExecContext {
  ctx: ModuleContext;
  run: RunRow;
  workflowName: string;
  idx: GraphIndex;
  node: WorkflowNode;
  step: StepRow;
  input: JsonObject;
  scope: Record<string, unknown>;
  signal: AbortSignal;
  idempotencyKey: string;
  recovered: boolean;
  log(line: string): void;
  setMeta(meta: JsonObject): Promise<void>;
  onCancel(fn: () => void | Promise<void>): void;
  saveArtifact(input: { name: string; title: string; body: string; docType?: KnowledgeDocType }): Promise<WorkflowArtifact>;
  refreshGate?(approvalId: Id): Promise<void>;
}

export type Executor = (ec: ExecContext) => Promise<StepOutcome>;
