import { Switch } from '@/ui';

export function ToolSwitch({ label, hint, ...control }: { label: string; hint: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2">
      <Switch {...control} label={label} />
      <span>
        {label}
        <span className="block text-muted">{hint}</span>
      </span>
    </label>
  );
}
