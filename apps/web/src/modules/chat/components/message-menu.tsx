import { AlarmClock, BookmarkPlus, CircleStop, ClipboardCopy, Copy, ListTodo, MessageSquareReply, Pencil, Trash2 } from 'lucide-react';
import type { MenuItem } from '@/ui';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

export interface MessageMenuActions {
  copyText?: () => void;
  replyInThread?: () => void;
  remind?: () => void;
  createTask: () => void;
  saveKnowledge: () => void;
  copyLink: () => void;
  stopReply?: () => void;
  edit?: () => void;
  delete?: () => void;
}

export function messageMenuItems(a: MessageMenuActions, surface: 'menu' | 'sheet'): MenuItem[] {
  const sheet = surface === 'sheet';
  const own: MenuItem[] = [
    ...(a.edit ? [{ label: tr('message.edit'), icon: <Pencil />, onSelect: a.edit }] : []),
    ...(a.delete ? [{ label: tr('message.delete'), icon: <Trash2 />, danger: true, onSelect: a.delete }] : []),
  ];
  return [
    ...(sheet && a.copyText ? [{ label: tr('message.copyText'), icon: <ClipboardCopy />, onSelect: a.copyText }] : []),
    ...(sheet && a.replyInThread ? [{ label: tr('message.replyInThread'), icon: <MessageSquareReply />, onSelect: a.replyInThread }] : []),
    ...(a.remind ? [{ label: tr('message.remind'), icon: <AlarmClock />, onSelect: a.remind }] : []),
    { label: tr('message.createTask'), icon: <ListTodo />, onSelect: a.createTask },
    { label: tr('message.saveKnowledge'), icon: <BookmarkPlus />, onSelect: a.saveKnowledge },
    { label: tr('message.copyLink'), icon: <Copy />, onSelect: a.copyLink },
    ...(a.stopReply ? [{ label: tr('message.stopReply'), icon: <CircleStop />, onSelect: a.stopReply }] : []),
    ...(own.length ? [{ type: 'separator' as const }, ...own] : []),
  ];
}
