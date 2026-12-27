import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { approveBlockReason, cardHeadline, cardProgress, formFromRules, hasCiRequirement, orderedRequirements, provenanceView, rulesFromForm, rulesSummary } from './gate-logic';
import { AgentOpinions, GateRulesCard } from './GateRulesCard';
import type { GateCard } from './types';

afterEach(cleanup);

const card: GateCard = {
  satisfied: false,
  evaluatedAt: '2026-11-26T10:00:00.000Z',
  countedApproverIds: ['u1'],
  requirements: [
    { id: 'approvers', kind: 'min_approvals', label: 'Akceptacja wyznaczonej osoby', source: 'workflow', state: 'met', detail: '1 z 1' },
    { id: 'no_agent_substitute', kind: 'no_agent_substitute', label: 'Brak akceptacji agenta zamiast człowieka', source: 'org', state: 'met' },
    { id: 'ci:build', kind: 'ci_check', label: 'Check CI: build', source: 'project', state: 'failed', detail: 'Nie przeszedł (acme/app@abc1234)' },
    { id: 'criteria:c1', kind: 'criteria', label: 'Testy przechodzą', source: 'workflow', state: 'pending' },
  ],
};

describe('gate logic', () => {
  it('summarises the card', () => {
    expect(orderedRequirements(card)[0]!.id).toBe('no_agent_substitute');
    expect(cardProgress(card)).toEqual({ met: 2, failed: 1, total: 4 });
    expect(cardHeadline(card, 'pending')).toBe('Bramka zablokowana: 2 z 4 wymagań spełnionych');
    expect(cardHeadline(card, 'approved')).toBe('Bramka zatwierdzona: wszystkie wymagania spełnione');
    expect(hasCiRequirement(card)).toBe(true);
    expect(hasCiRequirement({ requirements: [] })).toBe(false);
  });

  it('explains why approving is not possible', () => {
    expect(approveBlockReason({ access: { canApprove: false, reason: 'Nie możesz zatwierdzić własnej pracy' }, missingArtifacts: [] })).toBe('Nie możesz zatwierdzić własnej pracy');
    expect(approveBlockReason({ access: { canApprove: true, reason: null }, missingArtifacts: ['plan'] })).toContain('Brakuje artefaktów: plan');
    expect(approveBlockReason({ access: undefined, missingArtifacts: [] })).toBeNull();
  });

  it('describes run provenance', () => {
    expect(provenanceView({ kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false })).toEqual({ label: 'Webhook', detail: 'github:pull_request.opened', trusted: false });
    expect(provenanceView({ kind: 'user', actorId: 'x', onBehalfOfOwner: true }, { actor: 'Ala' })).toEqual({ label: 'Osoba', detail: 'Ala', trusted: true });
    expect(provenanceView({ kind: 'workflow', sourceId: '00000000-0000-4000-8000-000000000001', onBehalfOfOwner: true }).detail).toBeNull();
    expect(provenanceView(null).label).toContain('Nieznana przyczyna');
  });

  it('converts the settings form to a rule set and back', () => {
    const { rules, error } = rulesFromForm({ minApprovals: '2', requiredRoles: ['admin'], requiredUserIds: [], requiredChecks: 'build, test,build', requiredArtifacts: '', independentReview: true });
    expect(error).toBeNull();
    expect(rules).toEqual({ minApprovals: 2, requiredRoles: ['admin'], requiredChecks: ['build', 'test'], independentReview: true });
    expect(formFromRules(rules)).toMatchObject({ minApprovals: '2', requiredChecks: 'build, test', independentReview: true });
    expect(rulesFromForm({ ...formFromRules(null), minApprovals: '50' }).error).toContain('od 1 do 20');
    expect(rulesSummary(rules)).toEqual(['Co najmniej 2 akceptacje ludzi', 'Wymagane role: Administrator', 'Checki CI: build, test', 'Niezależne review']);
    expect(rulesSummary({ minApprovals: 5 })).toEqual(['Co najmniej 5 akceptacji ludzi']);
  });
});

