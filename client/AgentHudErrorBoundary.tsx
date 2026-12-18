import type { PluginTheme } from "@getpaseo/plugin";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

interface AgentHudErrorBoundaryProps {
  theme: PluginTheme;
  onError(error: Error, componentStack: string | null): void;
  children: ReactNode;
}

interface AgentHudErrorBoundaryState {
  error: string | null;
}

/**
 * Keeps an unexpected view error inside Agent HUD instead of replacing the whole sidebar
 * with Paseo's "Sidebar view failed to load" placeholder. Retrying remounts the view with
 * fresh local state, which also clears the search query if the error happened while searching.
 */
export class AgentHudErrorBoundary extends Component<
  AgentHudErrorBoundaryProps,
  AgentHudErrorBoundaryState
> {
  state: AgentHudErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): AgentHudErrorBoundaryState {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError(error, info.componentStack ?? null);
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error !== null) {
      return (
        <View
          style={{
            flex: 1,
            gap: 12,
            padding: 16,
            backgroundColor: this.props.theme.colors.surface0,
          }}
        >
          <Text
            style={{
              color: this.props.theme.colors.foreground,
              fontSize: 13,
              lineHeight: 18,
              fontWeight: "600",
            }}
          >
            Agents view hit an error
          </Text>
          <Text
            style={{
              color: this.props.theme.colors.foregroundMuted,
              fontSize: 11,
              lineHeight: 15,
            }}
          >
            {this.state.error.slice(0, 400)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry Agents view"
            onPress={this.retry}
            style={{
              alignSelf: "flex-start",
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: this.props.theme.colors.border,
              backgroundColor: this.props.theme.colors.surface2,
            }}
          >
            <Text
              style={{
                color: this.props.theme.colors.foreground,
                fontSize: 12,
                lineHeight: 16,
                fontWeight: "600",
              }}
            >
              Retry
            </Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}
