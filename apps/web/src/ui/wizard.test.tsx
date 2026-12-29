import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Input, Textarea } from './Input';
import { Wizard, WizardDialog, type WizardProps } from './Wizard';

afterEach(cleanup);

type Step = 'name' | 'extra' | 'end';

function Demo({ onFinish = () => {}, ...over }: Partial<WizardProps<Step>>) {
  const [current, setCurrent] = useState<Step>('name');
  const [name, setName] = useState('');
  return (
    <Wizard
      steps={[
        { id: 'name', label: 'Name', valid: name !== '' },
        { id: 'extra', label: 'Extra', title: 'Extra things', optional: true, valid: false },
        { id: 'end', label: 'End' },
      ]}
      current={current}
      onStep={setCurrent}
      onFinish={onFinish}
      {...over}
    >
      {current === 'name' && (
        <>
          <Input aria-label="name" value={name} onChange={(e) => setName(e.target.value)} />
          <Textarea aria-label="notes" />
          <form>
            <Input aria-label="own form" />
          </form>
        </>
      )}
    </Wizard>
  );
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const heading = () => screen.getByRole('heading', { level: 2 });
const fillName = () => fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Shop' } });

describe('Wizard (PLQ-950)', () => {
  it('keeps Next off until the step is valid, then moves and focuses the heading of the next step', () => {
    render(<Demo />);
    expect(button('Dalej').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Wstecz' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pomiń' })).toBeNull();
    fillName();
    fireEvent.click(button('Dalej'));
    expect(heading().textContent).toBe('Extra things');
    expect(document.activeElement).toBe(heading());
  });

  it('skips an optional step, finishes on the last one and goes back to a done step', () => {
    const onFinish = vi.fn();
    render(<Demo onFinish={onFinish} />);
    fillName();
    fireEvent.click(button('Dalej'));
    fireEvent.click(button('Pomiń'));
    expect(heading().textContent).toBe('End');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Name, gotowe', '2Extra, pominięte', '3End']);
    fireEvent.click(button('Gotowe'));
    expect(onFinish).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Wstecz'));
    expect(heading().textContent).toBe('Extra things');
    fireEvent.click(button('Name , gotowe'));
    expect(heading().textContent).toBe('Name');
  });

  it('continues on Enter in a field, but not in a text area, in a form of its own or when invalid', () => {
    render(<Demo />);
    fireEvent.keyDown(screen.getByLabelText('name'), { key: 'Enter' });
    expect(heading().textContent).toBe('Name');
    fillName();
    fireEvent.keyDown(screen.getByLabelText('notes'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByLabelText('own form'), { key: 'Enter' });
    expect(heading().textContent).toBe('Name');
    fireEvent.keyDown(screen.getByLabelText('name'), { key: 'Enter' });
    expect(heading().textContent).toBe('Extra things');
  });

  it('lets the page save before it moves, and takes no second press while busy', () => {
    const onNext = vi.fn();
    const { rerender } = render(<Demo onNext={onNext} />);
    fillName();
    fireEvent.click(button('Dalej'));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(heading().textContent).toBe('Name');
    rerender(<Demo onNext={onNext} busy />);
    fireEvent.keyDown(screen.getByLabelText('name'), { key: 'Enter' });
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('marks the current step for a screen reader', () => {
    render(<Demo />);
    expect(screen.getByRole('list', { name: 'Kroki' }).querySelector('[aria-current="step"]')?.textContent).toContain('Name');
  });

  it('puts the buttons into the footer of a dialog', () => {
    render(
      <WizardDialog open onClose={() => {}} title="New" steps={[{ id: 'a', label: 'A' }]} current="a" onStep={() => {}} onFinish={() => {}}>
        text
      </WizardDialog>,
    );
    expect(button('Gotowe').closest('footer')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('A');
  });
});