describe('GateRulesCard', () => {
  it('lists every requirement with its state and source', () => {
    render(<GateRulesCard card={card} status="pending" />);
    expect(screen.getByText('Bramka zablokowana: 2 z 4 wymagań spełnionych')).toBeTruthy();
    const ci = document.querySelector('[data-requirement="ci:build"]')!;
    expect(ci.getAttribute('data-state')).toBe('failed');
    expect(ci.textContent).toContain('Projekt');
    expect(ci.textContent).toContain('Niespełnione');
    expect(ci.textContent).toContain('Nie przeszedł (acme/app@abc1234)');
    expect(document.querySelector('[data-requirement="no_agent_substitute"]')!.textContent).toContain('Organizacja');
    expect(screen.getByText('Kryterium: Testy przechodzą')).toBeTruthy();
    const pending = document.querySelector('[data-requirement="criteria:c1"]')!;
    expect(pending.textContent).toContain('Oczekuje');
    expect(pending.querySelector('svg')).not.toBeNull();
    expect(document.querySelector('[data-tone]')).toBeNull();
  });

  it('folds the explanation of a met rule and never the one of an unmet rule', () => {
    render(<GateRulesCard card={card} status="pending" />);
    const met = document.querySelector('[data-requirement="approvers"]')!;
    expect(met.querySelector('details')!.open).toBe(false);
    expect(met.querySelector('summary')!.textContent).toContain('Spełnione');
    expect(met.querySelector('summary')!.textContent).not.toContain('Workflow');
    expect(met.querySelector('details')!.textContent).toContain('1 z 1');
    for (const id of ['ci:build', 'criteria:c1']) expect(document.querySelector(`[data-requirement="${id}"] details`)).toBeNull();
  });

  it('says in words that a rule is unmet in the compact card too', () => {
    render(<GateRulesCard card={card} status="pending" compact />);
    const summary = document.querySelector('[data-requirement="ci:build"] summary')!;
    expect(summary.querySelector('.sr-only')).toBeNull();
    expect(summary.textContent).toContain('Niespełnione');
  });

  it('lets deciders tick criteria and refresh CI', () => {
    const onTick = vi.fn();
    const onRefresh = vi.fn();
    render(<GateRulesCard card={card} status="pending" checklist={[{ id: 'c1', label: 'Testy przechodzą', checkedBy: null, checkedAt: null }]} canTick onTick={onTick} onRefresh={onRefresh} />);
    fireEvent.click(screen.getByLabelText('Potwierdź kryterium: Testy przechodzą'));
    expect(onTick).toHaveBeenCalledWith('c1', true);
    fireEvent.click(screen.getByLabelText('Sprawdź ponownie'));
    expect(onRefresh).toHaveBeenCalled();
  });

  it('shows no checkbox to people who cannot decide', () => {
    render(<GateRulesCard card={card} status="pending" checklist={[{ id: 'c1', label: 'Testy przechodzą', checkedBy: null, checkedAt: null }]} onTick={vi.fn()} />);
    expect(screen.queryByLabelText('Potwierdź kryterium: Testy przechodzą')).toBeNull();
  });

  it('explains that agent opinions do not replace a human', () => {
    render(<AgentOpinions opinions={[{ agentId: 'a1', agentName: 'Reviewer', ownerId: 'u1', decision: 'approve', comment: 'LGTM', at: '2026-11-26T10:00:00.000Z' }]} memberName={() => 'Bob'} />);
    expect(screen.getByText('Opinie agentów (nie zastępują akceptacji człowieka)')).toBeTruthy();
    expect(screen.getByText(/w imieniu właściciela: Bob/)).toBeTruthy();
    expect(screen.getByText(/nigdy nie spełnia wymaganej akceptacji człowieka/)).toBeTruthy();
  });
});
