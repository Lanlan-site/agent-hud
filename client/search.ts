import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentRef } from "@getpaseo/plugin/client";
import {
  forEachAgentHistoryPage,
  sanitizeDisplayText,
  type TimelineEntry,
} from "./activity";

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
// Keep only a small working set of parsed transcripts in memory. Mobile clients have tight
// JS heaps, and a search only scans one agent per worker at a time.
const MAX_CACHED_AGENTS = 4;
const MAX_HISTORY_ENTRIES = 200;
const CONCURRENCY = 4;
const DEBOUNCE_MS = 180;

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry>>();

function cacheGet(key: string): CacheEntry | undefined {
  const existing = cache.get(key);
  if (!existing) return undefined;
  // Refresh recency for the LRU working set.
  cache.delete(key);
  cache.set(key, existing);
  return existing;
}

function cacheSet(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHED_AGENTS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Drop parsed transcript pages held for conversation search (e.g. when the view unmounts). */
export function clearTranscriptSearchCache(): void {
  cache.clear();
  inflight.clear();
}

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

function buildBlocks(entries: readonly TimelineEntry[]): SearchBlock[] {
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
  const existing = cacheGet(key);
  const now = Date.now();
  const ttl = existing?.failed ? FAILURE_TTL_MS : CACHE_TTL_MS;
  if (existing && now - existing.fetchedAt < ttl) return existing;
  const running = inflight.get(key);
  if (running) return running;
  const promise = (async () => {
    try {
      const blocks: SearchBlock[] = [];
      let loaded = true;
      try {
        loaded = await forEachAgentHistoryPage(
          hostId,
          agentId,
          MAX_HISTORY_ENTRIES,
          (entries) => {
            blocks.push(...buildBlocks(entries));
          },
        );
      } catch {
        loaded = false;
      }
      const entry: CacheEntry = loaded
        ? { fetchedAt: Date.now(), blocks }
        : { fetchedAt: Date.now(), blocks: [], failed: true };
      cacheSet(key, entry);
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
  const collapsed = sanitizeDisplayText(text)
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
  const from = start > 0 && start < collapsed.length ? adjustForSurrogate(collapsed, start, -1) : start;
  const to = end < collapsed.length ? adjustForSurrogate(collapsed, end, 1) : end;
  return `${from > 0 ? "…" : ""}${collapsed.slice(from, to).trim()}${
    to < collapsed.length ? "…" : ""
  }`;
}

/** Avoid slicing through a UTF-16 surrogate pair (common in tool output with emoji). */
function adjustForSurrogate(text: string, index: number, direction: -1 | 1): number {
  const code = text.charCodeAt(index);
  if (Number.isNaN(code)) return index;
  if (direction < 0 && index > 0 && code >= 0xdc00 && code <= 0xdfff) {
    return index - 1;
  }
  if (direction > 0 && index < text.length && code >= 0xd800 && code <= 0xdbff) {
    return index + 1;
  }
  return index;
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
    if (!best || hits > best.hits) best = { block, hits };
  }
  if (!best) return null;
  return {
    role: best.block.role,
    snippet: makeSnippet(best.block.text, tokens),
    hits: best.hits,
  };
}

function errorDetail(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ? `${error.message}\n${error.stack}`.slice(0, 4000) : error.message;
  }
  return String(error).slice(0, 4000);
}

export interface TranscriptSearchState {
  searching: boolean;
  matches: Record<string, TranscriptMatch>;
}

/**
 * Build the match update in its own call so the deferred React updater closes over this
 * invocation's `key` parameter instead of the worker loop's block-scoped `ref`. Hermes can
 * otherwise share that loop binding and read `undefined` when React runs the updater later.
 */
function matchUpdate(
  key: string,
  match: TranscriptMatch,
): (previous: TranscriptSearchState) => TranscriptSearchState {
  return (previous) => ({
    searching: previous.searching,
    matches: { ...previous.matches, [key]: match },
  });
}

export function useTranscriptSearch(
  agents: readonly AgentRef[],
  rawQuery: string,
  onError?: (message: string, detail?: string) => void,
): TranscriptSearchState {
  const tokens = useMemo(() => tokenizeQuery(rawQuery), [rawQuery]);
  const tokenKey = tokens.join("\u0000");
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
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

  useEffect(
    () => () => {
      clearTranscriptSearchCache();
    },
    [],
  );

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
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const queue = [...agentsRef.current];
          const worker = async () => {
            while (!cancelled) {
              const ref = queue.shift();
              if (!ref) return;
              try {
                const match = await searchAgentTranscript(ref, searchTokens);
                if (cancelled || !match) continue;
                setState(matchUpdate(ref.key, match));
              } catch (error) {
                onErrorRef.current?.("Transcript search failed for one agent", errorDetail(error));
              }
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()),
          );
        } catch (error) {
          onErrorRef.current?.("Transcript search failed", errorDetail(error));
        } finally {
          if (!cancelled) setState((prev) => ({ ...prev, searching: false }));
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, tokenKey, agentsKey]);

  return state;
}
