import { defineMessages } from '@/shell';

export const workflowsListMessages = defineMessages(
  'workflows.list',
  {
    lastRunWhen: 'Last run {when}',
    runningNow: 'Running now',
    yourWorkflows: 'Your workflows',
    allRuns: 'All runs',
    runOf: '{workflow}: {task}',
    startedByWho: 'Started by {name}',
    usesYourLimit: 'uses your limit',
    usesLimitOf: 'uses the limit of {name}',
    usesNoLimit: 'nobody pays',
  },
  {
    lastRunWhen: 'Ostatnio {when}',
    runningNow: 'Teraz w toku',
    yourWorkflows: 'Twoje workflow',
    allRuns: 'Wszystkie przebiegi',
    runOf: '{workflow}: {task}',
    startedByWho: 'Start: {name}',
    usesYourLimit: 'korzysta z twojego limitu',
    usesLimitOf: 'korzysta z limitu: {name}',
    usesNoLimit: 'nikt nie płaci',
  },
);
