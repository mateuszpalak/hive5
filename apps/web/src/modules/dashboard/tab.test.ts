import { afterEach, describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { resetDashboardTab, setDashboardTab, syncDashboardTabFromUrl, useDashboardTab } from './tab';

afterEach(() => {
  localStorage.clear();
  resetDashboardTab();
  window.history.replaceState(null, '', '/');
});

describe('Pulpit view shared by the page and its sidebar (PLQ-445)', () => {
  it('remembers the view and updates every reader', () => {
    const page = renderHook(() => useDashboardTab());
    const sidebar = renderHook(() => useDashboardTab());
    expect(page.result.current).toBe('overview');
    act(() => setDashboardTab('inbox'));
    expect(page.result.current).toBe('inbox');
    expect(sidebar.result.current).toBe('inbox');
    expect(localStorage.getItem('hive.dashboard.tab')).toBe('inbox');
  });

  it('lets ?tab= win over the remembered view', () => {
    localStorage.setItem('hive.dashboard.tab', 'inbox');
    window.history.replaceState(null, '', '/dashboard?tab=overview');
    const { result } = renderHook(() => useDashboardTab());
    expect(result.current).toBe('overview');
    act(() => setDashboardTab('inbox'));
    act(() => syncDashboardTabFromUrl());
    expect(result.current).toBe('overview');
  });
});
