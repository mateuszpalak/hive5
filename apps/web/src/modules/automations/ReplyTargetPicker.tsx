import { EntityPicker } from './components';
import { automationsMessages } from './messages';
import { OWNER_DM, replyTargetMessages, withReplyTarget } from './reply-target';
import type { AutomationActionDef } from './types';

type RunAgentAction = Extract<AutomationActionDef, { kind: 'run_agent' }>;

export function ReplyTargetPicker({
  action,
  onChange,
  channels,
  ...field
}: {
  id: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  action: RunAgentAction;
  onChange: (action: AutomationActionDef) => void;
  channels: { id: string; label: string }[] | null;
}) {
  return (
    <EntityPicker
      id={field.id}
      invalid={field['aria-invalid']}
      value={action.replyToOwnerDm ? OWNER_DM : (action.postToChannelId ?? '')}
      onChange={(target) => onChange(withReplyTarget(action, target))}
      items={channels && [{ id: OWNER_DM, label: replyTargetMessages.t('option') }, ...channels]}
      placeholder={automationsMessages.t('doNotPost')}
    />
  );
}
