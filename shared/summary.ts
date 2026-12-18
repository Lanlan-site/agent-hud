import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const agentSummaryRpc = defineRpc({
  name: "agent-summary.update",
  input: z.object({
    cacheKey: z.string().min(1).max(200),
    fingerprint: z.string().min(1).max(200),
    context: z.string().min(1).max(12000),
    /** False requests a cached-only read: never spend a model call. */
    refresh: z.boolean().default(true),
    /** Current agent state, e.g. "running" or "idle:permission". */
    state: z.string().trim().max(64).default(""),
    /** True when the client just observed this agent transition from active to resting. */
    justRested: z.boolean().default(false),
    /** Short-lived claim from agent-summary.claim allowing this client to refresh the row. */
    leaseToken: z.string().min(1).max(120).optional(),
  }),
  output: z.object({
    summary: z.string(),
    cached: z.boolean(),
    /** Model's read on whether the agent is blocked waiting for human input. */
    needsGuidance: z.boolean(),
  }),
});

export const agentSummaryClaimRpc = defineRpc({
  name: "agent-summary.claim",
  input: z.object({
    cacheKey: z.string().min(1).max(200),
    state: z.string().trim().max(64).default(""),
    active: z.boolean().default(false),
    justRested: z.boolean().default(false),
  }),
  output: z.object({
    summary: z.string(),
    cached: z.boolean(),
    needsGuidance: z.boolean(),
    /** Present only for the one client chosen to build a fresh digest and refresh this row. */
    leaseToken: z.string().nullable(),
    /** Another client currently holds the refresh lease; poll again shortly to pick up the result. */
    refreshing: z.boolean(),
  }),
});

export const agentSummaryInfoRpc = defineRpc({
  name: "agent-summary.info",
  input: z.object({}),
  output: z.object({
    model: z.string(),
    modelLabel: z.string().default(""),
    usage: z.object({
      day: z.string(),
      calls: z.number().int().nonnegative(),
      failures: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative(),
      minRefreshSeconds: z.number().int().nonnegative(),
      byProvider: z.record(z.string(), z.number().int().nonnegative()),
    }),
  }),
});
