import {
  getPaseoClient,
  useAgent,
  useAgents,
  useHosts,
  useRpc,
  useSettings,
  useWorkspace,
  type AgentRef,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import * as PluginUi from "@getpaseo/plugin/client/ui";
import { Icon, ProviderIcon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Image,
  Pressable,
  Text,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";
import {
  describeAgentStatus,
  fetchAgentTimeline,
  hasPendingUserQuestion,
  sanitizeDisplayText,
  summarizeAgentActivity,
} from "./activity";
import { useAgentWorkSummary } from "./useAgentWorkSummary";
import { useModelIcon } from "./useModelIcon";
import { useProjectIdentity } from "./useProjectIdentity";
import { resolveModelFamily } from "../shared/model";
import { pinsSettings } from "../shared/pins";
import { displaySettings, type DisplayTextSize } from "../shared/settings";
import { clientLogRpc } from "../shared/diagnostics";
import { agentSummaryInfoRpc } from "../shared/summary";
import {
  getSummaryModelChangeVersion,
  subscribeSummaryModelChange,
} from "./summaryModelEvents";
import { useSummaryEvents } from "./summaryEvents";
import {
  matchesSearchText,
  tokenizeQuery,
  useTranscriptSearch,
  type TranscriptMatch,
} from "./search";

type Theme = PluginSidebarViewProps["theme"];
type Navigation = PluginSidebarViewProps["navigation"];

interface SidebarMetrics {
  summaryFontSize: number;
  summaryLineHeight: number;
  metaFontSize: number;
  metaLineHeight: number;
  metaMarginTop: number;
  headerFontSize: number;
  headerLineHeight: number;
  subFontSize: number;
  subLineHeight: number;
  faviconSize: number;
  modelSize: number;
  iconGap: number;
  iconTopOffset: number;
  starFontSize: number;
}

// Each size nudges the favicon down to align with the visual top of the text
// (line boxes include ~2-3px of leading above the glyphs), and keeps the icon
// stack ending at the second text line:
//   iconTopOffset + faviconSize + iconGap + modelSize
//     ≈ 2 * summaryLineHeight (wrapped) or summaryLine + meta line (1-line).
const SIDEBAR_METRICS: Record<DisplayTextSize, SidebarMetrics> = {
  small: {
    summaryFontSize: 11,
    summaryLineHeight: 15,
    metaFontSize: 9,
    metaLineHeight: 13,
    metaMarginTop: 1,
    headerFontSize: 10,
    headerLineHeight: 14,
    subFontSize: 9,
    subLineHeight: 13,
    faviconSize: 15,
    modelSize: 11,
    iconGap: 2,
    iconTopOffset: 2,
    starFontSize: 15,
  },
  medium: {
    summaryFontSize: 12,
    summaryLineHeight: 16,
    metaFontSize: 10,
    metaLineHeight: 14,
    metaMarginTop: 1,
    headerFontSize: 11,
    headerLineHeight: 15,
    subFontSize: 10,
    subLineHeight: 14,
    faviconSize: 16,
    modelSize: 12,
    iconGap: 2,
    iconTopOffset: 2,
    starFontSize: 16,
  },
  large: {
    summaryFontSize: 14,
    summaryLineHeight: 19,
    metaFontSize: 11,
    metaLineHeight: 16,
    metaMarginTop: 1,
    headerFontSize: 12,
    headerLineHeight: 17,
    subFontSize: 11,
    subLineHeight: 16,
    faviconSize: 18,
    modelSize: 14,
    iconGap: 3,
    iconTopOffset: 3,
    starFontSize: 18,
  },
};

const SEARCH_HIGHLIGHT_BACKGROUND = "rgba(127, 134, 191, 0.24)";
const EMPTY_SEARCH_TOKENS: readonly string[] = [];
// Cap highlighted ranges so a very short/common query can't produce a huge tree of
// nested Text spans on native.
const MAX_HIGHLIGHT_RANGES = 32;

function highlightText(
  rawText: string,
  tokens: readonly string[],
): Array<{ text: string; match: boolean }> {
  const text = sanitizeDisplayText(rawText);
  if (!text || tokens.length === 0) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const token of tokens) {
    if (!token) continue;
    let cursor = 0;
    while (cursor <= lower.length && ranges.length < MAX_HIGHLIGHT_RANGES) {
      const index = lower.indexOf(token, cursor);
      if (index < 0) break;
      ranges.push([index, index + token.length]);
      cursor = index + token.length;
    }
    if (ranges.length >= MAX_HIGHLIGHT_RANGES) break;
  }
  if (ranges.length === 0) return [{ text, match: false }];
  ranges.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([range[0], range[1]]);
    }
  }
  const parts: Array<{ text: string; match: boolean }> = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false });
    parts.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}

