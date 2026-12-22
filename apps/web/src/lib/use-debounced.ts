import { useEffect, useState } from 'react';

export function useDebounced<T>(value: T, ms: number, key: unknown = value): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the value, so an equal new object does not restart the timer
  }, [key, ms]);
  return settled;
}
