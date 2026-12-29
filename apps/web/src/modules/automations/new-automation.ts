import { useSyncExternalStore } from 'react';
import { TEMPLATES, type TemplateId } from './logic';

export interface NewAutomationRequest {
  template: TemplateId | null;
}

let request: NewAutomationRequest | null = null;
const listeners = new Set<() => void>();

function setRequest(next: NewAutomationRequest | null) {
  request = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const templateId = (value: string | null): TemplateId | null => (value !== null && Object.hasOwn(TEMPLATES, value) ? (value as TemplateId) : null);

export const openNewAutomation = (template: TemplateId | null = null) => setRequest({ template });

export const closeNewAutomation = () => setRequest(null);

export function useNewAutomationRequest(): NewAutomationRequest | null {
  return useSyncExternalStore(
    subscribe,
    () => request,
    () => null,
  );
}
