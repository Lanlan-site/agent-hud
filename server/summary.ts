import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { env } from "node:process";
import { spawnProcess } from "@getpaseo/plugin/server";
import type { RpcInput, SubscriptionEvent } from "@getpaseo/plugin";
import type {
  agentSummaryClaimRpc,
  agentSummaryEventsSubscription,
  agentSummaryRpc,
} from "../shared/summary";

interface CacheEntry {
  summary: string;
  fingerprint: string;
  updatedAt: string;
  model?: string;
  selection?: string;
  needsGuidance?: boolean;
  state?: string;
}

type CacheStore = Record<string, CacheEntry>;

type SummaryBroadcastEvent = SubscriptionEvent<typeof agentSummaryEventsSubscription>;
const summaryEventSubscribers = new Set<(event: SummaryBroadcastEvent) => void>();

export function subscribeSummaryEvents(
  listener: (event: SummaryBroadcastEvent) => void,
): () => void {
  summaryEventSubscribers.add(listener);
  return () => {
    summaryEventSubscribers.delete(listener);
  };
}

function broadcastSummaryEvent(event: SummaryBroadcastEvent): void {
  for (const listener of [...summaryEventSubscribers]) {
    try {
      listener(event);
    } catch {
      // A disconnected subscriber must not block updates for everyone else.
    }
  }
}

function broadcastSummaryUpdate(
  cacheKey: string,
  summary: string,
  needsGuidance: boolean,
  updatedAt?: string,
): void {
  broadcastSummaryEvent({
    type: "summary",
    cacheKey,
    summary: summary ?? "",
    needsGuidance: needsGuidance === true,
    updatedAt: updatedAt ?? new Date().toISOString(),
  });
}

export const DEFAULT_SUMMARY_MODEL = "opencode/deepseek-v4.1-flash-fast";
const ENV_SUMMARY_MODEL =
  env.AGENT_HUD_MODEL || env.WORKTREE_OVERVIEW_MODEL || "";

const SUPPORTED_PROVIDERS = ["claude", "codex", "opencode", "pi"] as const;
type SummaryProvider = (typeof SUPPORTED_PROVIDERS)[number];

interface SummaryCandidate {
  provider: SummaryProvider;
  model: string;
}

interface PaseoSnapshotModel {
  id: string;
  label?: string;
  isDefault?: boolean;
}

interface PaseoSnapshotEntry {
  provider: string;
  status?: string;
  enabled?: boolean;
  label?: string;
  models?: PaseoSnapshotModel[];
}

interface SummaryPaseoContext {
  providers?: {
    snapshot?: (options?: { cwd?: string }) => Promise<{
      entries?: PaseoSnapshotEntry[];
    }>;
  };
  config?: {
    get?: () => Promise<{
      config?: {
        metadataGeneration?: {
          providers?: Array<{ provider: string; model?: string }>;
        };
      };
    }>;
  };
}

let configuredProvider: SummaryProvider | null = null;
let configuredModel: string | null = null;
let configuredMinRefreshSeconds = 300;
let configuredDailyCallLimit = 200;

interface SummarySettingsValues {
  provider: string;
  model: string;
  minRefreshSeconds: number;
  dailyCallLimit: number;
}

function isSupportedProvider(value: string): value is SummaryProvider {
  return (SUPPORTED_PROVIDERS as readonly string[]).includes(value);
}

/** Apply host-scoped summary settings. Empty provider/model clears the override. */
export function setSummarySettings(values: SummarySettingsValues): void {
  const previousSelection = selectionKey();
  const provider = values.provider.trim();
  const model = values.model.trim();
  if (isSupportedProvider(provider) && model) {
    configuredProvider = provider;
    configuredModel = model;
  } else if (!provider && model) {
    // Legacy setting documents stored only a full OpenCode model id.
    configuredProvider = "opencode";
    configuredModel = model;
  } else {
    configuredProvider = null;
    configuredModel = null;
  }
  configuredMinRefreshSeconds = Math.max(0, Math.floor(values.minRefreshSeconds));
  configuredDailyCallLimit = Math.max(0, Math.floor(values.dailyCallLimit));
  if (selectionKey() !== previousSelection) {
    broadcastSummaryEvent({ type: "settings" });
  }
}

interface UsageState {
  day: string;
  calls: number;
  failures: number;
  byProvider: Record<string, number>;
  updatedAt: string;
}

export interface SummaryUsage {
  day: string;
  calls: number;
  failures: number;
  limit: number;
  minRefreshSeconds: number;
  byProvider: Record<string, number>;
}

let usageState: UsageState | null = null;
let usageChain: Promise<void> = Promise.resolve();

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function usagePath(): string {
  const home = env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "agent-hud-usage.json");
}

function freshUsage(day: string): UsageState {
  return { day, calls: 0, failures: 0, byProvider: {}, updatedAt: new Date().toISOString() };
}

