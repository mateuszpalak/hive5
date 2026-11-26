import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useSession } from '@/shell';
import { Button, Dialog, Field, Input, Select, Switch, Textarea, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { isDirect } from '../format';
import type { ChannelSummary, ChatMessage } from '../types';
import { defaultTitle } from './CreateTaskDialog';
import { TranscriptPreview } from './TranscriptPreview';

type Scope = 'org' | 'project' | 'user';

/** „Zapisz do wiedzy” — stores the message/thread transcript as a knowledge note. */
export function SaveKnowledgeDialog({ message, channel, onClose }: { message: ChatMessage | null; channel: ChannelSummary | undefined; onClose: () => void }) {
  const { projects, project } = useSession();
  const navigate = useNavigate();
  const open = message !== null;
  const hasThread = !!message && (message.threadId !== null || message.replyCount > 0);
  const [includeThread, setIncludeThread] = useState(true);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [tags, setTags] = useState('');
  const [scope, setScope] = useState<Scope>('org');
  const [projectId, setProjectId] = useState('');
  const privateSource = !!channel && (channel.kind === 'private' || isDirect(channel));

  useEffect(() => {
    if (!message) return;
    setIncludeThread(true);
    setTitle(defaultTitle(message.body));
    setNote('');
    setTags('');
    const pid = channel?.projectId ?? project?.id ?? '';
    setProjectId(pid || projects[0]?.id || '');
    setScope(privateSource ? 'user' : pid ? 'project' : 'org');
  }, [message?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const transcript = useQuery({
    queryKey: chatKeys.transcript(message?.id ?? '', includeThread && hasThread),
    queryFn: () => chatApi.transcript(message!.id, includeThread && hasThread),
    enabled: open,
  });

  const save = useMutation({
    mutationFn: () =>
      chatApi.saveKnowledge(message!.id, {
        scope,
        ...(scope === 'project' ? { projectId } : {}),
        title: title.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
        tags: tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        includeThread: includeThread && hasThread,
      }),
    onSuccess: (doc) => {
      toast.success('Zapisano do wiedzy', { description: doc.title, action: { label: 'Pokaż', onClick: () => void navigate({ to: "/knowledge/doc/$docId", params: { docId: doc.id } }) } });
      onClose();
    },
    onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Zapisz do wiedzy"
      description="Rozmowa trafi do bazy wiedzy jako notatka — agenci i zespół znajdą ją w wyszukiwaniu."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!title.trim() || (scope === 'project' && !projectId)} onClick={() => save.mutate()}>
            Zapisz
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Tytuł">{(p) => <Input {...p} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-autofocus />}</Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Gdzie zapisać" {...(privateSource && scope !== 'user' ? { help: 'Uwaga: to prywatna rozmowa — notatkę zobaczą wszyscy z wybranego zakresu.' } : {})}>
            {(p) => (
              <Select {...p} value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
                <option value="org">Wiedza organizacji</option>
                {projects.length > 0 && <option value="project">Wiedza projektu</option>}
                <option value="user">Moja prywatna pamięć</option>
              </Select>
            )}
          </Field>
          {scope === 'project' && (
            <Field label="Projekt">
              {(p) => (
                <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
        </div>
        <Field label="Tagi" help="Oddzielone przecinkami; tag „czat” jest dodawany automatycznie.">
          {(p) => <Input {...p} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="np. decyzja, backend" />}
        </Field>
        <Field label="Notatka (opcjonalnie)">{(p) => <Textarea {...p} value={note} rows={3} onChange={(e) => setNote(e.target.value)} placeholder="Podsumowanie, wnioski, ustalenia…" />}</Field>
        {hasThread && (
          <label className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5 text-sm">
            <span>
              <span className="font-medium">Dołącz cały wątek</span>
              <span className="block text-xs text-muted">W przeciwnym razie tylko ta wiadomość.</span>
            </span>
            <Switch checked={includeThread} onChange={setIncludeThread} label="Dołącz cały wątek" />
          </label>
        )}
        <TranscriptPreview loading={transcript.isLoading} markdown={transcript.data?.markdown} count={transcript.data?.messages.length} />
      </div>
    </Dialog>
  );
}
