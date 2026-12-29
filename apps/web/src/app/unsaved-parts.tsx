import { createContext, useCallback, useContext, useEffect, useId, useRef, type ReactNode } from 'react';

type ReportUnsaved = (part: string, unsaved: boolean) => void;

const UnsavedPartsContext = createContext<ReportUnsaved | null>(null);

export function useUnsavedPart(unsaved: boolean): void {
  const report = useContext(UnsavedPartsContext);
  const part = useId();
  useEffect(() => {
    if (!report || !unsaved) return;
    report(part, true);
    return () => report(part, false);
  }, [report, part, unsaved]);
}

export function UnsavedParts({ onChange, children }: { onChange: (unsaved: boolean) => void; children: ReactNode }) {
  const parts = useRef(new Set<string>());
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  const report = useCallback<ReportUnsaved>((part, unsaved) => {
    if (unsaved) parts.current.add(part);
    else parts.current.delete(part);
    latest.current(parts.current.size > 0);
  }, []);
  return <UnsavedPartsContext.Provider value={report}>{children}</UnsavedPartsContext.Provider>;
}
