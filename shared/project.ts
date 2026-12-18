import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const projectIconRpc = defineRpc({
  name: "project.icon",
  input: z.object({
    key: z.string().min(1).max(500),
    displayName: z.string().max(300).nullable().optional(),
    rootPath: z.string().max(1000).nullable().optional(),
    projectId: z.string().max(400).nullable().optional(),
  }),
  output: z.object({
    name: z.string(),
    dataUrl: z.string().nullable(),
  }),
});

export interface ProjectLabelInput {
  displayName?: string | null;
  rootPath?: string | null;
  projectId?: string | null;
}

export interface ProjectReference extends ProjectLabelInput {
  name: string;
  domain: string | null;
}

function basename(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

export function resolveProjectReference(input: ProjectLabelInput): ProjectReference {
  const display = (input.displayName ?? "").trim();
  const root = (input.rootPath ?? "").trim();
  const id = (input.projectId ?? "").trim();

  let raw = display || basename(root) || basename(id) || "Project";
  if (raw.includes("/")) raw = raw.split("/").filter(Boolean).pop() || raw;
  if (/^(prj_|remote:)/i.test(raw)) raw = basename(root) || "Project";
  const cleaned = raw.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim() || "Project";
  const name = cleaned.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  const domain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(display) ? display : null;

  return {
    displayName: display || null,
    rootPath: root || null,
    projectId: id || null,
    name,
    domain,
  };
}
