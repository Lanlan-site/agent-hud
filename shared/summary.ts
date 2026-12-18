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
  }),
  output: z.object({
    summary: z.string(),
    cached: z.boolean(),
    /** Model's read on whether the agent is blocked waiting for human input. */
    needsGuidance: z.boolean(),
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
