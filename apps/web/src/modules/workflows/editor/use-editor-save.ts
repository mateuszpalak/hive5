import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { WorkflowGraph } from '@hive/contracts';
import { toast } from '@/ui';
import { useCreateWorkflow, useSaveWorkflow } from '../api';
import { draftStore } from '../draft';
import type { DraftView } from '../DraftPanel';
import { savedGraphSignature } from '../graph-utils';
import { workflowsMessages } from '../messages';
import type { GraphIssue, WorkflowDetail } from '../types';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

interface EditorSaveInput {
  detail: WorkflowDetail;
  isDraft: boolean;
  name: string;
  graph: WorkflowGraph;
  view: DraftView | null;
  draftDef: MutableRefObject<{ name: string; description: string }>;
  leaving: MutableRefObject<boolean>;
  setIssues: Dispatch<SetStateAction<GraphIssue[]>>;
}

export function useSavedState(detail: WorkflowDetail, isDraft: boolean) {
  const [savedSig, setSavedSig] = useState(() => (isDraft ? '' : savedGraphSignature(detail.workflow.graph)));
  const [savedName, setSavedName] = useState(detail.workflow.name);
  return { savedSig, setSavedSig, savedName, setSavedName };
}

export function useEditorSave({ detail, isDraft, name, graph, view, draftDef, leaving, setIssues }: EditorSaveInput, saved: ReturnType<typeof useSavedState>) {
  const save = useSaveWorkflow(detail.workflow.id);
  const create = useCreateWorkflow();
  const navigate = useNavigate();
  const [confirmGates, setConfirmGates] = useState(false);
  const { setSavedSig, setSavedName } = saved;

  const saveDraft = useCallback(async () => {
    try {
      const wf = await create.mutateAsync({ name: name.trim() || draftDef.current.name, description: draftDef.current.description, projectId: detail.workflow.projectId, graph });
      leaving.current = true;
      draftStore.set(null);
      toast.success(tr('draft.saved'));
      void navigate({ to: '/workflows/$workflowId', params: { workflowId: wf.id }, replace: true });
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: errorMessage(err) });
    }
  }, [create, name, graph, detail.workflow.projectId, navigate, draftDef, leaving]);

  const doSave = useCallback(async () => {
    if (isDraft) {
      if (view?.gateChanges.length) setConfirmGates(true);
      else await saveDraft();
      return;
    }
    try {
      const res = await save.mutateAsync({ name, graph });
      setSavedSig(savedGraphSignature(res.workflow.graph));
      setSavedName(res.workflow.name);
      setIssues(res.issues);
      toast.success(res.workflow.version > detail.workflow.version ? tr('versionSaved', { version: res.workflow.version }) : tr('saved'));
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: errorMessage(err) });
    }
  }, [isDraft, view, saveDraft, save, name, graph, detail.workflow.version, setSavedSig, setSavedName, setIssues]);

  return { save, create, saveDraft, doSave, confirmGates, setConfirmGates };
}

export function useEditorRefs(detail: WorkflowDetail) {
  const leaving = useRef(false);
  const draftDef = useRef({ name: detail.workflow.name, description: detail.workflow.description });
  return { leaving, draftDef };
}
