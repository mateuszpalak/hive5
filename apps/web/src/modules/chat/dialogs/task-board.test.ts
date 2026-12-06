import { describe, expect, it } from 'vitest';
import { defaultTaskBoard, defaultTaskProject } from './task-board';

const boards = [
  { id: 'main', name: 'Główna', isDefault: true },
  { id: 'pay', name: 'Płatności', isDefault: false },
  { id: 'bugs', name: 'Bugi', isDefault: false },
];

describe('defaultTaskBoard (PLQ-459)', () => {
  it('prefers the last board, then the default board', () => {
    expect(defaultTaskBoard({ boards, lastBoard: 'bugs' })).toBe('bugs');
    expect(defaultTaskBoard({ boards, lastBoard: 'all' })).toBe('main');
    expect(defaultTaskBoard({ boards, lastBoard: 'gone' })).toBe('main');
    expect(defaultTaskBoard({ boards: [], lastBoard: undefined })).toBeNull();
  });

  it('starts in the channel project, else the current one', () => {
    const projectIds = ['p1', 'p2', 'p3'];
    expect(defaultTaskProject({ channelProjectId: 'p2', currentProjectId: 'p3', projectIds })).toBe('p2');
    expect(defaultTaskProject({ channelProjectId: null, currentProjectId: 'p3', projectIds })).toBe('p3');
    expect(defaultTaskProject({ channelProjectId: 'gone', currentProjectId: null, projectIds })).toBe('p1');
    expect(defaultTaskProject({ channelProjectId: null, currentProjectId: null, projectIds: [] })).toBe('');
  });
});
