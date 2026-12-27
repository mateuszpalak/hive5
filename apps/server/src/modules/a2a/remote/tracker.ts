import type { Artifact, Message, StreamResponse, Task } from '@a2a-js/sdk';
import type { A2ATaskState, RemoteAgentStatus, RemoteAgentTask } from '@hive/contracts';
import { CardFetchError } from '../card.ts';
import { BlockedRequestError } from '../../../sdk.ts';
import { fromSdkState, mergeArtifact, messageText, outputText, storeArtifact } from '../mapping.ts';

export function classifyError(err: unknown): { status: RemoteAgentStatus | null; message: string } {
  if (err instanceof CardFetchError) return { status: err.kind, message: err.message };
  if (err instanceof BlockedRequestError) return { status: 'unreachable', message: err.message };
  if (err instanceof Error && err.cause instanceof BlockedRequestError) return { status: 'unreachable', message: err.cause.message };
  const message = err instanceof Error ? err.message : String(err);
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|authentication/i.test(message))
    return { status: 'auth_failed', message: 'The remote agent refused the authentication; check the token in the settings' };
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|socket|network/i.test(message))
    return { status: 'unreachable', message: 'The remote agent is unreachable; check its address and that it is running' };
  return { status: null, message };
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

export class TaskTracker {
  state: A2ATaskState = 'submitted';
  taskId: string | null;
  contextId: string | null;
  statusText = '';
  readonly artifacts = new Map<string, Artifact>();
  direct = false;

  constructor(taskId: string | null, contextId: string | null) {
    this.taskId = taskId;
    this.contextId = contextId;
  }

  applyTask(task: Task): void {
    this.taskId = task.id || this.taskId;
    this.contextId = task.contextId || this.contextId;
    if (task.status) {
      this.state = fromSdkState(task.status.state);
      const text = messageText(task.status.message);
      if (text) this.statusText = text;
    }
    if (task.artifacts.length) {
      this.artifacts.clear();
      for (const a of task.artifacts) this.artifacts.set(a.artifactId, a);
    }
  }

  applyMessage(message: Message): void {
    this.direct = true;
    this.state = 'completed';
    this.statusText = messageText(message);
    this.contextId = message.contextId || this.contextId;
    if (message.taskId) this.taskId = message.taskId;
  }

  applyEvent(ev: StreamResponse): void {
    const p = ev.payload;
    if (!p) return;
    switch (p.$case) {
      case 'task':
        this.applyTask(p.value);
        break;
      case 'message':
        this.applyMessage(p.value);
        break;
      case 'statusUpdate': {
        this.taskId = p.value.taskId || this.taskId;
        this.contextId = p.value.contextId || this.contextId;
        if (p.value.status) {
          this.state = fromSdkState(p.value.status.state);
          const text = messageText(p.value.status.message);
          if (text) this.statusText = text;
        }
        break;
      }
      case 'artifactUpdate':
        if (p.value.artifact) mergeArtifact(this.artifacts, p.value.artifact, p.value.append);
        break;
    }
  }

  stored(): RemoteAgentTask['artifacts'] {
    return [...this.artifacts.values()].map(storeArtifact);
  }

  output(): string {
    return outputText(this.stored(), this.statusText);
  }
}
