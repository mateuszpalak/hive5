import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChannelBoard, Task, TaskBoard } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

/** PLQ-459 (D36 step 9/10): a team channel's default board for tasks created from its messages. */

describe('channel default board', () => {
  let t: TestApp;
  let owner: { token: string; id: string };
  let member: { token: string; id: string };
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let main: TaskBoard;
  let pay: TaskBoard;
  let otherMain: TaskBoard;

  type ChannelBoardResponse = { channelBoard: ChannelBoard | null; canManage: boolean };
  const inject = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, token = owner.token) =>
    t.app.inject({ method, url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  const project = async (name: string) => {
    const res = await inject('POST', '/api/projects', { name });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { project: { id: string } }).project.id;
  };
  const boardsOf = async (id: string) => ((await inject('GET', `/api/tasks/projects/${id}/boards`)).json() as { boards: TaskBoard[] }).boards;
  const channel = async (name: string, projectIdOf: string | null) => {
    const res = await inject('POST', '/api/chat/channels', { name, ...(projectIdOf ? { projectId: projectIdOf } : {}) });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { channel: { id: string } }).channel.id;
  };
  const post = async (channelId: string, body: string) => {
    const res = await inject('POST', `/api/chat/channels/${channelId}/messages`, { body });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { message: { id: string } }).message.id;
  };
  const taskFromMessage = async (messageId: string, body: Record<string, unknown>) => {
    const res = await inject('POST', `/api/chat/messages/${messageId}/task`, body);
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { task: Task }).task;
  };
  const setBoard = (channelId: string, boardId: string | null, token = owner.token) => inject('PUT', `/api/tasks/channels/${channelId}/board`, { boardId }, token);

  beforeAll(async () => {
    t = await createTestApp({ modules: ['chat', 'tasks'] });
    const o = await t.login('owner@example.com', 'Ola');
    const m = await t.login('member@example.com', 'Mateusz');
    owner = { token: o.token, id: o.user.id };
    member = { token: m.token, id: m.user.id };
    orgId = (await t.identity.listOrgs(owner.id))[0]!.id;
    projectId = await project('Platforma');
    otherProjectId = await project('Sklep');
    main = (await boardsOf(projectId))[0]!;
    const created = await inject('POST', `/api/tasks/projects/${projectId}/boards`, { name: 'Płatności' });
    expect(created.statusCode, created.body).toBe(201);
    pay = (created.json() as { board: TaskBoard }).board;
    otherMain = (await boardsOf(otherProjectId))[0]!;
  });
  afterAll(() => t.close());

  it('sets and clears the board of a project channel; only channel managers write', async () => {
    const ch = await channel('zespol-platnosci', projectId);
    const first = (await inject('GET', `/api/tasks/channels/${ch}/board`)).json() as ChannelBoardResponse;
    expect(first).toEqual({ channelBoard: null, canManage: true });
    const asMember = (await inject('GET', `/api/tasks/channels/${ch}/board`, undefined, member.token)).json() as ChannelBoardResponse;
    expect(asMember.canManage).toBe(false);
    expect((await setBoard(ch, pay.id, member.token)).statusCode).toBe(403);

    // a board of another project, an unknown board
    expect((await setBoard(ch, otherMain.id)).statusCode).toBe(400);
    expect((await setBoard(ch, randomUUID())).statusCode).toBe(400);

    const event = t.bus.waitFor('task.channel_board.updated', (p) => p.channelId === ch);
    const res = await setBoard(ch, pay.id);
    expect(res.statusCode, res.body).toBe(200);
    const expected = { channelId: ch, boardId: pay.id, projectId, boardName: 'Płatności' };
    expect((res.json() as ChannelBoardResponse).channelBoard).toEqual(expected);
    expect((await event).board).toEqual(expected);
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${`channel:${ch}`} AND action LIKE 'task.%' ORDER BY created_at`;
    expect(audit.map((a) => a.action)).toEqual(['task.channel_board.set']);

    // the chat dialog sees the channel's board and the project's boards
    const options = (await inject('GET', `/api/chat/task-boards?projectId=${projectId}&channelId=${ch}`)).json() as {
      boards: { id: string; name: string; isDefault: boolean }[];
      channelBoard: ChannelBoard | null;
    };
    expect(options.boards.map((b) => b.name)).toEqual(['Główna', 'Płatności']);
    expect(options.channelBoard).toEqual(expected);

    const cleared = await setBoard(ch, null);
    expect((cleared.json() as ChannelBoardResponse).channelBoard).toBeNull();
  });

  it('puts a task created from a message on the channel board unless a board is chosen', async () => {
    const ch = await channel('platnosci-2', projectId);
    expect((await setBoard(ch, pay.id)).statusCode).toBe(200);
    const msg = await post(ch, 'Refunds do not work for BLIK');

    const auto = await taskFromMessage(msg, { projectId });
    expect(auto.boardId).toBe(pay.id);
    const chosen = await taskFromMessage(msg, { projectId, boardId: main.id });
    expect(chosen.boardId).toBe(main.id);
    // the channel's board is in another project than the task: the task's project default board
    const elsewhere = await taskFromMessage(msg, { projectId: otherProjectId });
    expect(elsewhere.boardId).toBe(otherMain.id);
    // a board of another project is refused
    expect((await inject('POST', `/api/chat/messages/${msg}/task`, { projectId, boardId: otherMain.id })).statusCode).toBe(400);

    // /api/tasks/from-conversation and other callers that pass the channel
    const fromConversation = await inject('POST', '/api/tasks/from-conversation', { projectId, messageId: msg });
    expect(fromConversation.statusCode, fromConversation.body).toBe(201);
    expect((fromConversation.json() as { task: Task }).task.boardId).toBe(pay.id);
    const byAgent = await t.services.tasks.createTask({ orgId, projectId, title: 'From an agent', channelId: ch }, { kind: 'user', id: owner.id });
    expect(byAgent.boardId).toBe(pay.id);
    const plain = await t.services.tasks.createTask({ orgId, projectId, title: 'No channel' }, { kind: 'user', id: owner.id });
    expect(plain.boardId).toBe(main.id);
  });

  it('lets a channel without a project point at any board of the org', async () => {
    const ch = await channel('bez-projektu', null);
    expect((await setBoard(ch, otherMain.id)).statusCode).toBe(200);
    const msg = await post(ch, 'New cart');
    expect((await taskFromMessage(msg, { projectId: otherProjectId })).boardId).toBe(otherMain.id);
    expect((await taskFromMessage(msg, { projectId })).boardId).toBe(main.id);

    // the channel moves to a project: a board of another project no longer applies
    const gone = t.bus.waitFor('task.channel_board.updated', (p) => p.channelId === ch);
    expect((await inject('PATCH', `/api/chat/channels/${ch}`, { projectId })).statusCode).toBe(200);
    expect((await gone).board).toBeNull();
    expect(((await inject('GET', `/api/tasks/channels/${ch}/board`)).json() as ChannelBoardResponse).channelBoard).toBeNull();
  });

  it('drops the setting with the board and refuses DMs', async () => {
    const ch = await channel('bugi', projectId);
    const created = await inject('POST', `/api/tasks/projects/${projectId}/boards`, { name: 'Bugi' });
    const bugs = (created.json() as { board: TaskBoard }).board;
    expect((await setBoard(ch, bugs.id)).statusCode).toBe(200);
    expect((await inject('DELETE', `/api/tasks/projects/${projectId}/boards/${bugs.id}`)).statusCode).toBe(200);
    expect(((await inject('GET', `/api/tasks/channels/${ch}/board`)).json() as ChannelBoardResponse).channelBoard).toBeNull();
    expect((await taskFromMessage(await post(ch, 'After the board was deleted'), { projectId })).boardId).toBe(main.id);

    const { channelId: dm } = await t.services.chat.ensureDirectChannel({
      orgId,
      members: [
        { kind: 'user', id: owner.id },
        { kind: 'user', id: member.id },
      ],
    });
    const dmView = (await inject('GET', `/api/tasks/channels/${dm}/board`)).json() as ChannelBoardResponse;
    expect(dmView).toEqual({ channelBoard: null, canManage: false });
    expect((await setBoard(dm, main.id)).statusCode).toBe(403);
    const tasks = t.services.tasks as unknown as { setChannelBoard(channelId: string, boardId: string | null, actor: { kind: 'user'; id: string }): Promise<unknown> };
    await expect(tasks.setChannelBoard(dm, main.id, { kind: 'user', id: owner.id })).rejects.toThrow(/only for a team channel/);
    // a channel the person cannot read does not exist for them
    expect((await inject('GET', `/api/tasks/channels/${randomUUID()}/board`)).statusCode).toBe(404);
  });
});
