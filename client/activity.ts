import { getPaseoClient } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";

type PaseoApi = ReturnType<typeof getPaseoClient>;
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type TimelinePage = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;
export type TimelineEntry = TimelinePage["entries"][number];
type TimelineItem = TimelineEntry["item"];
type ToolCallItem = Extract<TimelineItem, { type: "tool_call" }>;

/** Strip terminal escape sequences and control bytes that native text renderers reject or
 *  draw as garbage when they leak out of tool output. */
export function sanitizeDisplayText(value: string): string {
  return value
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
}

function snippet(value: string | null | undefined, max = 90): string {
  if (!value) return "";
  const plain = sanitizeDisplayText(value).replace(/\*\*|__|`/g, "");
  const collapsed = plain.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function windowSnippet(value: string | null | undefined, head: number, tail: number): string {
  if (!value) return "";
  const plain = sanitizeDisplayText(value).replace(/\*\*|__|`/g, "");
  const collapsed = plain.replace(/\s+/g, " ").trim();
  if (collapsed.length <= head + tail + 1) return collapsed;
  return `${collapsed.slice(0, head)}…${collapsed.slice(-tail)}`;
}

function basename(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function urlHost(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, "").split("/")[0] || url;
}

function describeToolCall(item: ToolCallItem): string {
  const detail = item.detail;
  const running = item.status === "running";
  switch (detail.type) {
    case "shell": {
      const command = snippet(detail.command, 82);
      if (running) return `Running ${command}`;
      if (item.status === "failed") return `Failed: ${command}`;
      if (item.status === "canceled") return `Canceled: ${command}`;
      return `Ran ${command}`;
    }
    case "read":
      return `${running ? "Reading" : "Read"} ${basename(detail.filePath)}`;
    case "edit":
    case "write":
      return `${running ? "Editing" : "Edited"} ${basename(detail.filePath)}`;
    case "search":
      return `${running ? "Searching" : "Searched"} ${snippet(detail.query, 72)}`;
    case "fetch":
      return `${running ? "Fetching" : "Fetched"} ${snippet(urlHost(detail.url), 72)}`;
    case "worktree_setup":
      return `Setting up worktree ${snippet(detail.branchName, 72)}`;
    case "sub_agent": {
      const label = detail.description ?? detail.subAgentType;
      return label ? `Subagent: ${snippet(label, 84)}` : "Running subagent";
    }
    case "plain_text":
      return snippet(detail.label ?? detail.text ?? item.name, 110) || item.name || "Working";
    case "plan":
      return running ? "Planning" : "Planned";
    case "unknown":
      return item.name ? `Using ${item.name}` : "Working";
    default:
      return item.name || "Working";
  }
}

function describeItem(item: TimelineItem): string | null {
  switch (item.type) {
    case "user_message": {
      const text = snippet(item.text, 90);
      return text ? `Prompted: ${text}` : null;
    }
    case "assistant_message":
      return snippet(item.text, 95) || null;
    case "reasoning": {
      const text = snippet(item.text, 90);
      return text ? `Thinking: ${text}` : null;
    }
    case "tool_call":
      return describeToolCall(item);
    case "todo": {
      const active = item.items.find((todo) => todo.status === "in_progress");
      if (active) return `Working on: ${snippet(active.activeForm ?? active.text, 84)}`;
      const pending = item.items.find((todo) => !todo.completed);
      if (pending) return `Next: ${snippet(pending.text, 88)}`;
      if (item.items.length > 0) return `Todos complete (${item.items.length})`;
      return null;
    }
    case "error":
      return snippet(item.message, 90);
    case "notification":
      return snippet(item.message, 90) || null;
    case "compaction":
      return item.status === "loading" ? "Compacting context" : null;
    case "provider_switch":
      return `Switched to ${item.toProvider}`;
    case "plugin":
      return null;
    default:
      return null;
  }
}

function latestError(entries: readonly TimelineEntry[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[Math.max(0, index)]?.item;
    if (item?.type === "error" && item.message.trim().length > 0) return item.message;
  }
  return null;
}

function latestActivity(entries: readonly TimelineEntry[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[Math.max(0, index)]?.item;
    if (!item) continue;
    const described = describeItem(item);
    if (described) return described;
  }
  return null;
}

export async function fetchAgentTimeline(
  hostId: string,
  agentId: string,
  limit: number,
): Promise<readonly TimelineEntry[] | null> {
  try {
    const client = getPaseoClient(hostId);
    const page = await client.agents.ref(agentId).timeline.refetch({
      direction: "tail",
      limit,
      projection: "projected",
    });
    if (!page || page.error) return null;
    return [...page.entries].sort((left, right) => left.seqStart - right.seqStart);
  } catch {
    return null;
  }
}

export async function fetchAgentTail(
  hostId: string,
  agentId: string,
): Promise<readonly TimelineEntry[] | null> {
  return fetchAgentTimeline(hostId, agentId, 8);
}

/**
 * Walk recent timeline pages newest-first without building a second full history array.
 * Returns false only when the first page cannot be read; a callback error also stops the walk.
 */
