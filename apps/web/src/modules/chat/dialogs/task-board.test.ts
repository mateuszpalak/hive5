import { describe, expect, it } from 'vitest';
import { defaultTaskBoard, defaultTaskProject } from './task-board';

const boards = [
  { id: 'main', name: 'Główna', isDefault: true },
  { id: 'pay', name: 'Płatności', isDefault: false },
  { id: 'bugs', name: 'Bugi', isDefault: false },
];
const channelBoard = { channelId: 'c1', boardId: 'pay', projectId: 'p1', boardName: 'Płatności' };

describe('defaultTaskBoard (PLQ-459)', () => {
  it('prefers the channel board, then the last board, then the default board', () => {
    expect(defaultTaskBoard({ projectId: 'p1', boards, channelBoard, lastBoard: 'bugs' })).toBe('pay');
    expect(defaultTaskBoard({ projectId: 'p2', boards, channelBoard, lastBoard: 'bugs' })).toBe('bugs');
    expect(defaultTaskBoard({ projectId: 'p1', boards, channelBoard: null, lastBoard: 'all' })).toBe('main');
    expect(defaultTaskBoard({ projectId: 'p1', boards, channelBoard: { ...channelBoard, boardId: 'gone' }, lastBoard: 'gone' })).toBe('main');
    expect(defaultTaskBoard({ projectId: 'p1', boards: [], channelBoard, lastBoard: undefined })).toBeNull();
  });

  it('starts in the channel project, else the project of the channel board, else the current one', () => {
    const projectIds = ['p1', 'p2', 'p3'];
    expect(defaultTaskProject({ channelProjectId: 'p2', channelBoard, currentProjectId: 'p3', projectIds })).toBe('p2');
    expect(defaultTaskProject({ channelProjectId: null, channelBoard, currentProjectId: 'p3', projectIds })).toBe('p1');
    expect(defaultTaskProject({ channelProjectId: null, channelBoard: null, currentProjectId: 'p3', projectIds })).toBe('p3');
    expect(defaultTaskProject({ channelProjectId: 'gone', channelBoard: null, currentProjectId: null, projectIds })).toBe('p1');
    expect(defaultTaskProject({ channelProjectId: null, channelBoard: null, currentProjectId: null, projectIds: [] })).toBe('');
  });
});
