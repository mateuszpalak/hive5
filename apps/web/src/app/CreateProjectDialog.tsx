import { useState } from 'react';
import { ProjectWizard } from './project-wizard/ProjectWizard';

export function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [visit, setVisit] = useState({ open, number: 0 });
  if (visit.open !== open) setVisit({ open, number: open ? visit.number + 1 : visit.number });
  return <ProjectWizard key={visit.number} open={open} onClose={onClose} />;
}
