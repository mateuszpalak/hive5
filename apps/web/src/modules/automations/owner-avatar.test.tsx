import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { AutomationDef } from './types';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: React.ReactNode; className?: string }) => <a className={className}>{children}</a>,
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({}), useProjectScope: () => ({}), formatDateParts: () => '' }));
vi.mock('./api', () => ({ useSaveAutomation: () => ({ mutate: vi.fn(), isPending: false }), useAutomations: () => ({}), useOptions: () => ({}) }));

const { AutomationRow } = await import('./AutomationList');

afterEach(cleanup);

const automation = {
  id: 'a1',
  orgId: 'o',
  projectId: null,
  name: 'Digest',
  description: '',
  enabled: true,
  trigger: { kind: 'manual' },
  actions: [],
  ownerId: 'u1',
  createdBy: 'u1',
  catalogSlug: null,
  lastStatus: null,
  lastRunAt: null,
  nextRunAt: null,
} as unknown as AutomationDef;

describe('AutomationRow owner (PLQ-633)', () => {
  it("shows the owner's Google photo, not initials", () => {
    const { container } = render(<AutomationRow automation={automation} flow="Manual" projectName={undefined} owner={{ name: 'Ala Nowak', avatarUrl: 'https://lh3.test/ala.jpg' }} canEdit={false} />);
    const img = container.querySelector('img[alt="Ala Nowak"]');
    expect(img?.getAttribute('src')).toBe('https://lh3.test/ala.jpg');
  });

  it('falls back to an initial without a photo', () => {
    const { container } = render(<AutomationRow automation={automation} flow="Manual" projectName={undefined} owner={{ name: 'Ala Nowak', avatarUrl: null }} canEdit={false} />);
    expect(container.querySelector('img[alt="Ala Nowak"]')).toBeNull();
    expect(container.querySelector('[aria-label="Ala Nowak"]')?.textContent).toBe('A');
  });

  it('shows who the automation runs on behalf of at every width (D9, PLQ-717)', () => {
    const { container } = render(<AutomationRow automation={automation} flow="Manual" projectName={undefined} owner={{ name: 'Ala Nowak', avatarUrl: null }} canEdit={false} />);
    const column = container.querySelector('[aria-label="Ala Nowak"]')?.closest('li > span');
    expect(column?.className).toContain('@lg:flex');
    expect(column?.className).not.toContain('@3xl');
    const inline = container.querySelector('[data-testid="automation-owner-inline"]');
    expect(inline?.textContent).toContain('Ala Nowak');
    expect(inline?.parentElement?.className).toContain('@lg:hidden');
  });

  it('shows only my avatar, with my name for assistive tech, when it runs on my behalf', () => {
    const { container } = render(<AutomationRow automation={automation} flow="Manual" projectName={undefined} owner={{ name: 'Ala Nowak', avatarUrl: null }} mine canEdit={false} />);
    expect(container.querySelectorAll('[aria-label="Ala Nowak"]')).toHaveLength(2);
    expect(container.textContent).not.toContain('Ala Nowak');
    expect(container.querySelector('[title*="Ala Nowak"]')).not.toBeNull();
  });
});
