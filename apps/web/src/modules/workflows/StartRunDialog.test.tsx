import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const mutateAsync = vi.fn(async (_input: unknown) => ({ id: 'run-1' }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/DecideAndReport')),
  ...(await vi.importActual<object>('@/app/decide-and-report.messages')),
  useSession: () => ({ projects: [], project: null }),
  useServerCapability: () => false,
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('./api', () => ({
  useProjectTasks: () => ({ data: undefined }),
  useStartRun: () => ({ mutateAsync: (input: unknown) => mutateAsync(input), isPending: false }),
}));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: vi.fn(), success: vi.fn() } }));

import { parseContextJson, StartRunDialog } from './StartRunDialog';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('parseContextJson', () => {
  it('reads a JSON object; an empty field is an empty context', () => {
    expect(parseContextJson('{"repo":"acme/hive","n":7,"tags":["a"]}')).toEqual({ ok: true, context: { repo: 'acme/hive', n: 7, tags: ['a'] } });
    expect(parseContextJson('  ')).toEqual({ ok: true, context: {} });
  });

  it('returns a field message for invalid JSON or a value that is not an object', () => {
    const bad = parseContextJson('{repo: acme}');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/^Niepoprawny JSON: /);
    for (const text of ['[1, 2]', '"text"', '42', 'null']) expect(parseContextJson(text), text).toEqual({ ok: false, error: 'Niepoprawny JSON: Oczekiwano obiektu' });
  });
});

describe('StartRunDialog', () => {
  const workflow = { id: 'wf-1', name: 'Review', projectId: null };

  function typeContext(text: string) {
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    fireEvent.change(screen.getByLabelText('Kontekst (JSON)'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Uruchom' }));
  }

  it('shows a field error and does not start the run for a JSON array', async () => {
    render(<StartRunDialog open onClose={vi.fn()} workflow={workflow} />);
    typeContext('[1, 2]');
    expect(await screen.findByText('Niepoprawny JSON: Oczekiwano obiektu')).toBeTruthy();
    expect(screen.getByLabelText('Kontekst (JSON)').getAttribute('aria-invalid')).toBe('true');
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('shows a field error for invalid JSON', async () => {
    render(<StartRunDialog open onClose={vi.fn()} workflow={workflow} />);
    typeContext('{repo: acme}');
    expect(await screen.findByText(/^Niepoprawny JSON: /)).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('starts the run with a valid JSON object', async () => {
    render(<StartRunDialog open onClose={vi.fn()} workflow={workflow} />);
    typeContext('{"repo": "acme/hive"}');
    await vi.waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ workflowId: 'wf-1', projectId: null, taskId: null, context: { repo: 'acme/hive' } }));
  });
});
