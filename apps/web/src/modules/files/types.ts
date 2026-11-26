import type { Actor, Attachment, Channel, Id, IsoDate } from '@hive/contracts';

/** Mirrors `AttachmentListItem` of the chat server module (`GET /api/chat/attachments`). */
export type FileKindFilter = 'image' | 'media' | 'document' | 'other';

export interface FileItem {
  attachment: Attachment;
  kind: FileKindFilter;
  messageId: Id;
  threadId: Id | null;
  channel: { id: Id; name: string; kind: Channel['kind'] };
  author: Actor;
  postedAt: IsoDate;
}

export interface FilesPage {
  attachments: FileItem[];
  hasMore: boolean;
}

export interface DirectoryLite {
  users: { id: Id; name: string; avatarUrl: string | null }[];
  agents: { id: Id; name: string; avatar: string | null }[];
}
