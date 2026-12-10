import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

export function useSyncedDraft<T>(make: () => T, key: string): [T, Dispatch<SetStateAction<T>>] {
  const [draft, setDraft] = useState<T>(make);
  useEffect(() => setDraft(make()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [draft, setDraft];
}
