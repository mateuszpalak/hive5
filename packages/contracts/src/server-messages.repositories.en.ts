import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_REPOSITORIES_EN = {
  noSuchRepository: 'No such repository',
  repositoryDoesNotExist: 'The repository does not exist',
  projectNoRepositoryAddOneSettings: 'The project has no repository. Add one in Settings → Projects',
  readinessNothingToFix: 'The latest check does not show this as something to fix. Check the repository again',
  'readiness.instructions.title': 'Write instructions for agents in {repo}',
  'readiness.instructions.description':
    'Agents read AGENTS.md or CLAUDE.md before they start. Without it they guess the rules of the repository.\n\nDone when:\n- AGENTS.md in the main folder says what the project is, how it is laid out, and how to install, start and check it\n- it names what an agent must not do\n- every command in it was run and works',
  'readiness.commands.title': 'Make the setup and start commands of {repo} work',
  'readiness.commands.description':
    'With working commands an agent sees the running application and can check its own change.\n\nDone when:\n- a setup command and a start command work in a clean copy of the repository, and the application listens on the port in $PORT\n- the port, the health check path and the names of the needed variables are written in this task\n- a project admin entered them in the project settings, under "Project environment"',
  'readiness.tests.title': 'Add tests and a test command to {repo}',
  'readiness.tests.description':
    'Tests tell an agent whether its change broke something.\n\nDone when:\n- one command runs the tests (for example a "test" script)\n- the most important behaviour has a test, and the tests pass\n- the instructions for agents name the command',
  'readiness.lint.title': 'Set up a linter in {repo}',
  'readiness.lint.description':
    'A linter shows an agent mistakes and style problems before a person reads the change.\n\nDone when:\n- one command runs the linter with rules kept in the repository\n- it passes on the current code\n- the instructions for agents name the command',
  'readiness.types.title': 'Set up type checks in {repo}',
  'readiness.types.description':
    'Type checks catch wrong names and wrong data in code an agent has not run.\n\nDone when:\n- one command checks the types\n- it passes on the current code\n- the instructions for agents name the command',
  'readiness.ci.title': 'Run the checks of {repo} in CI',
  'readiness.ci.description':
    'CI checks every change in a clean place, whatever the agent says it ran.\n\nDone when:\n- CI runs the available tests, linter and type checks on every pull request\n- it passes on the default branch',
  'readiness.branch_protection.title': 'Protect the default branch of {repo}',
  'readiness.branch_protection.description':
    'Without protection a change can reach the default branch without a review and without checks.\n\nThis is a setting on GitHub: a person who administers the repository changes it, not an agent.\n\nDone when:\n- the default branch takes changes only through pull requests\n- the CI checks are required before a merge',
} as const satisfies ServerMessageCatalog;
