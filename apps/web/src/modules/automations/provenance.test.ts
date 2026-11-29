import { describe, expect, it } from 'vitest';
import { runProvenanceText } from './provenance';

describe('automation run provenance (PLAN §15.1 p.3b)', () => {
  it('describes the trigger and the authority', () => {
    expect(runProvenanceText(null)).toBeNull();
    expect(runProvenanceText({ kind: 'schedule', sourceId: 'a', onBehalfOfOwner: true })).toEqual({
      label: 'Harmonogram',
      trusted: true,
      authority: 'Działała z uprawnieniami właściciela automatyzacji',
    });
    const hook = runProvenanceText({ kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: false })!;
    expect(hook.label).toBe('Webhook · github:pull_request.opened');
    expect(hook.trusted).toBe(false);
    expect(hook.authority).toContain('bez uprawnień właściciela');
    const admin = runProvenanceText({ kind: 'user', actorId: 'x', onBehalfOfOwner: false })!;
    expect(admin.label).toBe('Osoba');
    expect(admin.authority).toContain('inna osoba niż właściciel');
    expect(runProvenanceText({ kind: 'user', actorId: 'x', onBehalfOfOwner: true }, { actor: 'Ty' })!.label).toBe('Osoba · Ty');
  });
});
