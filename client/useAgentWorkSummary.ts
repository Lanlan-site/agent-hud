import { useRpc } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  buildSummaryDigest,
  fetchAgentHistory,
  type SummaryWorkspaceContext,
  type TimelineEntry,
} from "./activity";
import { agentSummaryClaimRpc, agentSummaryRpc } from "../shared/summary";
import {
  getSummaryUpdate,
  getSummaryUpdateRevision,
  subscribeSummaryUpdates,
} from "./summaryEvents";
import {
  getSummaryModelChangeVersion,
  subscribeSummaryModelChange,
} from "./summaryModelEvents";

function hashString(value: string): string {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index);
  }
  return (hash >>> 0).toString(36);
}

// Only sessions that are running, initializing, or saw activity this recently
// may trigger a model call. Dormant/closed sessions stay on their cached
// summary (or the local raw fallback) until activity resumes.
const RECENT_ACTIVITY_MS = 10 * 60_000;

function isSessionActive(agent: PluginAgentSnapshot, now: number): boolean {
  if (agent.status === "running" || agent.status === "initializing") return true;
  const lastActivity = Date.parse(agent.lastActivityAt);
  return Number.isFinite(lastActivity) && now - lastActivity <= RECENT_ACTIVITY_MS;
}

export interface AgentWorkSummaryState {
  summary: string | null;
  fallback: boolean;
  needsGuidance: boolean;
}

