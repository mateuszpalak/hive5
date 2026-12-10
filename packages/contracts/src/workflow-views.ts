import type { Id, IsoDate } from './primitives.ts';
import type { WorkflowGraph } from './workflows.ts';
import type { WorkflowDraftIssue } from './workflow-draft.ts';

export type GraphIssue = WorkflowDraftIssue;

export type EdgeStateMap = Record<string, 'taken' | 'skipped'>;

export interface WorkflowVersionInfo {
  version: number;
  name: string;
  note: string;
  createdBy: Id | null;
  createdAt: IsoDate;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  graph: WorkflowGraph;
}
