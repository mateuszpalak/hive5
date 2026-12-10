import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type { ChatConversationSummary } from '@hive/contracts';
import { detectMac, matchesShortcut } from '@/shell';
import { chatKeys } from './api';
import { applyMessage, patchMessage, removeMessage, type MessagesData } from './cache';
import { ConversationTabs, openTabs } from './components/ConversationTabs';
import { conversationLabel, tabAfterClose, tabAt, tabUnread } from './conversations';
import type { ChatMessage, ConversationList } from './types';
import { messageLink } from './useChatActions';

/** PLQ-407: tabs in private conversations. */

const conv = (id: string, patch: Partial<ChatConversationSummary> = {}): ChatConversationSummary => ({
  id,
  channelId: 'dm',
  title: id.toUpperCase(),
  titleSource: 'auto',
  createdBy: 'me',
  createdAt: '2026-11-01T00:00:00Z',
  lastMessageAt: null,
  archivedAt: null,
  hidden: false,
  lastReadAt: null,
  unread: 0,
  mentions: 0,
  ...patch,
});

const list = (conversations: ChatConversationSummary[], main = { unread: 0, mentions: 0 }): ConversationList => ({
  main: { ...main, lastMessageAt: null, lastReadAt: null },
  conversations,
});

const msg = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  channelId: 'dm',
  threadId: null,
  author: { kind: 'user', id: 'u' },
  body: id,
  mentions: [],
  reactions: [],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ...extra,
});

const page = (messages: ChatMessage[]): MessagesData => ({ pages: [{ messages, hasMore: false }], pageParams: [undefined] });

afterEach(cleanup);

