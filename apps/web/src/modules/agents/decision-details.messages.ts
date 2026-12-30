import { defineMessages } from '@/shell';

export const decisionDetailsMessages = defineMessages(
  'agents.decisionDetails',
  {
    asked: 'What the agent asks for',
    task: 'What the agent is working on',
    plan: 'The plan',
    changes: 'Changes',
    agent: 'Agent',
    private: 'The content of this run is private. You see only who pays and what is needed.',
    loadFailed: 'Could not load the run.',
  },
  {
    asked: 'O co prosi agent',
    task: 'Nad czym pracuje agent',
    plan: 'Plan',
    changes: 'Zmiany',
    agent: 'Agent',
    private: 'Treść tego przebiegu jest prywatna. Widzisz tylko, kto płaci i co jest potrzebne.',
    loadFailed: 'Nie udało się wczytać przebiegu.',
  },
);