async function loadUsage(): Promise<UsageState> {
  const day = todayUtc();
  if (usageState && usageState.day === day) return usageState;
  let loaded = freshUsage(day);
  try {
    const parsed = JSON.parse(await readFile(usagePath(), "utf8")) as Partial<UsageState>;
    if (
      parsed.day === day &&
      typeof parsed.calls === "number" &&
      Number.isFinite(parsed.calls) &&
      typeof parsed.failures === "number" &&
      Number.isFinite(parsed.failures)
    ) {
      const byProvider: Record<string, number> = {};
      if (parsed.byProvider && typeof parsed.byProvider === "object") {
        for (const [provider, count] of Object.entries(parsed.byProvider)) {
          if (typeof count === "number" && Number.isFinite(count)) byProvider[provider] = count;
        }
      }
      loaded = {
        day,
        calls: Math.max(0, Math.floor(parsed.calls)),
        failures: Math.max(0, Math.floor(parsed.failures)),
        byProvider,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      };
    }
  } catch {
    // Missing or unreadable usage file starts a fresh day.
  }
  usageState = loaded;
  return loaded;
}

async function persistUsage(state: UsageState): Promise<void> {
  try {
    const file = usagePath();
    const temp = `${file}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temp, JSON.stringify({ version: 1, ...state }), "utf8");
    await rename(temp, file);
  } catch (error) {
    console.error(
      "[agent-hud] Failed to persist summary usage",
      error instanceof Error ? error.message : String(error),
    );
  }
}

function withUsage<T>(task: (state: UsageState) => T | Promise<T>): Promise<T> {
  let output!: T;
  const run = usageChain
    .catch(() => undefined)
    .then(async () => {
      const state = await loadUsage();
      output = await task(state);
      state.updatedAt = new Date().toISOString();
      await persistUsage(state);
    });
  usageChain = run.catch(() => undefined);
  return run.then(() => output);
}

let budgetWarnedDay = "";

/** Reserve one model-call attempt against the daily cap. Returns false when capped. */
async function reserveSummaryCall(provider: SummaryProvider): Promise<boolean> {
  return withUsage((state) => {
    if (configuredDailyCallLimit > 0 && state.calls >= configuredDailyCallLimit) {
      if (budgetWarnedDay !== state.day) {
        budgetWarnedDay = state.day;
        console.error(
          "[agent-hud] Daily summary call limit reached",
          configuredDailyCallLimit,
        );
      }
      return false;
    }
    state.calls += 1;
    state.byProvider[provider] = (state.byProvider[provider] ?? 0) + 1;
    return true;
  });
}

async function recordSummaryFailure(provider: SummaryProvider): Promise<void> {
  await withUsage((state) => {
    state.failures += 1;
    void provider;
  });
}

export async function getSummaryUsage(): Promise<SummaryUsage> {
  return withUsage((state) => ({
    day: state.day,
    calls: state.calls,
    failures: state.failures,
    limit: configuredDailyCallLimit,
    minRefreshSeconds: configuredMinRefreshSeconds,
    byProvider: { ...state.byProvider },
  }));
}

/** Precedence: plugin setting → AGENT_HUD_MODEL / WORKTREE_OVERVIEW_MODEL env → automatic. */
export function getSummaryModel(): string {
  if (configuredModel) return configuredModel;
  if (ENV_SUMMARY_MODEL) return ENV_SUMMARY_MODEL;
  return "auto";
}

/** Human-readable label for the active summary model, when the provider snapshot has one. */
export async function getSummaryModelLabel(paseo: SummaryPaseoContext | undefined): Promise<string> {
  const model = getSummaryModel();
  if (model === "auto") return "auto";
  if (configuredProvider && configuredModel) {
    try {
      const snapshot = await paseo?.providers?.snapshot?.({ cwd: tmpdir() });
      const entry = snapshot?.entries?.find((item) => item.provider === configuredProvider);
      const match = entry?.models?.find((item) => item.id === configuredModel);
      if (match?.label?.trim()) return match.label.trim();
    } catch {
      // Fall back to the model id below.
    }
  }
  return model.split("/").slice(-1)[0] ?? model;
}

function selectionKey(): string {
  if (configuredProvider && configuredModel) {
    return `configured:${configuredProvider}\u0000${configuredModel}`;
  }
  if (ENV_SUMMARY_MODEL) return `env:${ENV_SUMMARY_MODEL}`;
  return "auto";
}

const MAX_CONCURRENT = 2;

let cache: CacheStore | null = null;
let loadPromise: Promise<CacheStore> | null = null;
let saveChain: Promise<void> = Promise.resolve();

let active = 0;
const waiters: Array<() => void> = [];
const keyChains = new Map<string, Promise<unknown>>();

function cachePath(): string {
  const home = env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "agent-hud-summaries.json");
}

async function loadCache(): Promise<CacheStore> {
  if (cache) return cache;
  if (!loadPromise) {
    loadPromise = (async () => {
      let loaded: CacheStore = {};
      try {
        const raw = await readFile(cachePath(), "utf8");
        const parsed = JSON.parse(raw) as { entries?: unknown };
        const entries =
          parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object"
            ? (parsed.entries as Record<string, unknown>)
            : {};
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
        for (const [key, value] of Object.entries(entries)) {
          if (!value || typeof value !== "object") continue;
          const entry = value as Partial<CacheEntry>;
          if (typeof entry.summary !== "string" || !entry.summary.trim()) continue;
          if (typeof entry.fingerprint !== "string" || !entry.fingerprint.startsWith("v2:")) {
            continue;
          }
          if (typeof entry.updatedAt !== "string") continue;
          if (!Number.isFinite(Date.parse(entry.updatedAt))) continue;
          if (Date.parse(entry.updatedAt) < cutoff) continue;
          loaded[key] = {
            summary: entry.summary,
            fingerprint: entry.fingerprint,
            updatedAt: entry.updatedAt,
            ...(typeof entry.model === "string" && entry.model.trim()
              ? { model: entry.model }
              : {}),
            ...(typeof entry.selection === "string" && entry.selection.trim()
              ? { selection: entry.selection }
              : {}),
          };
        }
      } catch {
        loaded = {};
      }
      cache = loaded;
      return loaded;
    })();
  }
  return loadPromise;
}

function persistCache(): Promise<void> {
  const snapshot = JSON.stringify({ version: 1, entries: cache ?? {} });
  saveChain = saveChain
    .catch(() => undefined)
    .then(async () => {
      const file = cachePath();
      const temp = `${file}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(temp, snapshot, "utf8");
      await rename(temp, file);
    })
    .catch((error: unknown) => {
      console.error(
        "[agent-hud] Failed to persist summaries",
        error instanceof Error ? error.message : String(error),
      );
    });
  return saveChain;
}

