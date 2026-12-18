import type { PluginClientContext, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback } from "react";
import { AgentHudErrorBoundary } from "./client/AgentHudErrorBoundary";
import { AgentHudView } from "./client/AgentHudView";
import { SummarySettingsScreen } from "./client/SummarySettings";
import { clientLogRpc } from "./shared/diagnostics";

function AgentsSidebarView(props: PluginSidebarViewProps) {
  const logRpc = useRpc(clientLogRpc);
  const reportError = useCallback(
    (error: Error, componentStack: string | null) => {
      const detail = [error.stack ?? error.message, componentStack ?? ""]
        .filter(Boolean)
        .join("\n")
        .slice(0, 4000);
      void logRpc({
        level: "error",
        message: `Sidebar render failed: ${error.message}`.slice(0, 500),
        ...(detail ? { detail } : {}),
      }).catch(() => {});
    },
    [logRpc],
  );
  return (
    <AgentHudErrorBoundary theme={props.theme} onError={reportError}>
      <AgentHudView {...props} />
    </AgentHudErrorBoundary>
  );
}

export default function contribute(client: PluginClientContext) {
  client.addSidebarView({
    id: "agents",
    title: "Agents",
    description:
      "Every top-level agent across connected hosts, with live summaries, guidance signals, and search.",
    Component: AgentsSidebarView,
  });
  client.addSettingsScreen({
    id: "settings",
    title: "Display & summaries",
    icon: "Sparkles",
    Component: SummarySettingsScreen,
  });
  return () => {};
}
