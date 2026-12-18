import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const modelIconRpc = defineRpc({
  name: "model.icon",
  input: z.object({
    family: z.string().min(1).max(64),
  }),
  output: z.object({
    dataUrl: z.string().nullable(),
  }),
});

export interface ModelFamilyInfo {
  key: string;
  label: string;
  color: string;
  domain: string | null;
  paseoProvider: string | null;
}

const CLAUDE: ModelFamilyInfo = {
  key: "claude",
  label: "Claude",
  color: "#D97757",
  domain: "claude.ai",
  paseoProvider: "claude",
};

const OPENAI: ModelFamilyInfo = {
  key: "openai",
  label: "OpenAI",
  color: "#10A37F",
  domain: "openai.com",
  paseoProvider: "codex",
};

const DEEPSEEK: ModelFamilyInfo = {
  key: "deepseek",
  label: "DeepSeek",
  color: "#4D6BFE",
  domain: "deepseek.com",
  paseoProvider: null,
};

const GEMINI: ModelFamilyInfo = {
  key: "gemini",
  label: "Gemini",
  color: "#4285F4",
  domain: "gemini.google.com",
  paseoProvider: null,
};

const QWEN: ModelFamilyInfo = {
  key: "qwen",
  label: "Qwen",
  color: "#615CED",
  domain: "qwen.ai",
  paseoProvider: null,
};

const MINIMAX: ModelFamilyInfo = {
  key: "minimax",
  label: "MiniMax",
  color: "#E2166B",
  domain: "minimax.io",
  paseoProvider: null,
};

const GLM: ModelFamilyInfo = {
  key: "glm",
  label: "GLM",
  color: "#2563EB",
  domain: "z.ai",
  paseoProvider: null,
};

export const MODEL_FAMILIES: Readonly<Record<string, ModelFamilyInfo>> = {
  claude: CLAUDE,
  openai: OPENAI,
  deepseek: DEEPSEEK,
  gemini: GEMINI,
  qwen: QWEN,
  minimax: MINIMAX,
  glm: GLM,
};

export interface ResolvedModelFamily {
  family: ModelFamilyInfo | null;
  hostProvider: string;
}

export function resolveModelFamily(provider: string, model: string | null): ResolvedModelFamily {
  const hostProvider = provider.split("/")[0]?.trim().toLowerCase() || provider.trim().toLowerCase();
  const text = `${model ?? ""} ${provider}`.toLowerCase();

  let family: ModelFamilyInfo | null = null;
  if (/claude|anthropic/.test(text)) family = CLAUDE;
  else if (/deepseek/.test(text)) family = DEEPSEEK;
  else if (/gemini|google/.test(text)) family = GEMINI;
  else if (/qwen/.test(text)) family = QWEN;
  else if (/minimax/.test(text)) family = MINIMAX;
  else if (/\bglm\b|zhipu/.test(text)) family = GLM;
  else if (/gpt|openai|codex|\bo[134]\b/.test(text)) family = OPENAI;

  return { family, hostProvider };
}
