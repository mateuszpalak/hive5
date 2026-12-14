import { defineMessages } from '@/shell';

export const usageMessages = defineMessages(
  'agents.usage',
  {
    description: 'Tokens and cost of every turn of {name}. Only its owner and admins see them.',
    audience: 'Owner and admins',
    back: 'Back to {name}',
    notFound: 'Agent not found',
    ownerOnly: "Only the agent's owner and admins see its usage and cost.",
    loadFailed: 'Could not load the usage. Try refreshing the page.',
    noPayers: 'Nobody paid for this agent in this period.',
    noRuns: 'No runs in this period.',
    onLimit: 'on the limit of: {name}',
    partial: '"≥": some turns did not report a cost (e.g. a subscription), so the sum is a lower bound.',
    open: 'Open usage and cost',
  },
  {
    description: 'Tokeny i koszt każdej tury agenta {name}. Widzą je tylko jego właściciel i administratorzy.',
    audience: 'Właściciel i administratorzy',
    back: 'Wróć do: {name}',
    notFound: 'Nie znaleziono agenta',
    ownerOnly: 'Zużycie i koszt agenta widzą tylko jego właściciel i administratorzy.',
    loadFailed: 'Nie udało się wczytać zużycia. Spróbuj odświeżyć stronę.',
    noPayers: 'W tym okresie nikt nie płacił za tego agenta.',
    noRuns: 'Brak przebiegów w tym okresie.',
    onLimit: 'na limicie: {name}',
    partial: '„≥”: część tur nie podała kosztu (np. przy subskrypcji), więc suma jest dolnym oszacowaniem.',
    open: 'Otwórz zużycie i koszt',
  },
);
