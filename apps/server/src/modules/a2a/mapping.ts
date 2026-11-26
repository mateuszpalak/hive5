import { randomUUID } from 'node:crypto';
import { Role, TaskState, type Artifact, type Message, type Part } from '@a2a-js/sdk';
import { A2A_TERMINAL_STATES, type A2ATaskState, type RemoteAgentTask, type RunStatus } from '@hive/contracts';

/** SDK (protobuf) task state → wire name used by Hive5 (`A2ATaskState`, kebab-case as in v0.3). */
export function fromSdkState(state: TaskState | undefined): A2ATaskState {
  switch (state) {
    case TaskState.TASK_STATE_SUBMITTED:
      return 'submitted';
    case TaskState.TASK_STATE_WORKING:
      return 'working';
    case TaskState.TASK_STATE_INPUT_REQUIRED:
      return 'input-required';
    case TaskState.TASK_STATE_AUTH_REQUIRED:
      return 'auth-required';
    case TaskState.TASK_STATE_COMPLETED:
      return 'completed';
    case TaskState.TASK_STATE_CANCELED:
      return 'canceled';
    case TaskState.TASK_STATE_FAILED:
      return 'failed';
    case TaskState.TASK_STATE_REJECTED:
      return 'rejected';
    default:
      return 'unknown';
  }
}

export function toSdkState(state: A2ATaskState): TaskState {
  switch (state) {
    case 'submitted':
      return TaskState.TASK_STATE_SUBMITTED;
    case 'working':
      return TaskState.TASK_STATE_WORKING;
    case 'input-required':
      return TaskState.TASK_STATE_INPUT_REQUIRED;
    case 'auth-required':
      return TaskState.TASK_STATE_AUTH_REQUIRED;
    case 'completed':
      return TaskState.TASK_STATE_COMPLETED;
    case 'canceled':
      return TaskState.TASK_STATE_CANCELED;
    case 'failed':
      return TaskState.TASK_STATE_FAILED;
    case 'rejected':
      return TaskState.TASK_STATE_REJECTED;
    default:
      return TaskState.TASK_STATE_UNSPECIFIED;
  }
}

/**
 * Hive5 agent run status → A2A task state (server side). `blocked` (waiting for a human approval
 * inside Hive5) and `waiting_for_runner` stay `working` for the A2A client: nothing it can send
 * would unblock them; the status message explains what Hive5 waits for.
 */
export function runStatusToA2A(status: RunStatus): A2ATaskState {
  switch (status) {
    case 'queued':
      return 'submitted';
    case 'running':
    case 'blocked':
    case 'waiting_for_runner':
      return 'working';
    case 'succeeded':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'canceled';
  }
}

export function isTerminal(state: A2ATaskState): boolean {
  return A2A_TERMINAL_STATES.includes(state);
}

/** A task the caller has to act on (terminal, or the remote agent waits for input / credentials). */
export function isSettled(state: A2ATaskState): boolean {
  return isTerminal(state) || state === 'input-required' || state === 'auth-required';
}

// ---------------------------------------------------------------------------------------------
// parts / messages
// ---------------------------------------------------------------------------------------------

export function textPart(text: string, mediaType = 'text/plain'): Part {
  return { content: { $case: 'text', value: text }, metadata: undefined, filename: '', mediaType };
}

export function agentMessage(input: { text: string; taskId: string; contextId: string }): Message {
  return {
    messageId: randomUUID(),
    contextId: input.contextId,
    taskId: input.taskId,
    role: Role.ROLE_AGENT,
    parts: [textPart(input.text)],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  };
}

export function userMessage(input: { text: string; contextId?: string | null; taskId?: string | null; metadata?: Record<string, unknown> }): Message {
  return {
    messageId: randomUUID(),
    contextId: input.contextId ?? '',
    taskId: input.taskId ?? '',
    role: Role.ROLE_USER,
    parts: [textPart(input.text)],
    metadata: input.metadata,
    extensions: [],
    referenceTaskIds: [],
  };
}

/**
 * Render parts as text for a Hive5 agent prompt / chat: text as is, structured data as a JSON
 * block, files as a reference line (bytes are not forwarded).
 */
export function partsToText(parts: readonly Part[] | undefined): string {
  if (!parts) return '';
  const out: string[] = [];
  for (const p of parts) {
    const c = p.content;
    if (!c) continue;
    switch (c.$case) {
      case 'text':
        if (c.value) out.push(c.value);
        break;
      case 'data':
        out.push('```json\n' + JSON.stringify(c.value ?? null, null, 2) + '\n```');
        break;
      case 'url':
        out.push(`[plik${p.filename ? ` ${p.filename}` : ''}${p.mediaType ? ` (${p.mediaType})` : ''}](${c.value})`);
        break;
      case 'raw':
        out.push(`[plik${p.filename ? ` ${p.filename}` : ''}${p.mediaType ? ` (${p.mediaType})` : ''}, ${c.value.length} B — treść binarna pominięta]`);
        break;
    }
  }
  return out.join('\n\n');
}

export function messageText(message: Message | undefined): string {
  return message ? partsToText(message.parts) : '';
}

export type StoredArtifact = RemoteAgentTask['artifacts'][number];

/** Artifact → the compact form stored on `RemoteAgentTask.artifacts`. */
export function storeArtifact(artifact: Artifact): StoredArtifact {
  const text = partsToText(artifact.parts.filter((p) => p.content?.$case === 'text' || p.content?.$case === 'data'));
  const url = artifact.parts.find((p) => p.content?.$case === 'url');
  const mimeType = artifact.parts.find((p) => p.mediaType)?.mediaType || (url ? 'application/octet-stream' : 'text/plain');
  return {
    name: artifact.name || artifact.artifactId,
    mimeType,
    ...(text ? { text } : {}),
    ...(url?.content?.$case === 'url' ? { url: url.content.value } : {}),
  };
}

/** Merge a streamed artifact chunk into the accumulated list (by artifactId). */
export function mergeArtifact(list: Map<string, Artifact>, incoming: Artifact, append: boolean): void {
  const prev = list.get(incoming.artifactId);
  if (prev && append) list.set(incoming.artifactId, { ...prev, parts: [...prev.parts, ...incoming.parts] });
  else list.set(incoming.artifactId, incoming);
}

/** Final text of a task: artifacts' text, else the last agent status message. */
export function outputText(artifacts: readonly StoredArtifact[], statusText: string): string {
  const fromArtifacts = artifacts
    .map((a) => a.text ?? (a.url ? `[${a.name}](${a.url})` : ''))
    .filter(Boolean)
    .join('\n\n');
  return fromArtifacts || statusText;
}
