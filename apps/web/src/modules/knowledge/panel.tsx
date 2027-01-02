import { useNavigate } from '@tanstack/react-router';
import { SidebarAddButton } from '@/shell';
import { knowledgeMessages } from './messages';

export function NewDocumentAction() {
  const navigate = useNavigate();
  return <SidebarAddButton label={knowledgeMessages.t('newDocument')} onClick={() => void navigate({ to: '/knowledge/new' })} />;
}
