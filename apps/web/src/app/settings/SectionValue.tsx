import { Component, type ReactNode } from 'react';
import type { SettingsSectionInfo } from './panels';
import { sectionValueHook } from './core-sections';

class SilentBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function Value({ useValue, name }: { useValue: () => string | null; name: string | null }) {
  const value = useValue();
  if (!value) return null;
  return (
    <>
      {name && <span className="text-subtle">{name}: </span>}
      {value}
    </>
  );
}

export function SectionValue({ section, name = null }: { section: SettingsSectionInfo; name?: string | null }) {
  const useValue = sectionValueHook(section);
  if (!useValue) return null;
  return (
    <SilentBoundary>
      <Value useValue={useValue} name={name} />
    </SilentBoundary>
  );
}
