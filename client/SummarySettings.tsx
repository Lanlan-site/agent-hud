import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  usePaseo,
  useRpc,
  useSettings,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Modal,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
  SettingsSection,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import {
  displaySettings,
  summarySettings,
  type DisplayTextSize,
} from "../shared/settings";
import { agentSummaryInfoRpc } from "../shared/summary";
import { notifySummaryModelChanged } from "./summaryModelEvents";

const SUPPORTED_PROVIDERS = new Set(["claude", "codex", "opencode", "pi"]);
const SEP = "\u0000";
const AUTOMATIC_LABEL = "Automatic (best available Paseo provider)";

type Theme = PluginSurfaceProps["theme"];

interface ModelOption {
  value: string;
  label: string;
  modelLabel: string;
  searchText: string;
}

interface ModelGroup {
  key: string;
  title: string;
  options: ModelOption[];
}

function encodeSelection(provider: string, model: string): string {
  return provider && model ? `${provider}${SEP}${model}` : "";
}

const TEXT_SIZE_OPTIONS: ReadonlyArray<{ label: string; value: DisplayTextSize }> = [
  { label: "Small", value: "small" },
  { label: "Medium (default)", value: "medium" },
  { label: "Large", value: "large" },
];

function ModelChoice({
  label,
  accessibilityLabel,
  selected,
  theme,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  selected: boolean;
  theme: Theme;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        minHeight: 42,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 8,
        backgroundColor: selected ? theme.colors.surface2 : "transparent",
      }}
    >
      <Text
        numberOfLines={2}
        style={{
          flex: 1,
          color: theme.colors.foreground,
          fontSize: 13,
          lineHeight: 17,
          fontWeight: selected ? "600" : "400",
        }}
      >
        {label}
      </Text>
      {selected ? (
        <Text
          style={{
            color: theme.colors.accent,
            fontSize: 15,
            lineHeight: 18,
            fontWeight: "700",
          }}
        >
          ✓
        </Text>
      ) : null}
    </Pressable>
  );
}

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

  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [minRefreshDraft, setMinRefreshDraft] = useState(String(savedMinRefresh));
  const [dailyLimitDraft, setDailyLimitDraft] = useState(String(savedDailyLimit));

  useEffect(() => {
    if (settings.status !== "ready") return;
    setMinRefreshDraft(String(settings.values.minRefreshSeconds));
    setDailyLimitDraft(String(settings.values.dailyCallLimit));
  }, [settings.status, savedMinRefresh, savedDailyLimit]);

  const { options, groups } = useMemo(() => {
    const all: ModelOption[] = [
      {
        value: "",
        label: AUTOMATIC_LABEL,
        modelLabel: AUTOMATIC_LABEL,
        searchText: "automatic best available paseo provider",
      },
    ];
    const builtGroups: ModelGroup[] = [];
    const seen = new Set<string>();
    for (const entry of snapshot.data?.entries ?? []) {
      if (entry.enabled === false || entry.status !== "ready") continue;
      if (!SUPPORTED_PROVIDERS.has(entry.provider)) continue;
      const providerLabel = entry.label ?? entry.provider;
      const selectable = (entry.models ?? []).filter(
        (model) => (model as { isSelectable?: boolean }).isSelectable !== false,
      );
      const labelCounts = new Map<string, number>();
      for (const model of selectable) {
        const label = model.label ?? model.id;
        labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      }
      const groupOptions: ModelOption[] = [];
      for (const model of selectable) {
        const encoded = encodeSelection(entry.provider, model.id);
        if (seen.has(encoded)) continue;
        seen.add(encoded);
        const baseLabel = model.label ?? model.id;
        // Disambiguate identical labels exposed through different routes in one provider.
        const modelLabel =
          (labelCounts.get(baseLabel) ?? 0) > 1 ? `${baseLabel} · ${model.id}` : baseLabel;
        const option: ModelOption = {
          value: encoded,
          label: `${providerLabel} · ${modelLabel}`,
          modelLabel,
          searchText: `${providerLabel} ${modelLabel} ${model.id}`.toLowerCase(),
        };
        all.push(option);
        groupOptions.push(option);
      }
      if (groupOptions.length > 0) {
        builtGroups.push({
          key: entry.provider,
          title: `${providerLabel} (${groupOptions.length})`,
          options: groupOptions,
        });
      }
    }
    if (value && !seen.has(value)) {
      const fallbackLabel = `${savedProvider} · ${savedModel}`;
      const option: ModelOption = {
        value,
        label: fallbackLabel,
        modelLabel: savedModel,
        searchText: fallbackLabel.toLowerCase(),
      };
      all.push(option);
      builtGroups.push({
        key: `selected:${savedProvider}`,
        title: `${savedProvider} (selected)`,
        options: [option],
      });
    }
    return { options: all, groups: builtGroups };
  }, [snapshot.data, value, savedProvider, savedModel]);

  const selectedLabel =
    options.find((option) => option.value === value)?.label ??
    (value ? `${savedProvider} · ${savedModel}` : AUTOMATIC_LABEL);
  const normalizedQuery = modelQuery.trim().toLowerCase();
  const showAutomatic =
    normalizedQuery.length === 0 || options[0]?.searchText.includes(normalizedQuery) === true;
  const visibleGroups = useMemo(
    () =>
      groups
        .map((group) => ({
          ...group,
          options: normalizedQuery
            ? group.options.filter((option) => option.searchText.includes(normalizedQuery))
            : group.options,
        }))
        .filter((group) => group.options.length > 0),
    [groups, normalizedQuery],
  );

  const select = useCallback(
    (next: string) => {
      if (settings.status !== "ready") return;
      const commit = (values: typeof settings.values) => {
        void settings
          .save(values, settings.revision)
          .then((saved) => {
            if (saved) notifySummaryModelChanged();
          });
      };
      if (!next) {
        commit({ ...settings.values, provider: "", model: "" });
        return;
      }
      const index = next.indexOf(SEP);
      if (index <= 0) return;
      commit({
        ...settings.values,
        provider: next.slice(0, index),
        model: next.slice(index + SEP.length),
      });
    },
    [settings],
  );

  const chooseModel = useCallback(
    (next: string) => {
      select(next);
      setModelPickerOpen(false);
      setModelQuery("");
    },
    [select],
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
          <SettingsRow
            label="Summary model"
            hint="Automatic tries your enabled Paseo providers (Claude, Codex, OpenCode, Pi), preferring small/fast models and following Paseo's metadata-generation provider list when you have set one. Pick a model to override it for this host."
            error={settings.saveError}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Summary model: ${selectedLabel}`}
              disabled={!ready || settings.saving}
              onPress={() => {
                setModelQuery("");
                setModelPickerOpen(true);
              }}
              style={{
                minHeight: 34,
                maxWidth: 280,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface2,
                opacity: !ready || settings.saving ? 0.5 : 1,
              }}
            >
              <Text
                numberOfLines={1}
                style={{
                  flexShrink: 1,
                  color: theme.colors.foreground,
                  fontSize: 13,
                  lineHeight: 17,
                }}
              >
                {selectedLabel}
              </Text>
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: 12,
                  lineHeight: 15,
                }}
              >
                ▾
              </Text>
            </Pressable>
          </SettingsRow>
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
      <Modal
        title="Summary model"
        icon={<Icon name="Sparkles" size={18} color={theme.colors.foreground} />}
        open={modelPickerOpen}
        onOpenChange={(open) => {
          setModelPickerOpen(open);
          if (!open) setModelQuery("");
        }}
      >
        <Modal.Content scrollable={false} style={{ flex: 1, minHeight: 0, gap: 10 }}>
          <TextInput
            value={modelQuery}
            onChangeText={setModelQuery}
            placeholder="Search models and providers"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            accessibilityLabel="Search summary models"
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface2,
              color: theme.colors.foreground,
              fontSize: 13,
              lineHeight: 18,
            }}
          />
          <ScrollView
            style={{ flex: 1, minHeight: 0 }}
            contentContainerStyle={{ paddingBottom: 16 }}
            keyboardShouldPersistTaps="handled"
          >
            {showAutomatic ? (
              <ModelChoice
                label={AUTOMATIC_LABEL}
                accessibilityLabel={AUTOMATIC_LABEL}
                selected={value === ""}
                theme={theme}
                onPress={() => chooseModel("")}
              />
            ) : null}
            {visibleGroups.map((group) => (
              <View key={group.key} style={{ marginTop: 8 }}>
                <Text
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
                    lineHeight: 14,
                    fontWeight: "600",
                  }}
                >
                  {group.title}
                </Text>
                {group.options.map((option) => (
                  <ModelChoice
                    key={option.value}
                    label={option.label}
                    accessibilityLabel={option.label}
                    selected={option.value === value}
                    theme={theme}
                    onPress={() => chooseModel(option.value)}
                  />
                ))}
              </View>
            ))}
            {!showAutomatic && visibleGroups.length === 0 ? (
              <Text
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 16,
                  color: theme.colors.foregroundMuted,
                  fontSize: 12,
                  lineHeight: 16,
                }}
              >
                No models match “{modelQuery.trim()}”.
              </Text>
            ) : null}
          </ScrollView>
        </Modal.Content>
      </Modal>
    </View>
  );
}
