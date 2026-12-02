import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ProviderInfo } from '@hive/contracts';
import { ReviewModelField, reviewerFromValue, reviewerValue } from './ReviewModelField';
import { toAgentBody } from './api';
import { defaultValues } from './AgentForm';

/** PLQ-540 (D52): the agent's reviewer model setting. */

afterEach(cleanup);

const providers = [
  { id: 'claude', name: 'Claude', available: true, models: [{ id: 'sonnet', label: 'Claude Sonnet' }] },
  { id: 'codex', name: 'Codex', available: true, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }] },
  { id: 'gemini', name: 'Gemini', available: false, models: [{ id: 'g', label: 'G' }] },
] as unknown as ProviderInfo[];

describe('ReviewModelField', () => {
  it('round-trips the select value', () => {
    expect(reviewerFromValue(reviewerValue({ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }))).toEqual({ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' });
    expect(reviewerFromValue(reviewerValue({ kind: 'different_from_author' }))).toEqual({ kind: 'different_from_author' });
    expect(reviewerFromValue(reviewerValue(null))).toBeNull();
  });

  it('offers off, automatic and the models of available providers', () => {
    const onChange = vi.fn();
    render(<ReviewModelField providers={providers} value={null} onChange={onChange} />);
    const select = screen.getByLabelText('Recenzuj modelem') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Wyłączone (model agenta)', 'Inny niż autor (automatycznie)', 'Claude Sonnet', 'GPT-6.2-Sol']);
    fireEvent.change(select, { target: { value: 'auto' } });
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'different_from_author' }]);
    fireEvent.change(select, { target: { value: 'codex/gpt-6.2-sol' } });
    expect(onChange).toHaveBeenLastCalledWith([{ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }]);
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('is sent with the agent (null = off)', () => {
    expect(toAgentBody(defaultValues()).reviewModels).toBeNull();
    expect(toAgentBody({ ...defaultValues(), reviewModels: [{ kind: 'different_from_author' }] }).reviewModels).toEqual([{ kind: 'different_from_author' }]);
  });
});
