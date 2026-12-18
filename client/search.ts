import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentRef } from "@getpaseo/plugin/client";
import { fetchAgentHistory, type TimelineEntry } from "./activity";

export interface TranscriptMatch {
  role: "user" | "assistant" | "tool" | "error";
  snippet: string;
  hits: number;
}

interface SearchBlock {
  role: TranscriptMatch["role"];
  text: string;
}

interface CacheEntry {
  fetchedAt: number;
  blocks: SearchBlock[];
  failed?: boolean;
}

const CACHE_TTL_MS = 20_000;
const FAILURE_TTL_MS = 5_000;
const MAX_ENTRIES = 200;
const CONCURRENCY = 4;
const DEBOUNCE_MS = 180;

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry>>();

/** Split a query into deduplicated lowercase tokens; supports quoted phrases. */
export function tokenizeQuery(raw: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const pattern = /"([^"]+)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const piece = (match[1] ?? match[2] ?? "").trim().toLowerCase();
    if (!piece || seen.has(piece)) continue;
    seen.add(piece);
    tokens.push(piece);
  }
  return tokens;
}

export function matchesSearchText(text: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const lower = text.toLowerCase();
  return tokens.every((token) => lower.includes(token));
}

type ToolCallItem = Extract<TimelineEntry["item"], { type: "tool_call" }>;

function toolSearchText(item: ToolCallItem): string {
  const parts: string[] = [];
  if (item.name) parts.push(item.name);
  const detail = item.detail as unknown as Record<string, unknown> | null | undefined;
  if (detail) {
    for (const key of [
      "command",
      "filePath",
      "query",
      "url",
      "branchName",
      "description",
      "label",
      "text",
    ]) {
      const value = detail[key];
      if (typeof value === "string" && value.trim()) parts.push(value.trim());
    }
  }
  return parts.join(" · ");
}

function buildBlocks(entries: readonly TimelineEntry[] | null): SearchBlock[] {
  if (!entries) return [];
  const blocks: SearchBlock[] = [];
  for (const entry of entries) {
    const item = entry.item;
    if (item.type === "user_message" || item.type === "assistant_message") {
      const text = (item.text ?? "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .trim();
      if (text) {
        blocks.push({
          role: item.type === "user_message" ? "user" : "assistant",
          text,
        });
      }
    } else if (item.type === "tool_call") {
      const text = toolSearchText(item);
      if (text) blocks.push({ role: "tool", text });
    } else if (item.type === "error") {
      const text = (item.message ?? "").trim();
      if (text) blocks.push({ role: "error", text });
    } else if (item.type === "notification") {
      const text = (item.message ?? "").trim();
      if (text) blocks.push({ role: "assistant", text });
    }
  }
  return blocks;
}

async function loadBlocks(hostId: string, agentId: string): Promise<CacheEntry> {
  const key = `${hostId}:${agentId}`;
  const existing = cache.get(key);
  const now = Date.now();
  const ttl = existing?.failed ? FAILURE_TTL_MS : CACHE_TTL_MS;
  if (existing && now - existing.fetchedAt < ttl) return existing;
  const running = inflight.get(key);
  if (running) return running;
  const promise = (async () => {
    try {
      const entries = await fetchAgentHistory(hostId, agentId, MAX_ENTRIES);
      const entry: CacheEntry = entries
        ? { fetchedAt: Date.now(), blocks: buildBlocks(entries) }
        : { fetchedAt: Date.now(), blocks: [], failed: true };
      cache.set(key, entry);
      return entry;
    } catch {
      const entry: CacheEntry = { fetchedAt: Date.now(), blocks: [], failed: true };
      cache.set(key, entry);
      return entry;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return promise;
}

function countHits(lower: string, tokens: readonly string[]): number {
  let hits = 0;
  for (const token of tokens) {
    let from = 0;
    while (true) {
      const index = lower.indexOf(token, from);
      if (index < 0) break;
      hits += 1;
      from = index + token.length;
    }
  }
  return hits;
}

function makeSnippet(text: string, tokens: readonly string[]): string {
  const collapsed = text
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length <= 180) return collapsed;
  const lower = collapsed.toLowerCase();
  let first = -1;
  for (const token of tokens) {
    const index = lower.indexOf(token);
    if (index >= 0 && (first < 0 || index < first)) first = index;
  }
  const start = Math.max(0, Math.max(0, first) - 55);
  const end = Math.min(collapsed.length, start + 180);
  return `${start > 0 ? "…" : ""}${collapsed.slice(start, end).trim()}${
    end < collapsed.length ? "…" : ""
  }`;
}

async function searchAgentTranscript(
  ref: AgentRef,
  tokens: readonly string[],
): Promise<TranscriptMatch | null> {
  const entry = await loadBlocks(ref.hostId, ref.id);
  if (entry.blocks.length === 0) return null;
  let best: { block: SearchBlock; hits: number } | null = null;
  for (const block of entry.blocks) {
    const lower = block.text.toLowerCase();
    if (!tokens.every((token) => lower.includes(token))) continue;
    const hits = countHits(lower, tokens);
    if (!best || hits >= best.hits) best = { block, hits };
  }
  if (!best) return null;
  return {
    role: best.block.role,
    snippet: makeSnippet(best.block.text, tokens),
    hits: best.hits,
  };
}

export interface TranscriptSearchState {
  searching: boolean;
  matches: Record<string, TranscriptMatch>;
}

export function useTranscriptSearch(
  agents: readonly AgentRef[],
  rawQuery: string,
): TranscriptSearchState {
  const tokens = useMemo(() => tokenizeQuery(rawQuery), [rawQuery]);
  const tokenKey = tokens.join("\u0000");
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const agentsKey = useMemo(
    () =>
      agents
        .map((ref) => `${ref.hostId}:${ref.id}`)
        .sort()
        .join("\u0001"),
    [agents],
  );
  const enabled = rawQuery.trim().length >= 2 && tokens.length > 0;
  const [state, setState] = useState<TranscriptSearchState>({
    searching: false,
    matches: {},
  });

  useEffect(() => {
    if (!enabled) {
      setState((prev) =>
        prev.searching || Object.keys(prev.matches).length > 0
          ? { searching: false, matches: {} }
          : prev,
      );
      return;
    }
    let cancelled = false;
    setState({ searching: true, matches: {} });
    const searchTokens = tokenKey.length > 0 ? tokenKey.split("\u0000") : [];
    const timer = setTimeout(async () => {
      const queue = [...agentsRef.current];
      const worker = async () => {
        while (!cancelled) {
          const ref = queue.shift();
          if (!ref) return;
          const match = await searchAgentTranscript(ref, searchTokens);
          if (cancelled || !match) continue;
          setState((prev) => ({
            searching: prev.searching,
            matches: { ...prev.matches, [ref.key]: match },
          }));
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()),
      );
      if (!cancelled) setState((prev) => ({ ...prev, searching: false }));
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, tokenKey, agentsKey]);

  return state;
}
