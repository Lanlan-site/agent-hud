import { useSubscription } from "@getpaseo/plugin/client";
import type { SubscriptionEvent } from "@getpaseo/plugin";
import { agentSummaryEventsSubscription } from "../shared/summary";
import { notifySummaryModelChanged } from "./summaryModelEvents";

type SummaryEvent = SubscriptionEvent<typeof agentSummaryEventsSubscription>;

export interface SummaryUpdate {
  summary: string;
  needsGuidance: boolean;
  updatedAt: string;
  revision: number;
}

const EMPTY_INPUT = {};
let revision = 0;
const updates = new Map<string, SummaryUpdate>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** Shared across every row in this client bundle. */
export function subscribeSummaryUpdates(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSummaryUpdate(cacheKey: string): SummaryUpdate | null {
  return updates.get(cacheKey) ?? null;
}

export function getSummaryUpdateRevision(cacheKey: string): number {
  return updates.get(cacheKey)?.revision ?? 0;
}

function applySummaryEvent(event: SummaryEvent): void {
  if (event.type === "settings") {
    notifySummaryModelChanged();
    return;
  }
  revision += 1;
  updates.set(event.cacheKey, {
    summary: event.summary,
    needsGuidance: event.needsGuidance,
    updatedAt: event.updatedAt,
    revision,
  });
  emit();
}

/** One host subscription for the whole sidebar; individual rows listen to the local store. */
export function useSummaryEvents(): void {
  useSubscription(agentSummaryEventsSubscription, EMPTY_INPUT, applySummaryEvent);
}