export async function forEachAgentHistoryPage(
  hostId: string,
  agentId: string,
  maxEntries: number,
  onPage: (entries: readonly TimelineEntry[]) => void,
): Promise<boolean> {
  try {
    const client = getPaseoClient(hostId);
    const handle = client.agents.ref(agentId);
    const first = await handle.timeline.refetch({
      direction: "tail",
      limit: 100,
      projection: "projected",
    });
    if (!first || first.error) return false;
    const seen = new Set<string>();
    const acceptPage = (entries: readonly TimelineEntry[]) => {
      const fresh: TimelineEntry[] = [];
      for (const entry of entries) {
        const key = `${entry.seqStart}:${entry.seqEnd}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fresh.push(entry);
      }
      if (fresh.length > 0) onPage(fresh);
    };
    acceptPage(first.entries);
    let cursor = first.startCursor;
    let hasOlder = first.hasOlder;
    let pages = 1;
    while (hasOlder && cursor && pages < 4 && seen.size < maxEntries) {
      const older = await handle.timeline.refetch({
        direction: "before",
        cursor,
        limit: 100,
        projection: "projected",
      });
      if (!older || older.error || older.entries.length === 0) break;
      acceptPage(older.entries);
      cursor = older.startCursor;
      hasOlder = older.hasOlder;
      pages += 1;
    }
    return true;
  } catch {
    return false;
  }
}

export async function fetchAgentHistory(
  hostId: string,
  agentId: string,
  maxEntries = 400,
): Promise<readonly TimelineEntry[] | null> {
  try {
    const client = getPaseoClient(hostId);
    const handle = client.agents.ref(agentId);
    const first = await handle.timeline.refetch({
      direction: "tail",
      limit: 100,
      projection: "projected",
    });
    if (!first || first.error) return null;
    const bySequence = new Map<string, TimelineEntry>();
    const addEntries = (entries: readonly TimelineEntry[]) => {
      for (const entry of entries) {
        bySequence.set(`${entry.seqStart}:${entry.seqEnd}`, entry);
      }
    };
    addEntries(first.entries);
    let cursor = first.startCursor;
    let hasOlder = first.hasOlder;
    let pages = 1;
    while (hasOlder && cursor && pages < 4 && bySequence.size < maxEntries) {
      const older = await handle.timeline.refetch({
        direction: "before",
        cursor,
        limit: 100,
        projection: "projected",
      });
      if (!older || older.error || older.entries.length === 0) break;
      addEntries(older.entries);
      cursor = older.startCursor;
      hasOlder = older.hasOlder;
      pages += 1;
    }
    return [...bySequence.values()].sort(
      (left, right) => left.seqStart - right.seqStart || left.seqEnd - right.seqEnd,
    );
  } catch {
    return null;
  }
}

export interface SummaryWorkspaceContext {
  readonly title: string | null;
  readonly branch: string | null;
  readonly project: string | null;
}

function digestItem(item: TimelineItem): string | null {
  switch (item.type) {
    case "user_message": {
      const text = snippet(item.text, 260);
      return text ? `User: ${text}` : null;
    }
    case "assistant_message": {
      const text = snippet(item.text, 320);
      return text ? `Assistant: ${text}` : null;
    }
    case "tool_call": {
      if (item.status === "canceled") return null;
      return `Tool: ${describeToolCall(item)}`;
    }
    case "todo": {
      if (item.items.length === 0) return null;
      const parts = item.items.slice(0, 6).map((todo) => {
        const state = todo.status ?? (todo.completed ? "completed" : "pending");
        return `[${state}] ${snippet(todo.activeForm ?? todo.text, 80)}`;
      });
      return `Todos: ${parts.join("; ")}`;
    }
    case "error":
      return `Error: ${snippet(item.message, 180)}`;
    case "reasoning":
    case "notification":
    case "compaction":
    case "provider_switch":
    case "plugin":
      return null;
    default:
      return null;
  }
}

export function buildSummaryDigest(
  agent: PluginAgentSnapshot,
  workspace: SummaryWorkspaceContext | null | undefined,
  entries: readonly TimelineEntry[] | null,
): string {
  const workspaceTitle = workspace?.title ?? basename(agent.cwd);
  const lines: string[] = [];
  lines.push(
    `Workspace: ${workspaceTitle}${workspace?.project ? ` (project: ${workspace.project})` : ""}`,
  );
  if (workspace?.branch) lines.push(`Branch: ${workspace.branch}`);
  lines.push(`Agent: ${agent.title ?? "(untitled)"} [${agent.provider}]`);
  lines.push(
    `State: ${agent.status}${agent.attentionReason ? ` / ${agent.attentionReason}` : ""}`,
  );

  const ordered = entries ?? [];
  if (ordered.length === 0) {
    lines.push("No timeline activity yet.");
    return lines.join("\n");
  }

  const userTexts: string[] = [];
  for (const entry of ordered) {
    if (entry.item.type !== "user_message") continue;
    const text = snippet(entry.item.text, 240);
    if (text && userTexts[userTexts.length - 1] !== text) userTexts.push(text);
  }
  if (userTexts.length > 0) {
    lines.push(`Session charter (first request): ${userTexts[0]}`);
    if (userTexts.length > 1) {
      const laterIndexes = [
        1,
        Math.floor((userTexts.length - 1) / 2),
        userTexts.length - 1,
      ];
      const later = [
        ...new Set(laterIndexes.map((index) => userTexts[index] ?? "")),
      ].filter((text) => text.length > 0 && text !== userTexts[0]);
      if (later.length > 0) {
        lines.push("Later user requests:", ...later.map((text) => `- ${text}`));
      }
    }
  }

  const assistantTexts: string[] = [];
  for (const entry of ordered) {
    if (entry.item.type !== "assistant_message") continue;
    const raw = entry.item.text ?? "";
    const withoutImages = raw.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim();
    if (!withoutImages) continue;
    // Keep both the opening and the ending of assistant updates: users are
    // typically asked a question or asked to choose in the final lines.
    const text = windowSnippet(withoutImages, 170, 220);
    if (text) assistantTexts.push(text);
  }
  if (assistantTexts.length > 0) {
    const picks: string[] = [];
    const addPick = (index: number) => {
      const text = assistantTexts[Math.max(0, Math.min(assistantTexts.length - 1, index))];
      if (text && !picks.includes(text)) picks.push(text);
    };
    addPick(0);
    if (assistantTexts.length > 2) addPick(Math.floor((assistantTexts.length - 1) / 2));
    if (assistantTexts.length > 1) addPick(assistantTexts.length - 1);
    lines.push("Session arc (assistant updates across the session):");
    lines.push(...picks.map((text) => `- ${text}`));
  }

  const microActivity = ordered
    .slice(-10)
    .map((entry) => digestItem(entry.item))
    .filter(
      (line): line is string =>
        line !== null &&
        !line.startsWith("User:") &&
        !line.startsWith("Assistant:"),
    )
    .slice(-5);
  if (microActivity.length > 0) {
    lines.push("Recent micro-activity (transient; do NOT use as the project summary):");
    lines.push(...microActivity.map((line) => `- ${line}`));
  }

  const text = lines.join("\n");
  return text.length > 5200 ? `${text.slice(0, 5199).trimEnd()}…` : text;
}

/** True when the newest question-tool call in the tail is still waiting for an answer. */
export function hasPendingUserQuestion(
  entries: readonly TimelineEntry[] | null | undefined,
): boolean {
  if (!entries || entries.length === 0) return false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[index]?.item;
    if (!item || item.type !== "tool_call") continue;
    const normalized = (item.name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const isQuestionTool =
      normalized === "ask" ||
      normalized === "question" ||
      normalized === "askuser" ||
      normalized.endsWith("askuser") ||
      normalized.endsWith("askuserquestion");
    if (!isQuestionTool) continue;
    return item.status === "running";
  }
  return false;
}

export function summarizeAgentActivity(
  agent: PluginAgentSnapshot,
  entries: readonly TimelineEntry[] | null | undefined,
): string {
  const activity = entries && entries.length > 0 ? latestActivity(entries) : null;

  if (agent.attentionReason === "permission") return "Needs permission";
  if (agent.status === "error" || agent.attentionReason === "error") {
    const message = entries ? latestError(entries) : null;
    if (message) return snippet(message, 95);
    return activity ?? "Error";
  }
  if (agent.status === "running" || agent.status === "initializing") {
    return activity ?? (agent.status === "initializing" ? "Starting…" : "Working…");
  }
  if (agent.attentionReason === "finished") {
    return activity ?? "Finished";
  }
  if (agent.status === "idle") {
    if (agent.backgroundWork.count > 0 && !activity) {
      return `${agent.backgroundWork.count} background command${agent.backgroundWork.count === 1 ? "" : "s"} running`;
    }
    return activity ?? agent.title ?? "Idle";
  }
  if (agent.status === "closed") {
    return activity ?? agent.title ?? "Closed";
  }
  return activity ?? agent.title ?? "No activity yet";
}

export function describeAgentStatus(
  agent: PluginAgentSnapshot,
  colors: { statusSuccess: string; statusWarning: string; statusDanger: string; foregroundMuted: string },
): { label: string; color: string } {
  if (agent.attentionReason === "permission") {
    return { label: "Needs permission", color: colors.statusWarning };
  }
  if (agent.status === "error" || agent.attentionReason === "error") {
    return { label: "Error", color: colors.statusDanger };
  }
  if (agent.status === "running" || agent.status === "initializing") {
    const count = agent.backgroundWork.count;
    return {
      label: `${agent.status === "initializing" ? "Starting" : "Running"}${count > 0 ? ` +${count}` : ""}`,
      color: colors.statusSuccess,
    };
  }
  if (agent.backgroundWork.count > 0) {
    return { label: `${agent.backgroundWork.count} bg`, color: colors.statusSuccess };
  }
  return { label: "", color: colors.foregroundMuted };
}
