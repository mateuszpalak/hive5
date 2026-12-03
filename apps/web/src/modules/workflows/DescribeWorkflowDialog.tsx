import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { CircleAlert, Sparkles } from 'lucide-react';
import { WORKFLOW_DRAFT_DESCRIPTION_MAX, type Id } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Button, Dialog, Field, Select, Spinner, Textarea } from '@/ui';
import { requestWorkflowDraft } from './api';
import { draftErrorView, draftStore, isAbort, type DraftErrorView } from './draft';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

/** Seconds since `running` turned on (a long request shows that it is still working). */
export function useElapsedSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    setSeconds(0);
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return running ? seconds : 0;
}

/** A failed draft request: the message and what would let the person go on. */
export function DraftErrorNote({ error, onNavigate }: { error: DraftErrorView; onNavigate?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-border bg-surface-2 p-3 text-sm">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 space-y-1">
        <p className="font-medium text-fg">{error.message}</p>
        {error.hint && <p className="text-muted">{error.hint}</p>}
        {error.settingsLink && (
          <Link to="/settings" search={{ tab: 'ai-accounts' } as never} onClick={onNavigate} className="inline-flex font-medium text-link hover:text-link-hover hover:underline">
            {tr('draft.error.openAiAccounts')}
          </Link>
        )}
        {error.devicesLink && (
          <Link to="/settings" search={{ tab: 'devices' } as never} onClick={onNavigate} className="inline-flex font-medium text-link hover:text-link-hover hover:underline">
            {tr('draft.error.openDevices')}
          </Link>
        )}
      </div>
    </div>
  );
}

/** Drafting in progress: what is happening and how long it has taken. */
export function DraftWorking({ seconds, label }: { seconds: number; label: string }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-lg border border-border bg-surface-2 p-3 text-sm">
      <Spinner className="size-4 shrink-0 text-accent motion-reduce:animate-none" label={label} />
      <div className="min-w-0">
        <p className="font-medium text-fg">{label}</p>
        <p className="text-xs text-muted">{tr('draft.workingHint', { seconds })}</p>
      </div>
    </div>
  );
}

/**
 * PLQ-528: "Describe workflow": a description (and optionally a project) becomes a draft in the
 * editor. Nothing is saved here; the draft is paid from the person's own AI account (D9).
 */
export function DescribeWorkflowDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { projects, project } = useSession();
  const navigate = useNavigate();
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState<Id | ''>(project?.id ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<DraftErrorView | null>(null);
  const abort = useRef<AbortController | null>(null);
  const seconds = useElapsedSeconds(pending);
  const text = description.trim();

  // closing the dialog (or leaving the page) stops a request in progress
  useEffect(() => () => abort.current?.abort(), []);

  const cancel = () => {
    abort.current?.abort();
    abort.current = null;
    setPending(false);
  };

  const close = () => {
    cancel();
    setError(null);
    onClose();
  };

  const generate = async () => {
    if (!text || pending) return;
    const controller = new AbortController();
    abort.current = controller;
    setPending(true);
    setError(null);
    try {
      const response = await requestWorkflowDraft({ description: text, projectId: projectId || null }, controller.signal);
      if (controller.signal.aborted) return;
      draftStore.set({ description: text, projectId: projectId || null, response });
      setPending(false);
      abort.current = null;
      onClose();
      setDescription('');
      void navigate({ to: '/workflows/draft' } as never);
    } catch (err) {
      if (isAbort(err) || controller.signal.aborted) return;
      setPending(false);
      abort.current = null;
      setError(draftErrorView(err));
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={tr('draft.dialogTitle')}
      description={tr('draft.dialogDescription')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={pending ? cancel : close}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" icon={<Sparkles className="size-4" />} loading={pending} disabled={!text || pending} onClick={() => void generate()}>
            {pending ? tr('draft.generating') : tr('draft.generate')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <Field label={tr('draft.descriptionLabel')} help={tr('draft.descriptionHelp', { count: description.length, max: WORKFLOW_DRAFT_DESCRIPTION_MAX })}>
          {(p) => (
            <Textarea
              {...p}
              rows={6}
              maxLength={WORKFLOW_DRAFT_DESCRIPTION_MAX}
              value={description}
              disabled={pending}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void generate();
                }
              }}
              placeholder={tr('draft.placeholder')}
              data-autofocus
            />
          )}
        </Field>
        <Field label={tr('project')}>
          {(p) => (
            <Select {...p} value={projectId} disabled={pending} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{tr('allProjects')}</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {pending && <DraftWorking seconds={seconds} label={tr('draft.working')} />}
        {error && <DraftErrorNote error={error} onNavigate={close} />}
        <p className="text-xs text-muted">{tr('draft.paidBy')}</p>
      </form>
    </Dialog>
  );
}

/** "Describe workflow" next to "New workflow": only on a server that can draft (`workflow-draft`). */
export function DescribeWorkflowButton({ variant = 'secondary' }: { variant?: 'secondary' | 'outline' }) {
  const supported = useServerCapability('workflow-draft') === true;
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  return (
    <>
      <Button variant={variant} icon={<Sparkles className="size-4" />} onClick={() => setOpen(true)}>
        <span className="hidden sm:inline">{tr('draft.describeWorkflow')}</span>
        <span className="sm:hidden">{tr('draft.describe')}</span>
      </Button>
      <DescribeWorkflowDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
