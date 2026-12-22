'use client';
import { useSyncExternalStore } from 'react';

/** Each plant's plan state for the month on screen, written by the Month plan and shown in the plant list. */
export type PlantTag = { text: string; tone?: 'ok' | 'warn' };
type Tags = Readonly<Record<number, PlantTag>>;

const NONE: Tags = {};
let tags: Tags = NONE;
const subs = new Set<() => void>();

export function setPlantTags(next: Tags): void { tags = next; subs.forEach((f) => f()); }
export function usePlantTags(): Tags {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => tags, () => NONE);
}
