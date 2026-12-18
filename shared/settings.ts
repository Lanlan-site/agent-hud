import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Host-scoped summary settings. Empty provider/model means "automatic": use
 *  the best available Paseo provider (honoring Paseo's metadataGeneration
 *  configuration when set). AGENT_HUD_MODEL (or legacy WORKTREE_OVERVIEW_MODEL) still works as a
 *  OpenCode fallback when nothing is saved here.
 *
 *  The throttle and daily cap are cost guards: at most one model call per
 *  agent every minRefreshSeconds (when a summary already exists), and at most
 *  dailyCallLimit model attempts per UTC day across the host. Zero disables
 *  the corresponding guard. */
export const summarySettings = defineSettings({
  id: "summary",
  scope: "host",
  version: 1,
  schema: z.object({
    provider: z.string().trim().max(64).default(""),
    model: z.string().trim().max(200).default(""),
    minRefreshSeconds: z.number().int().min(0).max(86400).default(300),
    dailyCallLimit: z.number().int().min(0).max(100000).default(200),
  }),
});

export const DISPLAY_TEXT_SIZES = ["small", "medium", "large"] as const;
export type DisplayTextSize = (typeof DISPLAY_TEXT_SIZES)[number];

/** Device-scoped display preferences for the Agents sidebar. */
export const displaySettings = defineSettings({
  id: "display",
  scope: "device",
  version: 1,
  schema: z.object({
    textSize: z.enum(DISPLAY_TEXT_SIZES).default("medium"),
  }),
});
