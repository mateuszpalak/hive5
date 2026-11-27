import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

let userId = 'u1';
vi.mock('./session', () => ({ useSession: () => ({ user: { id: userId } }) }));

import { resetSidebarFilterCache, useSidebarFilter } from './sidebar-filter';

afterEach(() => {
  localStorage.clear();
  resetSidebarFilterCache();
  userId = 'u1';
});

describe('useSidebarFilter', () => {
  it('defaults to „Wszystkie” and remembers the choice per user', () => {
    const { result } = renderHook(() => useSidebarFilter());
    expect(result.current[0]).toBe('all');
    act(() => result.current[1]('mentions'));
    expect(result.current[0]).toBe('mentions');
    resetSidebarFilterCache();
    expect(renderHook(() => useSidebarFilter()).result.current[0]).toBe('mentions');
    userId = 'u2';
    expect(renderHook(() => useSidebarFilter()).result.current[0]).toBe('all');
  });

  it('ignores a garbled stored value', () => {
    localStorage.setItem('hive.sidebar.filter.u1', 'nonsense');
    expect(renderHook(() => useSidebarFilter()).result.current[0]).toBe('all');
  });
});
