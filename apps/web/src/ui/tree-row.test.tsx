import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RenameInput, TreeRow, handleRowKey, type RowKeys } from './TreeRow';

afterEach(cleanup);

function KeyRow({ keys }: { keys: RowKeys }) {
  return (
    <button type="button" onKeyDown={(e) => handleRowKey(e, keys)}>
      row
    </button>
  );
}

describe('<TreeRow> (PLQ-655)', () => {
  it('renders a level-2 tree item with icon, label and trailing content', () => {
    render(
      <div role="tree">
        <TreeRow level={2} aria-label="general" icon={<svg data-testid="icon" />} label="general" trailing={<span>3</span>} active />
      </div>,
    );
    const row = screen.getByRole('treeitem', { name: 'general' });
    expect(row.getAttribute('aria-level')).toBe('2');
    expect(row.tabIndex).toBe(-1);
    expect(row.className).toContain('bg-selected');
    expect(row.textContent).toBe('general3');
  });

  it('opens on Enter and Space, steps out on ArrowLeft, opens the menu on Shift+F10', () => {
    const onActivate = vi.fn();
    const onCollapse = vi.fn();
    render(
      <div role="tree">
        <TreeRow level={2} aria-label="design" label="design" keys={{ onActivate, onCollapse }} menu={[{ label: 'Open', onSelect: vi.fn() }]} menuLabel="Options: design" />
      </div>,
    );
    const row = screen.getByRole('treeitem', { name: 'design' });
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: ' ' });
    expect(onActivate).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(row, { key: 'ArrowLeft' });
    expect(onCollapse).toHaveBeenCalledWith(row);
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Options: design' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('ignores keys that bubble up from inside the row', () => {
    const onActivate = vi.fn();
    render(
      <div role="tree">
        <TreeRow level={1} aria-label="group" label={<input aria-label="inner" />} keys={{ onActivate }} />
      </div>,
    );
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'inner' }), { key: 'Enter' });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('opens the menu on right click only when there is one', () => {
    render(
      <div role="tree">
        <TreeRow level={2} aria-label="plain" label="plain" />
        <TreeRow level={2} aria-label="with menu" label="with menu" menu={[{ label: 'Open', onSelect: vi.fn() }]} menuLabel="Options: with menu" />
      </div>,
    );
    expect(fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'plain' }))).toBe(true);
    expect(fireEvent.contextMenu(screen.getByRole('treeitem', { name: 'with menu' }))).toBe(false);
    expect(screen.getByRole('menu')).toBeTruthy();
  });
});

describe('handleRowKey', () => {
  it('moves with Alt+ArrowUp/Down, and with Alt+ArrowLeft/Right only on both axes', () => {
    const onMove = vi.fn();
    const { rerender } = render(<KeyRow keys={{ onMove }} />);
    const row = screen.getByRole('button', { name: 'row' });
    fireEvent.keyDown(row, { key: 'ArrowUp', altKey: true });
    fireEvent.keyDown(row, { key: 'ArrowDown', altKey: true });
    fireEvent.keyDown(row, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(row, { key: 'ArrowDown' });
    expect(onMove.mock.calls).toEqual([[-1], [1]]);
    rerender(<KeyRow keys={{ onMove, moveAxes: 'both' }} />);
    fireEvent.keyDown(row, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(row, { key: 'ArrowRight', altKey: true });
    expect(onMove.mock.calls).toEqual([[-1], [1], [-1], [1]]);
  });

  it('renames on F2 and leaves unhandled keys alone', () => {
    const onRename = vi.fn();
    render(<KeyRow keys={{ onRename }} />);
    const row = screen.getByRole('button', { name: 'row' });
    fireEvent.keyDown(row, { key: 'F2' });
    expect(onRename).toHaveBeenCalledOnce();
    expect(fireEvent.keyDown(row, { key: 'F10', shiftKey: true })).toBe(true);
  });
});

describe('<RenameInput>', () => {
  it('commits the trimmed name on Enter and nothing on Escape, once', () => {
    const onDone = vi.fn();
    render(<RenameInput initial="Team" label="Group name" onDone={onDone} />);
    const input = screen.getByRole('textbox', { name: 'Group name' });
    fireEvent.change(input, { target: { value: '  Design  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(onDone.mock.calls).toEqual([['Design']]);
    cleanup();
    const onCancel = vi.fn();
    render(<RenameInput initial="Team" label="Group name" onDone={onCancel} />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Group name' }), { key: 'Escape' });
    expect(onCancel.mock.calls).toEqual([[null]]);
  });
});
