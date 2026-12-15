import { useEffect, useSyncExternalStore } from 'react';

export interface BreadcrumbLink {
  label: string;
  to: string;
  params?: Readonly<Record<string, string>>;
  search?: Readonly<Record<string, unknown>>;
}

export type BreadcrumbSegment = string | BreadcrumbLink;

export type BreadcrumbInput = BreadcrumbSegment | null | undefined | false;

interface Tail {
  owner: symbol;
  segments: readonly BreadcrumbSegment[];
}

let current: Tail | null = null;
const listeners = new Set<() => void>();

function publish(next: Tail | null): void {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function segmentLabel(segment: BreadcrumbSegment): string {
  return typeof segment === 'string' ? segment : segment.label;
}

function complete(inputs: readonly BreadcrumbInput[]): BreadcrumbSegment[] | null {
  const segments: BreadcrumbSegment[] = [];
  for (const input of inputs) {
    if (!input || !segmentLabel(input)) return null;
    segments.push(input);
  }
  return segments;
}

export function useBreadcrumbTail(...inputs: readonly BreadcrumbInput[]): void {
  const segments = complete(inputs);
  const key = segments ? JSON.stringify(segments) : null;
  useEffect(() => {
    if (key === null) return;
    const owner = Symbol('breadcrumb');
    publish({ owner, segments: JSON.parse(key) as BreadcrumbSegment[] });
    return () => {
      if (current?.owner === owner) publish(null);
    };
  }, [key]);
}

export function useBreadcrumbTrail(): readonly BreadcrumbSegment[] | null {
  return useSyncExternalStore(
    subscribe,
    () => current?.segments ?? null,
    () => null,
  );
}
