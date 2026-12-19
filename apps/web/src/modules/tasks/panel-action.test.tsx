import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import { clearNewTaskRequest, useNewTaskRequest } from './new-task';

let path = '/chat';
const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: path } }),
}));
vi.mock('@/shell', async () => {
  const parts = await import('@/app/sidebar-parts');
  return { ...(await vi.importActual<object>('@/lib/i18n')), SidebarAddButton: parts.SidebarAddButton };
});

const { NewTaskAction } = await import('./panel-action');

afterEach(() => {
  cleanup();
  navigate.mockReset();
  act(() => clearNewTaskRequest());
});

describe('NewTaskAction', () => {
  it('requests the new task dialog and opens the tasks page from elsewhere', () => {
    setLocalePreference('en');
    path = '/chat';
    const request = renderHook(() => useNewTaskRequest());
    render(<NewTaskAction />);
    expect(request.result.current).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'New task' }));
    expect(request.result.current).toBe(true);
    expect(navigate).toHaveBeenCalledWith({ to: '/tasks' });
  });

  it('stays on the tasks page when already there', () => {
    setLocalePreference('pl');
    path = '/tasks/abc';
    const request = renderHook(() => useNewTaskRequest());
    render(<NewTaskAction />);
    fireEvent.click(screen.getByRole('button', { name: 'Nowe zadanie' }));
    expect(request.result.current).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });
});
