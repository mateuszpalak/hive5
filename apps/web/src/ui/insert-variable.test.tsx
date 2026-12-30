import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import { InsertVariable, useVariableTarget, type VariableGroup } from './InsertVariable';

function Example({ start, groups }: { start: string; groups: VariableGroup[] }) {
  const [value, setValue] = useState(start);
  const target = useVariableTarget(value, setValue);
  return (
    <>
      <input aria-label="Text" value={value} onFocus={target.onFocus} onChange={(e) => setValue(e.target.value)} />
      <InsertVariable groups={groups} onInsert={target.insert} hint="Good to know" fieldName="Text" />
    </>
  );
}

const groups: VariableGroup[] = [{ label: 'First', names: ['a.b'] }, { names: ['c'] }];
const input = () => screen.getByLabelText<HTMLInputElement>('Text');
const pick = (token: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Insert variable: Text' }));
  fireEvent.click(screen.getByRole('menuitem', { name: token }));
};

beforeEach(() => setLocalePreference('en'));
afterEach(cleanup);

describe('the variable menu', () => {
  it('shows the groups with their labels and the hint', () => {
    render(<Example start="" groups={groups} />);
    fireEvent.click(screen.getByRole('button', { name: 'Insert variable: Text' }));
    expect(screen.getByRole('menu').textContent).toBe('Good to knowFirst{{a.b}}{{c}}');
  });

  it('replaces the selection and puts the caret after the variable', async () => {
    render(<Example start="one two" groups={groups} />);
    input().focus();
    input().setSelectionRange(0, 3);
    pick('{{c}}');
    expect(input().value).toBe('{{c}} two');
    await waitFor(() => expect(input().selectionStart).toBe(5));
  });

  it('adds at the end of a field nobody was in', () => {
    render(<Example start="one" groups={groups} />);
    pick('{{a.b}}');
    expect(input().value).toBe('one {{a.b}}');
  });

  it('is not there without variables', () => {
    render(<Example start="" groups={[{ label: 'First', names: [] }]} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