async function acquireSlot(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    waiters.push(() => {
      active += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  active -= 1;
  const next = waiters.shift();
  if (next) next();
}

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  await acquireSlot();
  try {
    return await task();
  } finally {
    releaseSlot();
  }
}

async function serializeKey<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = keyChains.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  keyChains.set(key, run);
  try {
    return await run;
  } finally {
    if (keyChains.get(key) === run) keyChains.delete(key);
  }
}

function extractJsonText(raw: string): string {
  const texts: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const event = JSON.parse(trimmed) as {
        type?: string;
        part?: { type?: string; text?: unknown };
      };
      if (event.type === "text" && typeof event.part?.text === "string") {
        texts.push(event.part.text);
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return texts.join(" ").trim();
}

function cleanSummary(raw: string): string {
  const noAnsi = raw.replace(/\u001b\[[0-9;]*m/g, "");
  const lines = noAnsi
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("```") &&
        !line.startsWith(">") &&
        !line.startsWith("$"),
    );
  let line = lines.find((candidate) => /[A-Za-z0-9]/.test(candidate)) ?? "";
  line = line
    .replace(/^[-*•]\s+/, "")
    .replace(/^(summary|status)\s*:\s*/i, "")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .replace(/\*\*|__|`/g, "");
  line = line.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (line.length > 110) line = `${line.slice(0, 109).trimEnd()}…`;
  return line;
}

interface ModelOutput {
  summary: string;
  needsGuidance: boolean;
}

function parseBooleanToken(value: string): boolean | null {
  const token = value
    .replace(/^[^A-Za-z0-9]+/, "")
    .split(/[^A-Za-z0-9]/)[0]
    ?.toLowerCase();
  if (!token) return null;
  if (["yes", "true", "y", "1", "needed", "blocked", "waiting"].includes(token)) {
    return true;
  }
  if (["no", "false", "n", "0", "none", "not"].includes(token)) return false;
  return null;
}

function tryParseJsonModelOutput(raw: string): ModelOutput | null {
  const noAnsi = raw.replace(/\u001b\[[0-9;]*m/g, "");
  const start = noAnsi.indexOf("{");
  const end = noAnsi.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(noAnsi.slice(start, end + 1)) as Record<string, unknown>;
    const summaryRaw = parsed.summary ?? parsed.title ?? parsed.status;
    if (typeof summaryRaw !== "string") return null;
    const summary = cleanSummary(summaryRaw);
    if (!summary) return null;
    const flagSource =
      parsed.needsGuidance ??
      parsed.needs_guidance ??
      parsed.needsHuman ??
      parsed.needs_human ??
      parsed.blockedOnHuman ??
      parsed.waitingOnHuman;
    let needsGuidance = false;
    if (typeof flagSource === "boolean") needsGuidance = flagSource;
    else if (typeof flagSource === "string") {
      needsGuidance = parseBooleanToken(flagSource) === true;
    }
    return { summary, needsGuidance };
  } catch {
    return null;
  }
}

function parseModelOutput(raw: string): ModelOutput | null {
  if (!raw || raw.trim().length === 0) return null;
  const json = tryParseJsonModelOutput(raw);
  if (json) return json;
  const noAnsi = raw.replace(/\u001b\[[0-9;]*m/g, "");
  const lines = noAnsi
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("```") &&
        !line.startsWith(">") &&
        !line.startsWith("$"),
    );
  const guidancePattern =
    /^(?:needs?\s+(?:human\s+)?guidance|needs?\s+human|needs?\s+input|human\s+guidance|waiting\s+(?:on|for)\s+(?:the\s+)?(?:human|user)|blocked\s+on\s+(?:a\s+)?(?:human|user|decision)|guidance\s+needed)\s*[:=\-]\s*(.+)$/i;
  const summaryPattern = /^(?:summary|status)\s*:\s*(.+)$/i;
  let summarySource = "";
  let needsGuidance = false;
  for (const line of lines) {
    const normalized = line.replace(/^[-*•]\s+/, "").replace(/^\*\*|\*\*$/g, "");
    const guidanceMatch = normalized.match(guidancePattern);
    if (guidanceMatch) {
      const parsed = parseBooleanToken(guidanceMatch[1] ?? "");
      if (parsed !== null) {
        needsGuidance = parsed;
        continue;
      }
    }
    const summaryMatch = normalized.match(summaryPattern);
    if (summaryMatch && !summarySource) {
      summarySource = summaryMatch[1] ?? "";
    }
  }
  if (!summarySource) {
    const fallbackLine = lines.find(
      (line) => /[A-Za-z0-9]/.test(line) && !guidancePattern.test(line),
    );
    summarySource = fallbackLine ?? "";
  }
  const summary = cleanSummary(summarySource);
  if (!summary) return null;
  return { summary, needsGuidance };
}

function buildPrompt(context: string, previous: string | null): string {
  return [
    "You maintain a STABLE, durable one-line status label for a coding agent in Paseo, and note when the agent is waiting on a human decision.",
    "",
    "Summary rules:",
    "- Describe the agent's overall project or workstream: what it is building, fixing, investigating, or producing over its whole session, not a progress update or its latest sub-task.",
    "- Aim for 6-14 words, max 90 characters. No quotes, no markdown, no trailing period.",
    "- Treat the Previous summary as the baseline. If it still describes the overall work, return it essentially unchanged. Refine it only when the overall goal or scope has genuinely changed.",
    "- Do NOT rewrite the summary for individual commits, PRs, bug fixes, file edits, config tweaks, favicon/domain mappings, tool runs, tests, or other transient micro-tasks.",
    "- Ignore 'Recent micro-activity' unless it reveals a genuinely new overall direction.",
    "- Use the session charter, later user requests, and session arc to understand the overall project; concrete product/feature names are welcome.",
    "- Do not mention tool names unless central to the work.",
    "",
    "Needs guidance rules:",
    "- Answer yes ONLY if the agent is currently blocked waiting for the human to decide, choose between options, clarify requirements, approve a direction, or otherwise provide guidance before it can proceed. Typical signs: the end of the latest assistant update asks the user a question, presents options/tradeoffs, requests confirmation, or states it needs a decision; or the session is idle/stopped on an unresolved question or decision.",
    "- Answer no if the agent is still actively working, has completed its task, is merely reporting progress, or only has routine implementation choices it can make itself.",
    "- Judge the CURRENT state from the latest messages and micro-activity, not old questions that were already answered.",
    "",
    `Previous summary: ${previous ?? "(none)"}`,
    "",
    "Context:",
    context,
    "",
    "Reply with EXACTLY two lines and nothing else:",
    "Summary: <one-line summary fragment>",
    "Needs guidance: <yes or no>",
  ].join("\n");
}

function opencodeCandidates(): string[] {
  const candidates = [
    env.AGENT_HUD_OPENCODE,
    env.WORKTREE_OVERVIEW_OPENCODE,
    "opencode",
    join(homedir(), ".opencode", "bin", "opencode"),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  return [...new Set(candidates)];
}

interface CommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  spawnErrorCode?: string;
  spawnErrorMessage?: string;
}

function runCommand(executable: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawnProcess(executable, args, {
        cwd: tmpdir(),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish({
        stdout: "",
        stderr: "",
        code: null,
        timedOut: false,
        spawnErrorCode: (error as { code?: string } | null)?.code,
        spawnErrorMessage: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < 256 * 1024) stderr += chunk.toString();
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        stdout,
        stderr,
        code: null,
        timedOut,
        spawnErrorCode: error.code,
        spawnErrorMessage: error.message,
      });
    });
    child.on("close", (code: number | null) => {
      finish({ stdout, stderr, code, timedOut });
    });

    timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 45000);
  });
}

