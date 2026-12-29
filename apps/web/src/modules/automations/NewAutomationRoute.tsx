import { useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AutomationsPage } from './AutomationsPage';
import { openNewAutomation, templateId } from './new-automation';

export function NewAutomationRoute() {
  const navigate = useNavigate();
  useEffect(() => {
    const template = templateId(new URLSearchParams(window.location.search).get('template'));
    void navigate({ to: '/automations', replace: true }).then(() => openNewAutomation(template));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <AutomationsPage />;
}