export function useAgentWorkSummary(
  agent: PluginAgentSnapshot,
  workspace: SummaryWorkspaceContext | null,
  entries: readonly TimelineEntry[] | null | undefined,
): AgentWorkSummaryState {
  const rpc = useRpc(agentSummaryRpc);
  const claimRpc = useRpc(agentSummaryClaimRpc);
  const [summary, setSummary] = useState<string | null>(null);
  const [fallback, setFallback] = useState(false);
  const [needsGuidance, setNeedsGuidance] = useState(false);

  const cacheKey = `${agent.hostId}:${agent.id}`;
  const getSummaryEvent = useCallback(() => getSummaryUpdate(cacheKey), [cacheKey]);
  const summaryEvent = useSyncExternalStore(
    subscribeSummaryUpdates,
    getSummaryEvent,
    getSummaryEvent,
  );
  const modelVersion = useSyncExternalStore(
    subscribeSummaryModelChange,
    getSummaryModelChangeVersion,
    getSummaryModelChangeVersion,
  );

  const latestRef = useRef({ agent, workspace, entries, rpc, claimRpc });
  latestRef.current = { agent, workspace, entries, rpc, claimRpc };

  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const pendingRestedRef = useRef(false);
  const lastIdentityRef = useRef<string | null>(null);
  const lastRawStateRef = useRef<string | null>(null);
  const lastModelVersionRef = useRef<number | null>(null);
  const lastAppliedEventRef = useRef<{ cacheKey: string; revision: number } | null>(null);

  const applyResult = useCallback(
    (rawSummary: string, needsGuidance: boolean) => {
      const next = rawSummary.trim();
      if (next.length > 0) {
        setSummary(next);
        setNeedsGuidance(needsGuidance === true);
        setFallback(false);
      } else {
        setNeedsGuidance(false);
        setFallback(true);
      }
    },
    [],
  );

  const runRequest = useCallback(
    async (justRested = false) => {
      if (inFlightRef.current) {
        pendingRef.current = true;
        if (justRested) pendingRestedRef.current = true;
        return;
      }
      const current = latestRef.current;
      if (current.entries === undefined) return;

      const generation = generationRef.current;
      const now = Date.now();
      const active = isSessionActive(current.agent, now);
      const currentCacheKey = `${current.agent.hostId}:${current.agent.id}`;
      const state = `${current.agent.status}:${current.agent.attentionReason ?? ""}`;
      const eventRevisionAtStart = getSummaryUpdateRevision(currentCacheKey);
      inFlightRef.current = true;
      try {
        const claim = await current.claimRpc({
          cacheKey: currentCacheKey,
          state,
          active,
          justRested: justRested && active,
          activityAt: current.agent.lastActivityAt,
        });
        if (generation !== generationRef.current || !mountedRef.current) return;
        // If a newer host-pushed update arrived while this claim was in flight,
        // keep that result instead of overwriting it with an older cached read.
        if (getSummaryUpdateRevision(currentCacheKey) === eventRevisionAtStart) {
          const claimedSummary = claim.summary.trim();
          if (claimedSummary.length > 0 || !claim.refreshing) {
            applyResult(claim.summary, claim.needsGuidance === true);
          }
        }
        if (!claim.leaseToken) return;

        // This client won the short refresh lease; only one client builds the digest
        // and requests a model call for this agent at a time. Other clients receive
        // the result over the host event subscription.
        const history = await fetchAgentHistory(current.agent.hostId, current.agent.id);
        if (generation !== generationRef.current || !mountedRef.current) return;
        const digest = buildSummaryDigest(
          current.agent,
          current.workspace,
          history ?? current.entries ?? null,
        );
        const result = await current.rpc({
          cacheKey: currentCacheKey,
          fingerprint: `v3:${current.agent.status}:${
            current.agent.attentionReason ?? ""
          }:${hashString(digest)}`,
          context: digest,
          refresh: true,
          state,
          justRested: justRested && active,
          leaseToken: claim.leaseToken,
        });
        if (generation !== generationRef.current || !mountedRef.current) return;
        applyResult(result.summary, result.needsGuidance === true);
      } catch {
        if (generation === generationRef.current && mountedRef.current) setFallback(true);
      } finally {
        inFlightRef.current = false;
        if (pendingRef.current) {
          pendingRef.current = false;
          const nextJustRested = pendingRestedRef.current;
          pendingRestedRef.current = false;
          if (mountedRef.current) void runRequest(nextJustRested);
        }
      }
    },
    [applyResult],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const identityKey = `${agent.hostId}:${agent.id}`;
  const rawState = `${agent.status}:${agent.attentionReason ?? ""}`;
  const entriesReady = entries !== undefined;
  useEffect(() => {
    if (!entriesReady) return;
    const identityChanged = lastIdentityRef.current !== identityKey;
    const stateChanged =
      !identityChanged && lastRawStateRef.current !== null && lastRawStateRef.current !== rawState;
    const modelChanged =
      !identityChanged &&
      lastModelVersionRef.current !== null &&
      lastModelVersionRef.current !== modelVersion;
    const previousRawState = lastRawStateRef.current;
    const previousStatus = previousRawState?.split(":")[0] ?? null;
    const justRested =
      stateChanged &&
      previousStatus !== null &&
      (previousStatus === "running" || previousStatus === "initializing") &&
      agent.status !== "running" &&
      agent.status !== "initializing";
    if (identityChanged) {
      generationRef.current += 1;
      setSummary(null);
      setNeedsGuidance(false);
      setFallback(false);
      pendingRestedRef.current = false;
    }
    lastIdentityRef.current = identityKey;
    lastRawStateRef.current = rawState;
    lastModelVersionRef.current = modelVersion;
    if (identityChanged || stateChanged || modelChanged) {
      void runRequest(justRested);
    }
  }, [identityKey, rawState, entriesReady, modelVersion, agent.status, runRequest]);

  useEffect(() => {
    if (!summaryEvent) return;
    const previous = lastAppliedEventRef.current;
    if (
      previous &&
      previous.cacheKey === cacheKey &&
      previous.revision >= summaryEvent.revision
    ) {
      return;
    }
    lastAppliedEventRef.current = { cacheKey, revision: summaryEvent.revision };
    applyResult(summaryEvent.summary, summaryEvent.needsGuidance);
  }, [cacheKey, summaryEvent, applyResult]);

  return { summary, fallback, needsGuidance };
}
