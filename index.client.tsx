import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SummarySettingsScreen } from "./client/SummarySettings";
import { AgentHudView } from "./client/AgentHudView";

export default function contribute(client: PluginClientContext) {
  client.addSidebarView({
    id: "agents",
    title: "Agents",
    description: "Every top-level agent across connected hosts, with live summaries, guidance signals, and search.",
    Component: AgentHudView,
  });
  client.addSettingsScreen({
    id: "settings",
    title: "Display & summaries",
    icon: "Sparkles",
    Component: SummarySettingsScreen,
  });
  return () => {};
}
