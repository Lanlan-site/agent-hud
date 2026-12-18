import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import {
  usePaseo,
  useRpc,
  useSettings,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import {
  displaySettings,
  summarySettings,
  type DisplayTextSize,
} from "../shared/settings";
import { agentSummaryInfoRpc } from "../shared/summary";

const SUPPORTED_PROVIDERS = new Set(["claude", "codex", "opencode", "pi"]);
const SEP = "\u0000";

function encodeSelection(provider: string, model: string): string {
  return provider && model ? `${provider}${SEP}${model}` : "";
}

const TEXT_SIZE_OPTIONS: ReadonlyArray<{ label: string; value: DisplayTextSize }> = [
  { label: "Small", value: "small" },
  { label: "Medium (default)", value: "medium" },
  { label: "Large", value: "large" },
];

export function SummarySettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(summarySettings);
  const display = useSettings(displaySettings);
  const paseo = usePaseo();
  const snapshot = useQuery({
    queryKey: ["agent-hud", "summary-models"],
    queryFn: () => paseo.providers.snapshot(),
    staleTime: 60_000,
    retry: false,
  });

  const infoRpc = useRpc(agentSummaryInfoRpc);
  const info = useQuery({
    queryKey: ["agent-hud", "summary-info"],
    queryFn: () => infoRpc({}),
    staleTime: 10_000,
    refetchInterval: 10_000,
    retry: false,
  });

  const savedProvider = settings.status === "ready" ? settings.values.provider : "";
  const savedModel = settings.status === "ready" ? settings.values.model : "";
  const savedMinRefresh = settings.status === "ready" ? settings.values.minRefreshSeconds : 300;
  const savedDailyLimit = settings.status === "ready" ? settings.values.dailyCallLimit : 200;
  const value = encodeSelection(savedProvider, savedModel);

  const [minRefreshDraft, setMinRefreshDraft] = useState(String(savedMinRefresh));
  const [dailyLimitDraft, setDailyLimitDraft] = useState(String(savedDailyLimit));

  useEffect(() => {
    if (settings.status !== "ready") return;
    setMinRefreshDraft(String(settings.values.minRefreshSeconds));
    setDailyLimitDraft(String(settings.values.dailyCallLimit));
  }, [settings.status, savedMinRefresh, savedDailyLimit]);

  const options = useMemo(() => {
    const list: Array<{ label: string; value: string }> = [
      { label: "Automatic (best available Paseo provider)", value: "" },
    ];
    const seen = new Set<string>();
    for (const entry of snapshot.data?.entries ?? []) {
      if (entry.enabled === false || entry.status !== "ready") continue;
      if (!SUPPORTED_PROVIDERS.has(entry.provider)) continue;
      for (const model of entry.models ?? []) {
        const encoded = encodeSelection(entry.provider, model.id);
        if (seen.has(encoded)) continue;
        seen.add(encoded);
        list.push({
          label: `${entry.label ?? entry.provider} · ${model.label ?? model.id}`,
          value: encoded,
        });
      }
    }
    if (value && !seen.has(value)) {
      list.push({ label: `${savedProvider} · ${savedModel}`, value });
    }
    return list;
  }, [snapshot.data, value, savedProvider, savedModel]);

  const select = useCallback(
    (next: string) => {
      if (settings.status !== "ready") return;
      if (!next) {
        void settings.save(
          { ...settings.values, provider: "", model: "" },
          settings.revision,
        );
        return;
      }
      const index = next.indexOf(SEP);
      if (index <= 0) return;
      void settings.save(
        {
          ...settings.values,
          provider: next.slice(0, index),
          model: next.slice(index + SEP.length),
        },
        settings.revision,
      );
    },
    [settings],
  );

  const parsedMinRefresh = Number(minRefreshDraft);
  const parsedDailyLimit = Number(dailyLimitDraft);
  const limitsValid =
    Number.isInteger(parsedMinRefresh) &&
    parsedMinRefresh >= 0 &&
    parsedMinRefresh <= 86400 &&
    Number.isInteger(parsedDailyLimit) &&
    parsedDailyLimit >= 0 &&
    parsedDailyLimit <= 100000;
  const limitsDirty =
    limitsValid &&
    (parsedMinRefresh !== savedMinRefresh || parsedDailyLimit !== savedDailyLimit);

  const saveLimits = useCallback(() => {
    if (settings.status !== "ready" || !limitsValid) return;
    void settings.save(
      {
        ...settings.values,
        minRefreshSeconds: parsedMinRefresh,
        dailyCallLimit: parsedDailyLimit,
      },
      settings.revision,
    );
  }, [settings, limitsValid, parsedMinRefresh, parsedDailyLimit]);

  const ready = settings.status === "ready";
  const textSize: DisplayTextSize =
    display.status === "ready" ? display.values.textSize : "medium";
  const selectTextSize = useCallback(
    (next: DisplayTextSize) => {
      if (display.status !== "ready") return;
      void display.save({ ...display.values, textSize: next }, display.revision);
    },
    [display],
  );
  const usage = info.data?.usage;
  const usageText = usage
    ? `${usage.calls}${usage.limit > 0 ? ` / ${usage.limit}` : ""} model calls today` +
      (usage.failures > 0 ? ` · ${usage.failures} failed` : "")
    : "Loading usage…";
  const byProviderText =
    usage && Object.keys(usage.byProvider).length > 0
      ? Object.entries(usage.byProvider)
          .map(([provider, count]) => `${provider} ${count}`)
          .join(" · ")
      : "None yet today";

  return (
    <View style={{ gap: 12 }}>
      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSelect
            label="Sidebar text size"
            hint="Scales the summary, status, and meta text in the Agents sidebar. Stored per device."
            value={textSize}
            options={TEXT_SIZE_OPTIONS}
            onValueChange={selectTextSize}
            disabled={display.status !== "ready" || display.saving}
            error={display.saveError}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Summaries">
        <SettingsCard>
          <SettingsSelect
            label="Summary model"
            hint="Automatic tries your enabled Paseo providers (Claude, Codex, OpenCode, Pi), preferring small/fast models and following Paseo's metadata-generation provider list when you have set one. Pick a model to override it for this host."
            value={value}
            options={options}
            onValueChange={select}
            disabled={!ready || settings.saving}
            error={settings.saveError}
          />
          <SettingsInput
            key={`refresh:${ready ? settings.revision : "loading"}:${savedMinRefresh}`}
            label="Minimum seconds between updates per agent"
            hint="Cost guard. An agent that already has a summary is refreshed at most this often (default 300). Set 0 to disable."
            initialValue={String(savedMinRefresh)}
            onChangeText={setMinRefreshDraft}
            disabled={!ready || settings.saving}
            error={limitsValid ? null : "Enter a whole number from 0 to 86400."}
          />
          <SettingsInput
            key={`limit:${ready ? settings.revision : "loading"}:${savedDailyLimit}`}
            label="Maximum model calls per UTC day"
            hint="Host-wide cost cap across all automatic and explicit summary calls (default 200). 0 disables the cap."
            initialValue={String(savedDailyLimit)}
            onChangeText={setDailyLimitDraft}
            disabled={!ready || settings.saving}
            error={limitsValid ? null : "Enter a whole number from 0 to 100000."}
          />
          <SettingsAction
            label="Summary cost limits"
            actionLabel={settings.saving ? "Saving…" : "Save limits"}
            disabled={!ready || settings.saving || !limitsDirty}
            onPress={saveLimits}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Usage">
        <SettingsCard>
          <SettingsRow label={`Today (${usage?.day ?? "UTC"})`}>
            <Text style={{ color: theme.colors.foreground }}>{usageText}</Text>
          </SettingsRow>
          <SettingsRow label="By provider">
            <Text style={{ color: theme.colors.foregroundMuted }}>{byProviderText}</Text>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