function candidateKey(candidate: SummaryCandidate): string {
  return `${candidate.provider}\u0000${candidate.model}`;
}

function dedupeCandidates(candidates: readonly SummaryCandidate[]): SummaryCandidate[] {
  const seen = new Set<string>();
  const result: SummaryCandidate[] = [];
  for (const candidate of candidates) {
    const key = candidateKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

function preferredModelFor(
  provider: SummaryProvider,
  models: readonly PaseoSnapshotModel[],
): string | null {
  const match = (pattern: RegExp) =>
    models.find((model) =>
      pattern.test(`${model.id} ${model.label ?? ""}`.toLowerCase()),
    );
  let chosen: PaseoSnapshotModel | undefined;
  if (provider === "claude") {
    chosen = match(/haiku/) ?? models.find((m) => m.isDefault) ?? models[0];
  } else if (provider === "codex") {
    chosen = match(/mini|nano|luna/) ?? models.find((m) => m.isDefault) ?? models[0];
  } else if (provider === "opencode") {
    chosen =
      match(/opencode\/deepseek-v4\.1-flash-fast/) ??
      match(/flash-fast|flash.*fast/) ??
      match(/flash|free/) ??
      models.find((m) => m.isDefault) ??
      models[0];
  } else {
    chosen =
      match(/minimax-m3/) ??
      match(/flash|mini|free/) ??
      models.find((m) => m.isDefault) ??
      models[0];
  }
  return chosen?.id ?? null;
}

async function resolveAutoCandidates(
  paseo: SummaryPaseoContext | undefined,
): Promise<SummaryCandidate[]> {
  let entries: PaseoSnapshotEntry[] = [];
  try {
    const snapshot = await paseo?.providers?.snapshot?.({ cwd: tmpdir() });
    entries = snapshot?.entries ?? [];
  } catch {
    entries = [];
  }
  const readyByProvider = new Map<SummaryProvider, PaseoSnapshotEntry>();
  for (const entry of entries) {
    if (entry.enabled === false || entry.status !== "ready") continue;
    if (!isSupportedProvider(entry.provider)) continue;
    if (!readyByProvider.has(entry.provider) && (entry.models?.length ?? 0) > 0) {
      readyByProvider.set(entry.provider, entry);
    }
  }

  let manualProviders: Array<{ provider: string; model?: string }> = [];
  try {
    const response = await paseo?.config?.get?.();
    const configured = response?.config?.metadataGeneration?.providers;
    if (Array.isArray(configured)) manualProviders = configured;
  } catch {
    manualProviders = [];
  }
  if (manualProviders.length > 0) {
    const manual: SummaryCandidate[] = [];
    for (const item of manualProviders) {
      if (!isSupportedProvider(item.provider)) continue;
      const entry = readyByProvider.get(item.provider);
      const model =
        item.model?.trim() ||
        (entry ? preferredModelFor(item.provider, entry.models ?? []) : null);
      if (model) manual.push({ provider: item.provider, model });
    }
    if (manual.length > 0) return dedupeCandidates(manual);
  }

  // Mirror Paseo's automatic metadata-generation preference order for short
  // background text: small/fast models first, then each available provider.
  const automatic: SummaryCandidate[] = [];
  const patterns = ["haiku", "gpt-5.4-mini", "minimax-m3", "nemotron-3-super"];
  for (const needle of patterns) {
    for (const provider of SUPPORTED_PROVIDERS) {
      const entry = readyByProvider.get(provider);
      if (!entry?.models) continue;
      const found = entry.models.find((model) =>
        `${model.id} ${model.label ?? ""}`.toLowerCase().includes(needle),
      );
      if (found) {
        automatic.push({ provider, model: found.id });
        break;
      }
    }
  }
  for (const provider of ["claude", "codex", "opencode", "pi"] as const) {
    const entry = readyByProvider.get(provider);
    if (!entry?.models?.length) continue;
    const model = preferredModelFor(provider, entry.models);
    if (model) automatic.push({ provider, model });
  }
  return dedupeCandidates(automatic);
}

async function resolveSummaryCandidates(
  paseo: SummaryPaseoContext | undefined,
): Promise<SummaryCandidate[]> {
  const explicit: SummaryCandidate[] = [];
  if (configuredProvider && configuredModel) {
    explicit.push({ provider: configuredProvider, model: configuredModel });
  } else if (ENV_SUMMARY_MODEL) {
    explicit.push({ provider: "opencode", model: ENV_SUMMARY_MODEL });
  }
  const automatic = await resolveAutoCandidates(paseo);
  if (explicit.length === 0 && automatic.length === 0) {
    return [{ provider: "opencode", model: DEFAULT_SUMMARY_MODEL }];
  }
  return dedupeCandidates([...explicit, ...automatic]);
}

async function runFirstAvailable(
  executables: readonly string[],
  args: string[],
): Promise<{ result: CommandResult; executable: string } | null> {
  for (let index = 0; index < executables.length; index += 1) {
    const executable = executables[index] ?? "";
    const result = await runCommand(executable, args);
    if (result.spawnErrorCode === "ENOENT" && index < executables.length - 1) continue;
    return { result, executable };
  }
  return null;
}

async function callCandidate(
  candidate: SummaryCandidate,
  prompt: string,
): Promise<ModelOutput | null> {
  const label = `${candidate.provider}/${candidate.model}`;
  if (candidate.provider === "opencode") {
    const executables = opencodeCandidates();
    const run = await runFirstAvailable(executables, [
      "run",
      "--format",
      "json",
      "--model",
      candidate.model,
      prompt,
    ]);
    if (!run) return null;
    const { result } = run;
    if (result.spawnErrorCode || result.timedOut || result.code !== 0) {
      console.error(
        "[agent-hud] Summary model failed",
        label,
        result.timedOut
          ? "timed out"
          : (result.spawnErrorMessage ??
              result.stderr.slice(-500) ??
              `exit ${result.code ?? "unknown"}`),
      );
      return null;
    }
    return parseModelOutput(extractJsonText(result.stdout) || result.stdout);
  }

  if (candidate.provider === "claude") {
    const run = await runFirstAvailable(
      ["claude", join(homedir(), ".local", "bin", "claude")],
      [
        "-p",
        prompt,
        "--model",
        candidate.model,
        "--output-format",
        "text",
        "--no-session-persistence",
        "--tools",
        "",
      ],
    );
    if (!run) return null;
    const { result } = run;
    if (result.spawnErrorCode || result.timedOut || result.code !== 0) {
      console.error(
        "[agent-hud] Summary model failed",
        label,
        result.timedOut
          ? "timed out"
          : (result.spawnErrorMessage ??
              result.stderr.slice(-500) ??
              result.stdout.slice(-500)),
      );
      return null;
    }
    return parseModelOutput(result.stdout);
  }

  if (candidate.provider === "codex") {
    const outputFile = join(
      tmpdir(),
      `paseo-agent-hud-${randomUUID()}.txt`,
    );
    try {
      const run = await runFirstAvailable(
        ["codex", join(homedir(), ".npm-global", "bin", "codex")],
        [
          "exec",
          "--skip-git-repo-check",
          "--ephemeral",
          "--sandbox",
          "read-only",
          "--model",
          candidate.model,
          "--output-last-message",
          outputFile,
          prompt,
        ],
      );
      if (!run) return null;
      const { result } = run;
      if (result.spawnErrorCode || result.timedOut || result.code !== 0) {
        console.error(
          "[agent-hud] Summary model failed",
          label,
          result.timedOut
            ? "timed out"
            : (result.spawnErrorMessage ??
                result.stderr.slice(-500) ??
                result.stdout.slice(-500)),
        );
        return null;
      }
      try {
        return parseModelOutput(await readFile(outputFile, "utf8"));
      } catch {
        return parseModelOutput(result.stdout);
      }
    } finally {
      await rm(outputFile, { force: true }).catch(() => {});
    }
  }

  const run = await runFirstAvailable(
    ["pi", join(homedir(), ".npm-global", "bin", "pi")],
    [
      "--print",
      "--no-tools",
      "--no-session",
      "--thinking",
      "off",
      "--model",
      candidate.model,
      prompt,
    ],
  );
  if (!run) return null;
  const { result } = run;
  if (result.spawnErrorCode || result.timedOut || result.code !== 0) {
    console.error(
      "[agent-hud] Summary model failed",
      label,
      result.timedOut
        ? "timed out"
        : (result.spawnErrorMessage ??
            result.stderr.slice(-500) ??
            result.stdout.slice(-500)),
    );
    return null;
  }
  return parseModelOutput(result.stdout);
}

const CANDIDATE_COOLDOWN_MS = 2 * 60_000;
// Safety expiry for a lease whose winner never called update. This is not a
// refresh interval: it is only checked when a client makes a new claim.
const REFRESH_LEASE_TTL_MS = 60_000;
const RESTED_BYPASS_DEDUPE_MS = 10_000;
const REFRESH_FAILURE_BACKOFF_MS = 2 * 60_000;
const candidateCooldownUntil = new Map<string, number>();
const lastAttemptByKey = new Map<string, number>();
const lastPausedBypassByKey = new Map<string, number>();
const lastPausedBypassMarkerByKey = new Map<string, string>();
const failureBackoffUntilByKey = new Map<string, number>();

interface RefreshLease {
  token: string;
  createdAt: number;
  expiresAt: number;
}

const refreshLeases = new Map<string, RefreshLease>();

function activeRefreshLease(cacheKey: string): RefreshLease | null {
  const lease = refreshLeases.get(cacheKey);
  if (!lease) return null;
  if (lease.expiresAt <= Date.now()) {
    refreshLeases.delete(cacheKey);
    return null;
  }
  return lease;
}

function summaryFromEntry(entry: CacheEntry | undefined): {
  summary: string;
  cached: boolean;
  needsGuidance: boolean;
} {
  return {
    summary: entry?.summary ?? "",
    cached: true,
    needsGuidance: entry?.needsGuidance === true,
  };
}

async function callModel(
  context: string,
  previous: string | null,
  candidates: readonly SummaryCandidate[],
): Promise<ModelOutput | null> {
  const prompt = buildPrompt(context, previous);
  for (const candidate of candidates) {
    const key = candidateKey(candidate);
    if ((candidateCooldownUntil.get(key) ?? 0) > Date.now()) continue;
    if (!(await reserveSummaryCall(candidate.provider))) break;
    const output = await callCandidate(candidate, prompt);
    if (output) {
      candidateCooldownUntil.delete(key);
      return output;
    }
    await recordSummaryFailure(candidate.provider);
    candidateCooldownUntil.set(key, Date.now() + CANDIDATE_COOLDOWN_MS);
  }
  return null;
}

function entryMatchesSelection(entry: CacheEntry | undefined): boolean {
  if (!entry) return false;
  if (entry.selection) return entry.selection === selectionKey();
  // Cache entries written before selection keys existed came from the default
  // OpenCode model; reuse them only while automatic mode is active.
  return (
    selectionKey() === "auto" &&
    (entry.model === undefined || entry.model === DEFAULT_SUMMARY_MODEL)
  );
}

function isPausedState(state: string): boolean {
  const status = state.split(":")[0] ?? "";
  return status.length > 0 && status !== "running" && status !== "initializing";
}

/**
 * When an agent newly comes to rest (e.g. running -> idle after asking a
 * question), let that transition bypass the per-agent min refresh interval
 * once so the guidance flag reflects the latest turn. Routine running
 * refreshes stay throttled.
 */
function isPausedStateChange(existing: CacheEntry | undefined, nextState: string): boolean {
  if (!nextState || !existing?.summary) return false;
  if (!isPausedState(nextState)) return false;
  return existing.state !== nextState;
}

/**
 * Cheap shared-cache read and single-flight coordinator. Clients call this on meaningful
 * lifecycle changes (not on a timer); at most one receives a short lease to fetch history,
 * build a digest, and call agent-summary.update. Everyone else gets the host cache and
 * receives the winner's result over agent-summary.events, so clients never duplicate model
 * calls or race each other on transitions.
 */
export async function claimAgentSummary(
  input: RpcInput<typeof agentSummaryClaimRpc>,
): Promise<{
  summary: string;
  cached: boolean;
  needsGuidance: boolean;
  leaseToken: string | null;
  refreshing: boolean;
}> {
  return serializeKey(input.cacheKey, async () => {
    const store = await loadCache();
    const existing = store[input.cacheKey];
    const base = summaryFromEntry(existing);
    if (activeRefreshLease(input.cacheKey)) {
      return { ...base, leaseToken: null, refreshing: true };
    }
    if (!input.active) {
      return { ...base, leaseToken: null, refreshing: false };
    }

    const now = Date.now();
    const selectionMatches = Boolean(existing && entryMatchesSelection(existing));
    const lastAttempt =
      lastAttemptByKey.get(input.cacheKey) ??
      (selectionMatches && existing ? Date.parse(existing.updatedAt) || 0 : 0);
    const failureBackoff = (failureBackoffUntilByKey.get(input.cacheKey) ?? 0) > now;
    const pausedMarker = input.activityAt
      ? `${input.state}\u0000${input.activityAt}`
      : "";
    const recentPausedBypass =
      now - (lastPausedBypassByKey.get(input.cacheKey) ?? 0) < RESTED_BYPASS_DEDUPE_MS ||
      (pausedMarker.length > 0 &&
        lastPausedBypassMarkerByKey.get(input.cacheKey) === pausedMarker);
    const pausedTransition = isPausedStateChange(existing, input.state);
    const restedTransition = input.justRested && isPausedState(input.state);
    const pausedDue = (pausedTransition || restedTransition) && !recentPausedBypass;
    const throttleMs = configuredMinRefreshSeconds * 1000;
    const throttleExpired = throttleMs <= 0 || now - lastAttempt >= throttleMs;
    const needsFreshContext = !existing?.summary || !selectionMatches || throttleExpired;
    if (failureBackoff || (!pausedDue && !needsFreshContext)) {
      return { ...base, leaseToken: null, refreshing: false };
    }

    const token = randomUUID();
    refreshLeases.set(input.cacheKey, {
      token,
      createdAt: now,
      expiresAt: now + REFRESH_LEASE_TTL_MS,
    });
    if (pausedDue) {
      lastPausedBypassByKey.set(input.cacheKey, now);
      if (pausedMarker.length > 0) {
        lastPausedBypassMarkerByKey.set(input.cacheKey, pausedMarker);
      }
    }
    return { ...base, leaseToken: token, refreshing: true };
  });
}

export async function updateAgentSummary(
  input: RpcInput<typeof agentSummaryRpc>,
  paseo?: SummaryPaseoContext,
): Promise<{ summary: string; cached: boolean; needsGuidance: boolean }> {
  const store = await loadCache();
  const cached = store[input.cacheKey];
  if (
    !input.leaseToken &&
    cached &&
    cached.fingerprint === input.fingerprint &&
    entryMatchesSelection(cached) &&
    cached.summary
  ) {
    return {
      summary: cached.summary,
      cached: true,
      needsGuidance: cached.needsGuidance === true,
    };
  }
  // Cached-only read for older clients / dormant sessions: show whatever summary
  // is already on disk, never spend a model call regenerating it.
  if (!input.refresh) {
    if (cached?.summary) {
      return {
        summary: cached.summary,
        cached: true,
        needsGuidance: cached.needsGuidance === true,
      };
    }
    return { summary: "", cached: true, needsGuidance: false };
  }

  const result = await serializeKey(input.cacheKey, async () => {
    const latest = await loadCache();
    const existing = latest[input.cacheKey];
    let lease: RefreshLease | null = null;
    if (input.leaseToken) {
      const current = activeRefreshLease(input.cacheKey);
      if (!current || current.token !== input.leaseToken) {
        return {
          summary: existing?.summary ?? "",
          needsGuidance: existing?.needsGuidance === true,
        };
      }
      lease = current;
      refreshLeases.delete(input.cacheKey);
    }

    if (
      existing &&
      existing.fingerprint === input.fingerprint &&
      entryMatchesSelection(existing) &&
      existing.summary
    ) {
      if (lease) {
        lastAttemptByKey.set(input.cacheKey, Date.now());
        failureBackoffUntilByKey.delete(input.cacheKey);
      }
      return {
        summary: existing.summary,
        needsGuidance: existing.needsGuidance === true,
      };
    }

    const now = Date.now();
    const selectionMatches = Boolean(existing && entryMatchesSelection(existing));
    if (lease) {
      const attemptedAfterLease =
        (lastAttemptByKey.get(input.cacheKey) ?? 0) > lease.createdAt;
      if (attemptedAfterLease && existing?.summary && selectionMatches) {
        return {
          summary: existing.summary,
          needsGuidance: existing.needsGuidance === true,
        };
      }
      lastAttemptByKey.set(input.cacheKey, now);
    } else {
      const lastAttempt =
        lastAttemptByKey.get(input.cacheKey) ??
        (selectionMatches && existing ? Date.parse(existing.updatedAt) || 0 : 0);
      const recentPausedBypass =
        now - (lastPausedBypassByKey.get(input.cacheKey) ?? 0) < RESTED_BYPASS_DEDUPE_MS;
      const pausedTransition = isPausedStateChange(existing, input.state);
      const restedTransition = input.justRested && isPausedState(input.state);
      const pausedBypass = (pausedTransition || restedTransition) && !recentPausedBypass;
      if (
        selectionMatches &&
        existing?.summary &&
        configuredMinRefreshSeconds > 0 &&
        now - lastAttempt < configuredMinRefreshSeconds * 1000 &&
        !pausedBypass
      ) {
        return {
          summary: existing.summary,
          needsGuidance: existing.needsGuidance === true,
        };
      }
      if (pausedBypass) lastPausedBypassByKey.set(input.cacheKey, now);
      lastAttemptByKey.set(input.cacheKey, now);
    }

    const candidates = await resolveSummaryCandidates(paseo);
    const fresh = await withSlot(() =>
      callModel(input.context, existing?.summary ?? null, candidates),
    );
    if (!fresh) {
      failureBackoffUntilByKey.set(input.cacheKey, Date.now() + REFRESH_FAILURE_BACKOFF_MS);
      const fallback = {
        summary: existing?.summary ?? "",
        needsGuidance: existing?.needsGuidance === true,
      };
      broadcastSummaryUpdate(
        input.cacheKey,
        fallback.summary,
        fallback.needsGuidance,
        existing?.updatedAt,
      );
      return fallback;
    }
    failureBackoffUntilByKey.delete(input.cacheKey);
    const updatedAt = new Date().toISOString();
    latest[input.cacheKey] = {
      summary: fresh.summary,
      fingerprint: input.fingerprint,
      updatedAt,
      model: getSummaryModel(),
      selection: selectionKey(),
      needsGuidance: fresh.needsGuidance,
      ...(input.state ? { state: input.state } : {}),
    };
    await persistCache();
    broadcastSummaryUpdate(
      input.cacheKey,
      fresh.summary,
      fresh.needsGuidance,
      updatedAt,
    );
    return fresh;
  });

  return {
    summary: result.summary,
    cached: false,
    needsGuidance: result.needsGuidance,
  };
}
