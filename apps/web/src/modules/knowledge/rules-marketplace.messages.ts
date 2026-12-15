import { defineMessages } from '@/shell';

export const orgRulesMarketplaceMessages = defineMessages(
  'knowledge.orgRulesMarketplace',
  {
    hint: 'Installs the rule for the whole organization. It is on in every project until a project switches it off, and marketplace updates reach it.',
    addToOrganization: 'Add to organization',
    addRuleToOrganization: 'Add {title} to the organization',
    ruleAddedToOrganization: '{title} added to the organization',
  },
  {
    hint: 'Instaluje zasadę dla całej organizacji. Jest włączona w każdym projekcie, dopóki projekt jej nie wyłączy, a aktualizacje z marketplace ją obejmują.',
    addToOrganization: 'Dodaj do organizacji',
    addRuleToOrganization: 'Dodaj {title} do organizacji',
    ruleAddedToOrganization: 'Dodano {title} do organizacji',
  },
);
