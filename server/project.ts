import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { env } from "node:process";
import type { RpcInput } from "@getpaseo/plugin";
import type { modelIconRpc } from "../shared/model";
import { MODEL_FAMILIES } from "../shared/model";
import type { projectIconRpc } from "../shared/project";
import { resolveProjectReference } from "../shared/project";

interface ProjectIconCacheEntry {
  signature: string;
  name: string;
  dataUrl: string | null;
  fetchedAt: string;
}

type ProjectIconCache = Record<string, ProjectIconCacheEntry>;

const DAY_MS = 24 * 60 * 60 * 1000;
const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const TMP_ICON_DATA_URL =
  "data:image/png;base64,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";

const LOCAL_ICON_CANDIDATES = [
  "brand/icon-512.png",
  "brand/icon-192.png",
  "public/favicon.png",
  "public/icon.png",
  "public/apple-touch-icon.png",
  "public/favicon.jpg",
  "app/icon.png",
  "src/app/icon.png",
  "static/favicon.png",
  "favicon.png",
  "apple-touch-icon.png",
  "brand/logo.png",
];

let cache: ProjectIconCache | null = null;
let loadPromise: Promise<ProjectIconCache> | null = null;
let saveChain: Promise<void> = Promise.resolve();

function cachePath(): string {
  const home = env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "agent-hud-projects.json");
}

async function loadCache(): Promise<ProjectIconCache> {
  if (cache) return cache;
  if (!loadPromise) {
    loadPromise = (async () => {
      let loaded: ProjectIconCache = {};
      try {
        const raw = await readFile(cachePath(), "utf8");
        const parsed = JSON.parse(raw) as { entries?: unknown };
        const entries =
          parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object"
            ? (parsed.entries as Record<string, unknown>)
            : {};
        for (const [key, value] of Object.entries(entries)) {
          if (!value || typeof value !== "object") continue;
          const entry = value as Partial<ProjectIconCacheEntry>;
          if (typeof entry.name !== "string" || typeof entry.signature !== "string") continue;
          if (typeof entry.fetchedAt !== "string" || !Number.isFinite(Date.parse(entry.fetchedAt))) {
            continue;
          }
          if (entry.dataUrl !== null && typeof entry.dataUrl !== "string") continue;
          loaded[key] = {
            signature: entry.signature,
            name: entry.name,
            dataUrl: entry.dataUrl ?? null,
            fetchedAt: entry.fetchedAt,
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
        "[agent-hud] Failed to persist project icons",
        error instanceof Error ? error.message : String(error),
      );
    });
  return saveChain;
}

async function readLocalIcon(rootPath: string | null): Promise<string | null> {
  if (!rootPath) return null;
  const root = resolve(rootPath);
  for (const relativePath of LOCAL_ICON_CANDIDATES) {
    const file = resolve(root, relativePath);
    if (file !== root && !file.startsWith(`${root}${sep}`)) continue;
    const mimeType = MIME_BY_EXTENSION[extname(file).toLowerCase()];
    if (!mimeType) continue;
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size === 0 || info.size > 400_000) continue;
      const bytes = await readFile(file);
      return `data:${mimeType};base64,${bytes.toString("base64")}`;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

async function fetchDomainFavicon(domain: string): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(
      `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`,
      {
        signal: controller.signal,
        headers: { "user-agent": "Mozilla/5.0 (compatible; Paseo Agent HUD)" },
      },
    );
    if (!response.ok) return null;
    const mimeType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    if (!mimeType || !mimeType.startsWith("image/") || mimeType.includes("svg")) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 300_000) return null;
    return `data:${mimeType};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function resolveModelIcon(
  input: RpcInput<typeof modelIconRpc>,
): Promise<{ dataUrl: string | null }> {
  const familyKey = input.family.trim().toLowerCase();
  const family = MODEL_FAMILIES[familyKey] ?? null;
  const key = `model:${familyKey}`;
  const signature = `model-v1|${family?.domain ?? ""}`;
  const store = await loadCache();
  const existing = store[key];
  if (existing && existing.signature === signature) {
    const age = Date.now() - Date.parse(existing.fetchedAt);
    const maxAge = existing.dataUrl ? 7 * DAY_MS : 6 * 60 * 60 * 1000;
    if (age >= 0 && age < maxAge) {
      return { dataUrl: existing.dataUrl };
    }
  }
  const dataUrl = family?.domain ? await fetchDomainFavicon(family.domain) : null;
  store[key] = {
    signature,
    name: family?.label ?? familyKey,
    dataUrl,
    fetchedAt: new Date().toISOString(),
  };
  await persistCache();
  return { dataUrl };
}

export async function resolveProjectIcon(
  input: RpcInput<typeof projectIconRpc>,
): Promise<{ name: string; dataUrl: string | null }> {
  const reference = resolveProjectReference(input);
  const signature = `v2|${input.displayName ?? ""}|${input.rootPath ?? ""}|${input.projectId ?? ""}`;
  const store = await loadCache();
  const existing = store[input.key];
  if (existing && existing.signature === signature && existing.name === reference.name) {
    const age = Date.now() - Date.parse(existing.fetchedAt);
    const maxAge = existing.dataUrl ? 7 * DAY_MS : 6 * 60 * 60 * 1000;
    if (age >= 0 && age < maxAge) {
      return { name: existing.name, dataUrl: existing.dataUrl };
    }
  }

  const displayName = (input.displayName ?? "").trim().toLowerCase();
  const rootPath = (input.rootPath ?? "").replace(/[\\/]+$/g, "").toLowerCase();
  const isTmpProject = displayName === "tmp" || displayName === "/tmp" || rootPath === "/tmp";
  const local = await readLocalIcon(input.rootPath ?? null);
  const dataUrl =
    local ??
    (isTmpProject ? TMP_ICON_DATA_URL : null) ??
    (reference.domain ? await fetchDomainFavicon(reference.domain) : null);
  store[input.key] = {
    signature,
    name: reference.name,
    dataUrl,
    fetchedAt: new Date().toISOString(),
  };
  await persistCache();
  return { name: reference.name, dataUrl };
}
