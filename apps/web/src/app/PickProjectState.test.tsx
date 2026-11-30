import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const setProject = vi.fn();
const projects = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `Projekt ${i}` }));
vi.mock('./session', () => ({ useSession: () => ({ projects, setProject }) }));

import { PickProjectState } from './PickProjectState';

afterEach(cleanup);

describe('PickProjectState (PLQ-460)', () => {
  it('offers shortcuts that set the top bar project, at most six', () => {
    render(<PickProjectState title="Wybierz projekt" description="Wybierz projekt w górnym pasku." />);
    expect(screen.getByText('Wybierz projekt')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: 'Projekt 2' }));
    expect(setProject).toHaveBeenCalledWith('p2');
  });
});
