import { defineMessages } from '@/shell';

export const docMessages = defineMessages(
  'knowledge.doc',
  {
    document: 'Document',
    'prop.created': 'Created',
    linksTitle: 'Links · backlinks',
    noLinks: 'No links yet. Link another document with a Markdown link or [[id]].',
    linksTo: 'Links to',
    linkedFrom: 'Linked from',
    versions: 'Versions',
    compare: 'Compare versions',
    'access.org': 'Every member and every agent in the organization can read this document.',
    'access.project': 'Members and agents in the organization can read this document; it belongs to the project.',
    'access.user': 'Private: only you, and agents working for you, can read this document.',
    'access.agent': 'Agent memory: the agent and members of the organization can read this document.',
  },
  {
    document: 'Dokument',
    'prop.created': 'Utworzono',
    linksTitle: 'Linki · powiązania zwrotne',
    noLinks: 'Brak linków. Podlinkuj inny dokument linkiem Markdown lub [[id]].',
    linksTo: 'Linkuje do',
    linkedFrom: 'Linkowany z',
    versions: 'Wersje',
    compare: 'Porównaj wersje',
    'access.org': 'Ten dokument może czytać każdy członek i każdy agent organizacji.',
    'access.project': 'Ten dokument mogą czytać członkowie i agenty organizacji; należy do projektu.',
    'access.user': 'Prywatny: ten dokument możesz czytać tylko ty i agenty działające w twoim imieniu.',
    'access.agent': 'Pamięć agenta: ten dokument może czytać agent i członkowie organizacji.',
  },
);