describe('tab helpers', () => {
  it('labels, unread, positions and the tab after closing', () => {
    expect(conversationLabel({ title: '' })).toBe('Nowa rozmowa');
    expect(conversationLabel({ title: 'Budżet' })).toBe('Budżet');
    const l = list([conv('a', { unread: 2, mentions: 1, lastReadAt: '2026-11-02T00:00:00Z' })], { unread: 3, mentions: 0 });
    expect(tabUnread(l, null)).toMatchObject({ unread: 3 });
    expect(tabUnread(l, 'a')).toEqual({ unread: 2, mentions: 1, lastReadAt: '2026-11-02T00:00:00Z' });
    expect(tabUnread(undefined, 'a').unread).toBe(0);
    expect(tabAt(['a', 'b'], 1)).toBeNull();
    expect(tabAt(['a', 'b'], 3)).toBe('b');
    expect(tabAt(['a', 'b'], 4)).toBeUndefined();
    expect(tabAfterClose(['a', 'b', 'c'], 'b')).toBe('a');
    expect(tabAfterClose(['a', 'b'], 'a')).toBeNull();
  });

  it('shows open tabs and the one on screen even when it is closed or archived', () => {
    const l = list([conv('a'), conv('b', { hidden: true }), conv('c', { archivedAt: '2026-11-03T00:00:00Z' })]);
    expect(openTabs(l, null).map((c) => c.id)).toEqual(['a']);
    expect(openTabs(l, 'c').map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('deep links carry the tab', () => {
    expect(messageLink(msg('m', { conversationId: 'a', threadId: 't' }))).toBe('/chat/dm?c=a&thread=t&message=m');
    expect(messageLink(msg('m'))).toBe('/chat/dm?message=m');
  });

  it('tab shortcuts match the physical key with ⌥ (⌥T types †)', () => {
    const mac = true;
    const ev = (key: string, code: string) => ({ key, code, metaKey: true, ctrlKey: false, altKey: true, shiftKey: false });
    expect(matchesShortcut(ev('†', 'KeyT'), 'mod+alt+t', mac)).toBe(true);
    expect(matchesShortcut(ev('¡', 'Digit1'), 'mod+alt+1', mac)).toBe(true);
    expect(matchesShortcut(ev('t', 'KeyT'), 'mod+k', mac)).toBe(false);
    expect(typeof detectMac()).toBe('boolean');
  });
});

describe('message caches per tab', () => {
  it('puts a message into the timeline of its own tab only, and patches / removes in every tab', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.messages('dm'), page([]));
    qc.setQueryData(chatKeys.messages('dm', 'a'), page([]));
    applyMessage(qc, msg('m1', { conversationId: 'a' }));
    applyMessage(qc, msg('m2'));
    const ids = (key: readonly unknown[]) => qc.getQueryData<MessagesData>(key)!.pages[0]!.messages.map((m) => m.id);
    expect(ids(chatKeys.messages('dm', 'a'))).toEqual(['m1']);
    expect(ids(chatKeys.messages('dm'))).toEqual(['m2']);

    patchMessage(qc, 'dm', 'm1', (m) => ({ ...m, body: 'streamed' }));
    expect(qc.getQueryData<MessagesData>(chatKeys.messages('dm', 'a'))!.pages[0]!.messages[0]!.body).toBe('streamed');
    removeMessage(qc, 'dm', 'm1', null);
    expect(ids(chatKeys.messages('dm', 'a'))).toEqual([]);
  });
});

describe('ConversationTabs', () => {
  const handlers = () => ({ onSelect: vi.fn(), onNew: vi.fn(), onRename: vi.fn(), onClose: vi.fn(), onArchive: vi.fn(), onReopen: vi.fn() });

  it('renders the main tab, open tabs with unread and switches with the keyboard', () => {
    const h = handlers();
    const l = list([conv('a', { title: 'Budżet', unread: 2, mentions: 1 }), conv('b', { title: '' }), conv('x', { hidden: true })], { unread: 1, mentions: 0 });
    render(<ConversationTabs list={l} activeId="a" canWrite {...h} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Główna', 'Budżet', 'Nowa rozmowa']);
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    // unread of the other tabs is shown, not of the one on screen
    expect(screen.getByLabelText('1 nieprzeczytana')).toBeTruthy();

    fireEvent.click(tabs[0]!);
    expect(h.onSelect).toHaveBeenCalledWith(null);
    fireEvent.keyDown(tabs[1]!, { key: 'ArrowRight' });
    expect(h.onSelect).toHaveBeenLastCalledWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'Nowa rozmowa' }));
    expect(h.onNew).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Zamknij kartę „Budżet”' }));
    expect(h.onClose).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('renames inline (Enter saves, Esc cancels) and reopens closed tabs from the menu', () => {
    const h = handlers();
    const l = list([conv('a', { title: 'Budżet', titleSource: 'manual' }), conv('x', { title: 'Stara', hidden: true }), conv('z', { title: 'Archiwum', archivedAt: '2026-11-03T00:00:00Z' })]);
    render(<ConversationTabs list={l} activeId="a" canWrite {...h} />);
    fireEvent.doubleClick(screen.getByRole('tab', { name: /^Budżet/ }));
    const input = screen.getByRole('textbox', { name: 'Nazwa rozmowy' });
    fireEvent.change(input, { target: { value: 'Budżet 2027' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(h.onRename).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'Budżet 2027');

    fireEvent.click(screen.getByRole('button', { name: /Karty rozmowy/ }));
    expect(screen.getByText('Zamknięte karty')).toBeTruthy();
    expect(screen.getByText('Archiwalne')).toBeTruthy();
    fireEvent.click(screen.getByText('Archiwum'));
    expect(h.onReopen).toHaveBeenCalledWith(expect.objectContaining({ id: 'z' }));
  });

  it('PLQ-638: "Delete" on the active tab and on archived entries, only when allowed', () => {
    const h = handlers();
    const onDelete = vi.fn();
    const l = list([conv('a', { title: 'Budżet' }), conv('z', { title: 'Archiwum', archivedAt: '2026-11-03T00:00:00Z' })]);
    render(<ConversationTabs list={l} activeId="a" canWrite {...h} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole('button', { name: /Karty rozmowy/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Usuń rozmowę…' }));
    expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));

    fireEvent.click(screen.getByRole('button', { name: /Karty rozmowy/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Usuń „Archiwum”' }));
    expect(onDelete).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'z' }));
    // the delete button does not reopen the entry
    expect(h.onReopen).not.toHaveBeenCalled();
  });

  it('PLQ-638: no "Delete" in a conversation with other people (no onDelete)', () => {
    const h = handlers();
    const l = list([conv('a', { title: 'Budżet' }), conv('z', { title: 'Archiwum', archivedAt: '2026-11-03T00:00:00Z' })]);
    render(<ConversationTabs list={l} activeId="a" canWrite {...h} />);
    fireEvent.click(screen.getByRole('button', { name: /Karty rozmowy/ }));
    expect(screen.queryByRole('menuitem', { name: 'Usuń rozmowę…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Usuń „Archiwum”' })).toBeNull();
  });

  it('read-only conversations get no „+” and no rename', () => {
    const h = handlers();
    render(<ConversationTabs list={list([conv('a')])} activeId={null} canWrite={false} {...h} />);
    expect(screen.queryByRole('button', { name: 'Nowa rozmowa' })).toBeNull();
    fireEvent.doubleClick(screen.getByRole('tab', { name: 'A' }));
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('title-bar variant: peer avatar + name on the active tab, every open tab in the menu', () => {
    const h = handlers();
    const l = list([conv('a', { title: 'Bugi do poprawki' }), conv('b', { title: 'Budżet', unread: 1 }), conv('x', { title: 'Stara', hidden: true })]);
    render(<ConversationTabs variant="bar" peer={{ name: 'Bug Fixer', avatar: <span data-testid="peer-avatar" /> }} list={l} activeId="a" canWrite {...h} />);
    // the peer prefix is decoration: tab names stay the conversation titles
    const active = screen.getByRole('tab', { name: 'Bugi do poprawki' });
    expect(active.getAttribute('aria-selected')).toBe('true');
    expect(active.textContent).toBe('Bug Fixer·Bugi do poprawki');
    expect(screen.getByRole('tab', { name: /^Budżet/ }).textContent).toBe('Budżet');
    expect(screen.getAllByTestId('peer-avatar')).toHaveLength(3);

    fireEvent.doubleClick(screen.getByRole('tab', { name: /^Budżet/ }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Nazwa rozmowy' }), { key: 'Escape' });
    expect(h.onRename).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Karty rozmowy/ }));
    expect(screen.getByText('Otwarte karty')).toBeTruthy();
    expect(screen.getByText('Zamknięte karty')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Budżet/ }));
    expect(h.onSelect).toHaveBeenCalledWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'Nowa rozmowa' }));
    expect(h.onNew).toHaveBeenCalled();
  });
});