function highlightedChildren(
  text: string,
  tokens: readonly string[],
  highlightStyle: StyleProp<TextStyle>,
): ReactNode[] {
  return highlightText(text, tokens).map((part, index) =>
    part.match ? (
      <Text key={index} style={highlightStyle}>
        {part.text}
      </Text>
    ) : (
      <Text key={index}>{part.text}</Text>
    ),
  );
}

function transcriptRoleLabel(role: TranscriptMatch["role"]): string {
  if (role === "user") return "You";
  if (role === "assistant") return "Agent";
  if (role === "tool") return "Tool";
  return "Error";
}

// Paseo 0.21+ exports ProjectIcon, which renders the project's configured icon
// (automatic repo favicon discovery or the custom icon from project settings).
// On older apps the export is absent; we keep a local fallback for those hosts.
const HostProjectIcon = (PluginUi as { ProjectIcon?: typeof PluginUi.ProjectIcon }).ProjectIcon;
const hasHostProjectIcon = typeof HostProjectIcon === "function";

function agentWeight(agent: PluginAgentSnapshot, needsGuidance: boolean): number {
  if (needsGuidance) return 0;
  if (agent.attentionReason === "permission") return 1;
  if (agent.status === "running" || agent.status === "initializing") return 2;
  if (agent.status === "error" || agent.attentionReason === "error") return 3;
  return 4;
}

function activityBucket(iso: string, now: number): number {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return 8;
  const age = Math.max(0, now - timestamp);
  const minute = 60_000;
  if (age < minute) return 0;
  if (age < 5 * minute) return 1;
  if (age < 15 * minute) return 2;
  if (age < 60 * minute) return 3;
  if (age < 6 * 60 * minute) return 4;
  if (age < 24 * 60 * minute) return 5;
  if (age < 3 * 24 * 60 * minute) return 6;
  return 7;
}

function agentOrder(
  left: PluginAgentSnapshot,
  right: PluginAgentSnapshot,
  now: number,
  guidanceKeys?: Readonly<Record<string, boolean>>,
): number {
  const weight =
    agentWeight(left, guidanceKeys?.[left.ref.key] === true) -
    agentWeight(right, guidanceKeys?.[right.ref.key] === true);
  if (weight !== 0) return weight;
  const bucket =
    activityBucket(left.lastActivityAt, now) - activityBucket(right.lastActivityAt, now);
  if (bucket !== 0) return bucket;
  return left.ref.key.localeCompare(right.ref.key);
}

