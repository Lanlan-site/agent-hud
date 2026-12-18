import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveModelIcon, resolveProjectIcon } from "./server/project";
import {
  claimAgentSummary,
  getSummaryModel,
  getSummaryModelLabel,
  getSummaryUsage,
  setSummarySettings,
  updateAgentSummary,
} from "./server/summary";
import { clientLogRpc } from "./shared/diagnostics";
import { modelIconRpc } from "./shared/model";
import { projectIconRpc } from "./shared/project";
import { summarySettings } from "./shared/settings";
import {
  agentSummaryClaimRpc,
  agentSummaryInfoRpc,
  agentSummaryRpc,
} from "./shared/summary";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(summarySettings);
  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status === "ready") setSummarySettings(state.values);
  };
  void settings.read().then(apply).catch(() => {});
  const stopSettings = settings.subscribe((state) => apply(state));

  server.handle(agentSummaryRpc, (input, context) =>
    updateAgentSummary(input, context.paseo),
  );
  server.handle(agentSummaryClaimRpc, (input) => claimAgentSummary(input));
  server.handle(agentSummaryInfoRpc, async (_input, context) => ({
    model: getSummaryModel(),
    modelLabel: await getSummaryModelLabel(context.paseo),
    usage: await getSummaryUsage(),
  }));
  server.handle(projectIconRpc, resolveProjectIcon);
  server.handle(modelIconRpc, resolveModelIcon);
  server.handle(clientLogRpc, (input) => {
    const line = input.detail
      ? `[agent-hud][client] ${input.message} — ${input.detail}`
      : `[agent-hud][client] ${input.message}`;
    if (input.level === "warn") console.warn(line);
    else console.error(line);
    return { ok: true };
  });
  return () => {
    stopSettings();
  };
}
