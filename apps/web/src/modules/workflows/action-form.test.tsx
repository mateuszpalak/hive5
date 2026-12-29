import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import { ActionForm } from './config/ActionForm';
import type { Catalog } from './types';

const catalog = {
  actions: [
    { name: 'github.comment', app: 'github', description: '', installed: false },
    { name: 'hive.post_message', app: 'hive', description: '', installed: true },
  ],
} as unknown as Catalog;

const optionNames = () => {
  render(<ActionForm config={{}} set={() => undefined} catalog={catalog} nodeIds={[]} />);
  return screen.getAllByRole('option').map((option) => option.textContent);
};

afterEach(() => {
  cleanup();
  setLocalePreference('en');
});

describe('the action list of a workflow step', () => {
  it('says in English which action is not installed', () => {
    setLocalePreference('en');
    expect(optionNames()).toEqual(['(pick an action)', 'github.comment (not installed)', 'hive.post_message']);
  });

  it('says it in Polish', () => {
    setLocalePreference('pl');
    expect(optionNames()).toEqual(['(wybierz akcję)', 'github.comment (niezainstalowana)', 'hive.post_message']);
  });
});