function basename(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function colorLuminance(value: string): number {
  const match = value.trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
  if (!match) return 0.5;
  let hex = match[1] ?? "";
  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((part) => `${part}${part}`)
      .join("");
  }
  const channel = (offset: number) => {
    const raw = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function guidanceDotColor(theme: Theme): string {
  return colorLuminance(theme.colors.surface0) < 0.5 ? "#a3aae0" : "#7b82c4";
}

function relativeTime(iso: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function AgentRow({
  agentRef,
  active,
  hostLabel,
  navigation,
  theme,
  dimmed = false,
  pinned,
  canPin,
  onTogglePin,
  onGuidanceChange,
  onSearchData,
  hidden = false,
  searchTokens,
  transcriptMatch,
  metrics,
}: {
  agentRef: AgentRef;
  active: boolean;
  hostLabel: string;
  navigation: Navigation;
  theme: Theme;
  dimmed?: boolean;
  pinned: boolean;
  canPin: boolean;
  onTogglePin: () => void;
  onGuidanceChange: (key: string, flagged: boolean) => void;
  onSearchData: (key: string, info: { summary: string; searchText: string }) => void;
  hidden?: boolean;
  searchTokens: readonly string[];
  transcriptMatch: TranscriptMatch | null;
  metrics: SidebarMetrics;
}) {
  const agent = useAgent(agentRef);
  if (!agent) return null;
  return (
    <AgentRowBody
      agent={agent}
      active={active}
      hostLabel={hostLabel}
      navigation={navigation}
      theme={theme}
      dimmed={dimmed}
      pinned={pinned}
      canPin={canPin}
      onTogglePin={onTogglePin}
      onGuidanceChange={onGuidanceChange}
      onSearchData={onSearchData}
      hidden={hidden}
      searchTokens={searchTokens}
      transcriptMatch={transcriptMatch}
      metrics={metrics}
    />
  );
}

function AgentRowBody({
  agent,
  active,
  hostLabel,
  navigation,
  theme,
  dimmed,
  pinned,
  canPin,
  onTogglePin,
  onGuidanceChange,
  onSearchData,
  hidden,
  searchTokens,
  transcriptMatch,
  metrics,
}: {
  agent: PluginAgentSnapshot;
  active: boolean;
  hostLabel: string;
  navigation: Navigation;
  theme: Theme;
  dimmed: boolean;
  pinned: boolean;
  canPin: boolean;
  onTogglePin: () => void;
  onGuidanceChange: (key: string, flagged: boolean) => void;
  onSearchData: (key: string, info: { summary: string; searchText: string }) => void;
  hidden: boolean;
  searchTokens: readonly string[];
  transcriptMatch: TranscriptMatch | null;
  metrics: SidebarMetrics;
}) {
  const workspace = useWorkspace(agent.workspace, (snapshot) => ({
    title: snapshot.title ?? snapshot.name,
    branch: snapshot.branch,
    project: snapshot.projectDisplayName,
    projectId: snapshot.projectId,
    projectRef: snapshot.project ?? null,
    projectRootPath: snapshot.projectRootPath,
  }));
  const project = useProjectIdentity(
    agent.hostId,
    workspace
      ? {
          displayName: workspace.project,
          rootPath: workspace.projectRootPath,
          projectId: workspace.projectId,
        }
      : null,
    !hasHostProjectIcon,
  );
  const { family, hostProvider } = resolveModelFamily(agent.provider, agent.model);
  const familyProvider = family?.paseoProvider ?? null;
  const showUnderlying =
    family !== null && (familyProvider === null || familyProvider !== hostProvider);
  const modelImage = useModelIcon(
    showUnderlying && family && !familyProvider ? family.key : null,
  );
  const polling = agent.status === "running" || agent.status === "initializing";
  const closed = agent.status === "closed";
  const activity = useQuery({
    queryKey: ["agent-hud", "activity", agent.hostId, agent.id, agent.status],
    queryFn: () => fetchAgentTimeline(agent.hostId, agent.id, 36),
    enabled: true,
    staleTime: closed ? 60_000 : 30_000,
    retry: false,
  });
  const activityRefetchRef = useRef(activity.refetch);
  activityRefetchRef.current = activity.refetch;
  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const releaseRef: { current: (() => void) | null } = { current: null };
    const scheduleRefetch = (delayMs: number) => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!cancelled) void activityRefetchRef.current().catch(() => {});
      }, delayMs);
    };
    try {
      const handle = getPaseoClient(agent.hostId)
        .agents.ref(agent.id)
        .timeline.subscribe((event) => {
          const streamEvent = event.event;
          switch (streamEvent.type) {
            case "timeline": {
              const item = streamEvent.item;
              // Assistant/reasoning chunks arrive continuously while streaming;
              // wait for turn completion or another meaningful timeline item.
              if (item.type === "assistant_message" || item.type === "reasoning") return;
              scheduleRefetch(250);
              return;
            }
            case "turn_started":
            case "turn_completed":
            case "turn_failed":
            case "turn_canceled":
            case "permission_requested":
            case "permission_resolved":
            case "subscription_restored":
            case "replacement":
            case "rewind":
              scheduleRefetch(150);
              return;
            default:
              return;
          }
        });
      releaseRef.current = () => {
        void handle.release().catch(() => {});
      };
      // Close the gap between the initial query and subscription establishment,
      // then let live events drive further refreshes.
      void handle.ready.then(
        () => {
          if (!cancelled) scheduleRefetch(0);
        },
        () => {},
      );
    } catch {
      // Best effort; the initial timeline query still supplies the row data.
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      releaseRef.current?.();
    };
  }, [agent.hostId, agent.id, polling]);
  const workSummary = useAgentWorkSummary(agent, workspace, activity.data);
  const detailSummary = summarizeAgentActivity(agent, activity.data);
  const awaitingUserQuestion = hasPendingUserQuestion(activity.data);
  const summary = workSummary.summary ?? detailSummary;
  const showRawMarker = workSummary.summary === null && workSummary.fallback;
  const showGuidance =
    (workSummary.needsGuidance || awaitingUserQuestion) &&
    !closed &&
    (!polling || awaitingUserQuestion);
  const guidanceDot = showGuidance ? guidanceDotColor(theme) : null;
  const guidanceRing = active ? theme.colors.surface2 : theme.colors.surface0;
  const searchAccent = guidanceDotColor(theme);
  const highlightSummaryStyle: StyleProp<TextStyle> = {
    backgroundColor: SEARCH_HIGHLIGHT_BACKGROUND,
    fontWeight: "700",
  };
  const highlightMetaStyle: StyleProp<TextStyle> = {
    backgroundColor: SEARCH_HIGHLIGHT_BACKGROUND,
    color: theme.colors.foreground,
    fontWeight: "700",
  };
  const guidanceBadgeOuter = Math.max(9, Math.round(metrics.faviconSize * 0.625));
  const guidanceBadgeInner = guidanceBadgeOuter - 4;
  const guidanceBadgeOffset = -Math.round(guidanceBadgeOuter * 0.3);
  const initialFontSize = Math.max(8, Math.round(metrics.faviconSize * 0.625));
  const dualHostIconSize = Math.max(8, metrics.modelSize - 3);
  const familyLetterFontSize = Math.max(7, Math.round(metrics.modelSize * 0.67));
  useEffect(() => {
    onGuidanceChange(agent.ref.key, showGuidance);
  }, [onGuidanceChange, agent.ref.key, showGuidance]);
  const status = describeAgentStatus(agent, theme.colors);
  const name = agent.title ?? agent.provider;
  const workspaceTitle = workspace?.branch ?? basename(agent.cwd);
  const context = [workspaceTitle, hostLabel].filter(Boolean).join(" · ");
  const when = relativeTime(agent.lastActivityAt);
  const searchText = [
    agent.title ?? "",
    agent.provider,
    agent.model ?? "",
    project.name,
    workspaceTitle,
    hostLabel,
    status.label,
    summary,
  ]
    .filter((value) => value.length > 0)
    .join(" ")
    .toLowerCase();
  useEffect(() => {
    onSearchData(agent.ref.key, { summary, searchText });
  }, [onSearchData, agent.ref.key, summary, searchText]);
  const emphasized = status.label.length > 0;
  const projectInitial = project.name.slice(0, 1).toUpperCase() || "?";
  const singleIconProvider = family?.paseoProvider ?? hostProvider;
  const singleIconColor =
    hostProvider === "opencode"
      ? theme.colors.foregroundMuted
      : emphasized
        ? family?.key === "claude"
          ? family.color
          : status.color
        : theme.colors.foregroundMuted;

  return (
    <View
      style={{
        paddingHorizontal: 12,
        paddingVertical: 7,
        minHeight: 28,
        backgroundColor: active ? theme.colors.surface2 : "transparent",
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 4,
        opacity: dimmed ? 0.72 : 1,
        display: hidden ? "none" : "flex",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${project.name}: ${name}, ${
          status.label || agent.status
        }, ${showGuidance ? "Needs guidance, " : ""}${summary}. Open agent`}
        onPress={() => navigation.openAgent(agent.ref)}
        style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 7 }}
      >
        <View
          style={{
            width: metrics.faviconSize,
            alignItems: "center",
            gap: metrics.iconGap,
            marginTop: metrics.iconTopOffset,
          }}
        >
          <View style={{ width: metrics.faviconSize, height: metrics.faviconSize }}>
            {HostProjectIcon && workspace?.projectRef ? (
              <HostProjectIcon project={workspace.projectRef} size={metrics.faviconSize} />
            ) : project.icon ? (
              <Image
                source={{ uri: project.icon }}
                style={{
                  width: metrics.faviconSize,
                  height: metrics.faviconSize,
                  borderRadius: 4,
                }}
                resizeMode="cover"
              />
            ) : (
              <View
                style={{
                  width: metrics.faviconSize,
                  height: metrics.faviconSize,
                  borderRadius: 4,
                  backgroundColor: theme.colors.surface2,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    color: theme.colors.accent,
                    fontSize: initialFontSize,
                    lineHeight: initialFontSize + 2,
                    fontWeight: "700",
                  }}
                >
                  {projectInitial}
                </Text>
              </View>
            )}
            {showGuidance ? (
              <View
                style={{
                  position: "absolute",
                  top: guidanceBadgeOffset,
                  right: guidanceBadgeOffset,
                  width: guidanceBadgeOuter,
                  height: guidanceBadgeOuter,
                  borderRadius: guidanceBadgeOuter / 2,
                  zIndex: 2,
                  backgroundColor: guidanceRing,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <View
                  style={{
                    width: guidanceBadgeInner,
                    height: guidanceBadgeInner,
                    borderRadius: guidanceBadgeInner / 2,
                    backgroundColor: guidanceDot ?? theme.colors.accent,
                  }}
                />
              </View>
            ) : null}
          </View>
          <View
            style={{
              width: metrics.faviconSize,
              height: metrics.modelSize,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {showUnderlying && family ? (
              <>
                <View style={{ position: "absolute", left: 0, top: 2, zIndex: 0 }}>
                  <ProviderIcon
                    provider={hostProvider}
                    hostId={agent.hostId}
                    size={dualHostIconSize}
                    color={theme.colors.foregroundMuted}
                  />
                </View>
                <View style={{ position: "absolute", right: 0, top: 0, zIndex: 1 }}>
                  {familyProvider ? (
                    <ProviderIcon
                      provider={familyProvider}
                      hostId={agent.hostId}
                      size={metrics.modelSize}
                      color={emphasized ? family.color : theme.colors.foregroundMuted}
                    />
                  ) : modelImage ? (
                    <Image
                      source={{ uri: modelImage }}
                      style={{
                        width: metrics.modelSize,
                        height: metrics.modelSize,
                        borderRadius: 3,
                      }}
                      resizeMode="cover"
                    />
                  ) : (
                    <View
                      style={{
                        width: metrics.modelSize,
                        height: metrics.modelSize,
                        borderRadius: 3,
                        backgroundColor: family.color,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Text
                        style={{
                          color: "#ffffff",
                          fontSize: familyLetterFontSize,
                          lineHeight: familyLetterFontSize + 2,
                          fontWeight: "700",
                        }}
                      >
                        {family.label.slice(0, 1)}
                      </Text>
                    </View>
                  )}
                </View>
              </>
            ) : (
              <ProviderIcon
                provider={singleIconProvider}
                hostId={agent.hostId}
                size={metrics.modelSize}
                color={singleIconColor}
              />
            )}
          </View>
        </View>
        <View style={{ flex: 1 }}>
          <Text
            numberOfLines={2}
            style={{
              color: theme.colors.foreground,
              fontSize: metrics.summaryFontSize,
              lineHeight: metrics.summaryLineHeight,
              fontWeight: emphasized ? "600" : "400",
            }}
          >
            {highlightedChildren(summary, searchTokens, highlightSummaryStyle)}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              marginTop: metrics.metaMarginTop,
              color: theme.colors.foregroundMuted,
              fontSize: metrics.metaFontSize,
              lineHeight: metrics.metaLineHeight,
            }}
          >
            {status.label ? (
              <Text style={{ color: status.color, fontWeight: "600" }}>
                {status.label} ·{" "}
              </Text>
            ) : null}
            {highlightedChildren(context, searchTokens, highlightMetaStyle)}
            {when ? highlightedChildren(` · ${when}`, searchTokens, highlightMetaStyle) : null}
            {showRawMarker ? (
              <Text style={{ color: theme.colors.statusWarning }}> · raw</Text>
            ) : null}
          </Text>
          {transcriptMatch ? (
            <View
              style={{
                marginTop: 3,
                paddingLeft: 6,
                borderLeftWidth: 2,
                borderLeftColor: searchAccent,
              }}
            >
              <Text
                numberOfLines={2}
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: metrics.metaFontSize,
                  lineHeight: metrics.metaLineHeight,
                }}
              >
                <Text style={{ color: searchAccent, fontWeight: "700" }}>
                  {transcriptRoleLabel(transcriptMatch.role)}:{" "}
                </Text>
                {highlightedChildren(transcriptMatch.snippet, searchTokens, highlightMetaStyle)}
              </Text>
            </View>
          ) : null}
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={pinned ? `Unpin ${name}` : `Pin ${name}`}
        accessibilityState={{ selected: pinned, disabled: !canPin }}
        onPress={onTogglePin}
        hitSlop={8}
        style={{
          width: 24,
          height: 28,
          marginTop: -2,
          marginRight: -4,
          alignItems: "center",
          justifyContent: "center",
          opacity: canPin ? 1 : 0.5,
        }}
      >
        <Text
          style={{
            color: theme.colors.statusWarning,
            fontSize: metrics.starFontSize,
            lineHeight: metrics.starFontSize + 2,
            fontWeight: pinned ? "700" : "400",
            opacity: pinned ? 1 : 0.75,
          }}
        >
          {pinned ? "★" : "☆"}
        </Text>
      </Pressable>
    </View>
  );
}

export function AgentHudView({
  theme,
  active,
  navigation,
}: PluginSidebarViewProps) {
  useSummaryEvents();
  const hosts = useHosts();
  const settings = useSettings(pinsSettings);
  const display = useSettings(displaySettings);
  const textSize: DisplayTextSize =
    display.status === "ready" ? display.values.textSize : "medium";
  const metrics = SIDEBAR_METRICS[textSize];
  const pinnedMap = settings.status === "ready" ? settings.values.pinned : {};
  const canPin = settings.status === "ready" && !settings.saving;
  const togglePin = useCallback(
    (key: string) => {
      if (settings.status !== "ready" || settings.saving) return;
      const next = { ...settings.values.pinned };
      if (next[key]) delete next[key];
      else next[key] = true;
      void settings.save({ pinned: next }, settings.revision);
    },
    [settings],
  );

  const infoRpc = useRpc(agentSummaryInfoRpc);
  const logRpc = useRpc(clientLogRpc);
  const reportClientError = useCallback(
    (message: string, detail?: string) => {
      void logRpc({
        level: "error",
        message: message.slice(0, 500),
        ...(detail ? { detail: detail.slice(0, 4000) } : {}),
      }).catch(() => {});
    },
    [logRpc],
  );
  const summaryModelVersion = useSyncExternalStore(
    subscribeSummaryModelChange,
    getSummaryModelChangeVersion,
    getSummaryModelChangeVersion,
  );
  const summaryInfo = useQuery({
    queryKey: ["agent-hud", "model", summaryModelVersion],
    queryFn: () => infoRpc({}),
    staleTime: 0,
    retry: false,
  });
  const summaryModelLabel =
    summaryInfo.data?.modelLabel ||
    summaryInfo.data?.model?.split("/").slice(-1)[0] ||
    "";

  const [now, setNow] = useState(() => Date.now());
  const [query, setQuery] = useState("");
  const queryTokens = useMemo(() => tokenizeQuery(query), [query]);
  const trimmedQuery = query.trim();
  const searchActive = queryTokens.length > 0;
  const [searchInfo, setSearchInfo] = useState<
    Record<string, { summary: string; searchText: string }>
  >({});
  const onSearchData = useCallback(
    (key: string, info: { summary: string; searchText: string }) => {
      setSearchInfo((prev) => {
        const existing = prev[key];
        if (
          existing &&
          existing.summary === info.summary &&
          existing.searchText === info.searchText
        ) {
          return prev;
        }
        return { ...prev, [key]: info };
      });
    },
    [],
  );
  const [guidanceKeys, setGuidanceKeys] = useState<Record<string, boolean>>({});
  const setGuidance = useCallback((key: string, flagged: boolean) => {
    setGuidanceKeys((prev) => {
      if ((prev[key] === true) === flagged) return prev;
      if (flagged) return { ...prev, [key]: true };
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);
  const agents = useAgents({
    where: (agent) => !agent.background && agent.parentAgentId === null,
    orderBy: (left, right) => {
      const leftPinned = pinnedMap[left.ref.key] ? 0 : 1;
      const rightPinned = pinnedMap[right.ref.key] ? 0 : 1;
      if (leftPinned !== rightPinned) return leftPinned - rightPinned;
      return agentOrder(left, right, now, guidanceKeys);
    },
  });
  const closedAgents = useAgents({
    where: (agent) =>
      !agent.background &&
      agent.parentAgentId === null &&
      agent.status === "closed" &&
      agent.attentionReason !== "finished",
    orderBy: (left, right) => agentOrder(left, right, now, guidanceKeys),
  });
  const openCount = agents.length - closedAgents.length;
  const transcriptSearch = useTranscriptSearch(agents, query, reportClientError);
  const metadataMatches = useMemo(() => {
    const keys = new Set<string>();
    for (const ref of agents) {
      if (!searchActive) {
        keys.add(ref.key);
        continue;
      }
      const info = searchInfo[ref.key];
      if (!info || matchesSearchText(info.searchText, queryTokens)) {
        keys.add(ref.key);
      }
    }
    return keys;
  }, [agents, searchActive, searchInfo, queryTokens]);
  const visibleKeys = useMemo(() => {
    if (!searchActive) return null;
    const keys = new Set<string>();
    for (const ref of agents) {
      if (metadataMatches.has(ref.key) || transcriptSearch.matches[ref.key]) {
        keys.add(ref.key);
      }
    }
    return keys;
  }, [agents, searchActive, metadataMatches, transcriptSearch.matches]);
  const visibleCount = visibleKeys ? visibleKeys.size : agents.length;
  const conversationSearchEnabled = trimmedQuery.length >= 2;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const hostLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const host of hosts) labels.set(host.serverId, host.label || host.serverId);
    return labels;
  }, [hosts]);

  const onlineHosts = hosts.filter((host) => host.status === "online").length;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 2 }}>
        <View
          style={{
            height: Math.max(32, metrics.summaryLineHeight + 18),
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 9,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search agents & conversations"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              flex: 1,
              minWidth: 0,
              paddingVertical: 0,
              color: theme.colors.foreground,
              fontSize: metrics.summaryFontSize,
              lineHeight: metrics.summaryLineHeight,
            }}
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            returnKeyType="search"
            accessibilityLabel="Search agents and conversations"
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setQuery("")}
              hitSlop={8}
            >
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: metrics.metaFontSize + 4,
                  lineHeight: metrics.metaLineHeight,
                }}
              >
                ✕
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingTop: 4, paddingBottom: 28 }}
      >
        <View
          style={{
            paddingHorizontal: 12,
            paddingBottom: 4,
          }}
        >
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: metrics.headerFontSize,
              lineHeight: metrics.headerLineHeight,
            }}
          >
            {searchActive
              ? `${visibleCount} of ${agents.length} matching · ${
                  conversationSearchEnabled
                    ? transcriptSearch.searching
                      ? "searching conversations…"
                      : "conversations searched"
                    : "type one more character for conversations"
                }`
              : `${openCount} open · ${closedAgents.length} closed · ${onlineHosts} host${
                  onlineHosts === 1 ? "" : "s"
                } online`}
          </Text>
          {summaryModelLabel ? (
            <Text
              style={{
                marginTop: 1,
                color: theme.colors.foregroundMuted,
                fontSize: metrics.subFontSize,
                lineHeight: metrics.subLineHeight,
              }}
            >
              <Text style={{ color: theme.colors.accent }}>✦</Text> Summaries:{" "}
              {summaryModelLabel}
            </Text>
          ) : null}
        </View>

        {agents.length === 0 ? (
          <View style={{ paddingHorizontal: 12, paddingVertical: 16 }}>
            <Text
              style={{
                color: theme.colors.foreground,
                fontSize: metrics.summaryFontSize,
                lineHeight: metrics.summaryLineHeight + 1,
              }}
            >
              No agents found right now.
            </Text>
            <Text
              style={{
                marginTop: 4,
                color: theme.colors.foregroundMuted,
                fontSize: metrics.metaFontSize + 1,
                lineHeight: metrics.metaLineHeight + 1,
              }}
            >
              Start an agent in a workspace and it will show up here with its live activity.
            </Text>
          </View>
        ) : (
          <View>
            {agents.map((agentRef) => (
              <AgentRow
                key={agentRef.key}
                agentRef={agentRef}
                active={active.agent?.key === agentRef.key}
                hostLabel={hostLabels.get(agentRef.hostId) ?? agentRef.hostId}
                navigation={navigation}
                theme={theme}
                pinned={pinnedMap[agentRef.key] === true}
                canPin={canPin}
                onTogglePin={() => togglePin(agentRef.key)}
                onGuidanceChange={setGuidance}
                onSearchData={onSearchData}
                hidden={visibleKeys ? !visibleKeys.has(agentRef.key) : false}
                searchTokens={searchActive ? queryTokens : EMPTY_SEARCH_TOKENS}
                transcriptMatch={
                  searchActive ? transcriptSearch.matches[agentRef.key] ?? null : null
                }
                metrics={metrics}
              />
            ))}
            {searchActive && visibleCount === 0 ? (
              <View style={{ paddingHorizontal: 12, paddingVertical: 16 }}>
                <Text
                  style={{
                    color: theme.colors.foreground,
                    fontSize: metrics.summaryFontSize,
                    lineHeight: metrics.summaryLineHeight + 1,
                  }}
                >
                  {transcriptSearch.searching
                    ? "No metadata matches — searching conversations…"
                    : `No matches for “${trimmedQuery}”`}
                </Text>
                {!transcriptSearch.searching ? (
                  <Text
                    style={{
                      marginTop: 4,
                      color: theme.colors.foregroundMuted,
                      fontSize: metrics.metaFontSize + 1,
                      lineHeight: metrics.metaLineHeight + 1,
                    }}
                  >
                    Searches summaries, titles, branches, hosts, and conversation text.
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
