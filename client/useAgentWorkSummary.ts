import { useRpc } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildSummaryDigest,
  fetchAgentHistory,
  type SummaryWorkspaceContext,
  type TimelineEntry,
} from "./activity";
import { agentSummaryClaimRpc, agentSummaryRpc } from "../shared/summary";

function hashString(value: string): string {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index);
  }
  return (hash >>> 0).toString(36);
}

const MIN_RUNNING_REFRESH_MS = 15000;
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

  const latestRef = useRef({ agent, workspace, entries, rpc, claimRpc });
  latestRef.current = { agent, workspace, entries, rpc, claimRpc };

  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const pendingRestedRef = useRef(false);
  const lastRequestAtRef = useRef(0);
  const lastStateKeyRef = useRef<string | null>(null);
  const lastRawStateRef = useRef<string | null>(null);
  const lastIdentityRef = useRef<string | null>(null);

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

  const runRequest = useCallback(async (force: boolean, justRested = false) => {
    if (inFlightRef.current) {
      pendingRef.current = true;
      if (justRested) pendingRestedRef.current = true;
      return;
    }
    const current = latestRef.current;
    if (current.entries === null || current.entries === undefined) return;
    const now = Date.now();
    if (
      !force &&
      lastRequestAtRef.current !== 0 &&
      now - lastRequestAtRef.current < MIN_RUNNING_REFRESH_MS
    ) {
      return;
    }

    const generation = generationRef.current;
    const active = isSessionActive(current.agent, now);
    const cacheKey = `${current.agent.hostId}:${current.agent.id}`;
    const state = `${current.agent.status}:${current.agent.attentionReason ?? ""}`;
    inFlightRef.current = true;
    lastRequestAtRef.current = now;
    try {
      const claim = await current.claimRpc({
        cacheKey,
        state,
        active,
        justRested: justRested && active,
      });
      if (generation !== generationRef.current || !mountedRef.current) return;
      const claimedSummary = claim.summary.trim();
      if (claimedSummary.length > 0 || !claim.refreshing) {
        applyResult(claim.summary, claim.needsGuidance === true);
      }
      if (!claim.leaseToken) return;

      // This client won the short refresh lease; only one client builds the digest
      // and requests a model call for this agent at a time.
      const history = await fetchAgentHistory(current.agent.hostId, current.agent.id);
      if (generation !== generationRef.current || !mountedRef.current) return;
      const digest = buildSummaryDigest(
        current.agent,
        current.workspace,
        history ?? current.entries,
      );
      const result = await current.rpc({
        cacheKey,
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
        if (mountedRef.current) {
          lastRequestAtRef.current = 0;
          void runRequest(true, nextJustRested);
        }
      }
    }
  }, [applyResult]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const identityKey = `${agent.hostId}:${agent.id}`;
  const rawState = `${agent.status}:${agent.attentionReason ?? ""}`;
  const activeNow = isSessionActive(agent, Date.now());
  const stateKey = `${rawState}:${activeNow ? "active" : "resting"}`;
  useEffect(() => {
    if (entries === null || entries === undefined) return;
    const identityChanged = lastIdentityRef.current !== identityKey;
    const stateChanged = lastStateKeyRef.current !== stateKey;
    const previousRawState = lastRawStateRef.current;
    const previousStatus = previousRawState?.split(":")[0] ?? null;
    const justRested =
      !identityChanged &&
      previousRawState !== null &&
      previousRawState !== rawState &&
      (previousStatus === "running" || previousStatus === "initializing") &&
      agent.status !== "running" &&
      agent.status !== "initializing";
    if (identityChanged) {
      generationRef.current += 1;
      setSummary(null);
      setNeedsGuidance(false);
      setFallback(false);
      lastRequestAtRef.current = 0;
      pendingRestedRef.current = false;
    }
    lastIdentityRef.current = identityKey;
    lastRawStateRef.current = rawState;
    lastStateKeyRef.current = stateKey;
    void runRequest(identityChanged || stateChanged, justRested);
  }, [identityKey, rawState, stateKey, entries, runRequest]);

  const polling = activeNow;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => {
      void runRequest(false);
    }, 15000);
    return () => clearInterval(timer);
  }, [polling, runRequest]);

  return { summary, fallback, needsGuidance };
}
