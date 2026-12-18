import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { Button } from './Button';
import { uiMessages } from './messages';

const { t } = uiMessages;

export interface DetailsToggleProps {
  open: boolean;
  onToggle: () => void;
  controls?: string;
}

export function DetailsToggle({ open, onToggle, controls }: DetailsToggleProps) {
  const Icon = open ? PanelRightClose : PanelRightOpen;
  return (
    <Button variant="secondary" icon={<Icon className="size-3.5" />} aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}>
      {open ? t('details.hide') : t('details.show')}
    </Button>
  );
}
