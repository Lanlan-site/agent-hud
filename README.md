# Agent HUD

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png" />
    <img src="assets/wordmark-light.png" alt="Agent HUD" width="460" />
  </picture>
</p>

An agent-first sidebar for Paseo: every top-level agent across connected hosts in
one list, with one-line AI summaries, attention cues, pins, search, and cost
controls.

Repository: https://github.com/Lanlan-site/agent-hud

Plugin ID: `agent-hud` · Sidebar view: **Agents** · Settings screen: **Display & summaries**

## Overview

Agent HUD adds an **Agents** sidebar view listing every top-level agent across all
connected hosts, including closed agents. Each row shows:

- the project favicon and provider/model icon
- a stable one-line summary of the agent's workstream
- live status, branch/workspace, host, and relative last activity
- an indigo dot on the favicon when the agent is waiting on a human decision
- a star to pin the agent

Tap a row to open that agent's chat.

## Features

### One-line summaries

For each agent, Agent HUD reads its timeline history from the agent's host,
condenses the session charter, later user requests, sampled assistant updates,
workspace context, and recent micro-activity into a compact digest, and asks a
small model for a stable one-line summary. The previous summary is included as a
baseline so wording stays consistent and changes when the overall direction
shifts.

- Summaries use the providers enabled in Paseo — **Claude, Codex, OpenCode, and
  Pi** — preferring small/fast models (Haiku, mini/Luna, MiniMax-M3, DeepSeek
  Flash) and falling back to the next provider when one fails or is rate-limited.
- A manual provider list in Paseo under **Settings → Host → Workspaces → Metadata
  generation** is followed when set.
- A specific provider/model can be selected per host under **Settings → Plugins →
  Agent HUD → Display & summaries**.
- Cached summaries from a previous model selection are regenerated as agents
  become active. Dormant rows keep showing the cached text until then.
- When no supported model is available, the row shows a local one-line digest of
  the latest timeline item and appends a `raw` marker in the warning color.

### Active-session updates

Only agents that are **running**, **initializing**, or had activity within the
last **10 minutes** may request a model refresh. Idle and closed rows perform
cached-only reads and do not spend model calls until activity resumes.

Updates are event-driven with no client polling timer. A row loads its cached
summary on mount and requests a refresh on meaningful lifecycle changes (for
example start, state/permission change, or running → idle) or when the summary
model changes. The host grants a short per-agent refresh lease so only one
connected client fetches history and calls the model for that agent, then pushes
the result to everyone. Other clients read the shared host cache and spend no
model calls.

### Guidance signal

The summary call also classifies whether the agent is currently blocked on a
human decision or guidance, such as asking you to choose between options,
requesting confirmation, or stopping on an unresolved question. This is separate
from Paseo's permission prompts.

- Idle rows flagged this way show a small **muted indigo dot** at the top-right of
  the favicon.
- The dot sits inside a ring filled with the row background color, so it remains
  visible on any favicon color or background in light and dark themes.
- Flagged rows sort to the top of the unpinned list:
  **Pinned → Needs guidance → Needs permission → Running → Error → Idle/closed**.
- The dot is hidden while an agent is otherwise running or closed, but appears immediately for a pending `AskUserQuestion`/question tool call even while the turn is open.
- A transition into a resting state (such as running → idle) can refresh once
  outside the 300-second window so the flag reflects the latest turn. Repeated
  triggers within that window are deduped.

### Search

A search field is pinned to the top of the sidebar:

- **Instant filtering** across summaries, agent titles, projects, branches,
  hosts, providers/models, status labels, and `raw` fallback text.
- **Conversation search** after two characters across user/assistant messages and
  tool-call targets on all connected hosts.
- Supports **quoted phrases**, e.g. `"login error"`.
- Matching text is **highlighted** in summaries, meta lines, and matching
  snippets.
- Matching rows show a compact **snippet** under the meta line with the role
  (`You:`, `Agent:`, `Tool:`, `Error:`).
- Results arrive progressively (180ms debounce, up to 4 agents at a time, ~20s
  local cache). Each transcript search scans up to 200 recent timeline entries
  per agent, streaming pages and keeping only a small working set in memory so
  long searches stay light on mobile.
- Search is local and does not call a model. Filtered rows stay mounted so their
  summaries, pins, and guidance state are preserved when the query clears.
- Results keep the sidebar's priority order.

### Cost controls

Configure these under **Settings → Plugins → Agent HUD → Display & summaries**:

| Guard | Default | Behavior |
| --- | --- | --- |
| Minimum seconds between refreshes per agent | **300** | An active agent that already has a summary is refreshed at most this often; repeated event triggers inside the window are deduped. `0` disables the throttle. |
| Maximum model-call attempts per UTC day | **200** | Host-wide cap across all agents, providers, and fallback attempts. `0` disables the cap. |

- Every model attempt counts against the cap, including failures.
- Failed candidates cool down for 2 minutes before being retried.
- When the throttle, cap, or a failed refresh skips generation, existing cached
  summaries are preserved; rows without one show the local `raw` fallback.
- The **Usage** section shows the current UTC day's calls, limit, failures, and
  per-provider counts. The ledger is stored at `~/.paseo/agent-hud-usage.json`
  and rolls over each UTC day.
- The cap counts attempts, not dollars. Model prices differ, so choose a cheaper
  model or lower the daily cap to reduce spend.

### Text size

Set **Sidebar text size** to **Small**, **Medium** (default), or **Large** under
**Settings → Plugins → Agent HUD → Display & summaries**. The setting is stored
per device. Typography, line heights, icons, and the guidance dot scale together:

| Size | Summary font / line | Meta font / line | Favicon / model icon |
| --- | --- | --- | --- |
| Small | 11 / 15 | 9 / 13 | 15 / 11 |
| Medium | 12 / 16 | 10 / 14 | 16 / 12 |
| Large | 14 / 19 | 11 / 16 | 18 / 14 |

The favicon has a small optical top offset to align with the visible top of the
summary text, and the model icon bottom aligns with the second text line (the
meta line, or the second summary line when the summary wraps).

### Pins and ordering

- The header shows open/closed counts, online hosts, and the active summary
  model.
- Star a row to pin it. Pins are stored per device, persist across app launches,
  and sort to the top.
- Unpinned agents sort by guidance, permission, running state, error state, then
  debounced relative-activity buckets.

### Project favicons

- On **Paseo 0.21+**, rows use Paseo's native `ProjectIcon`, which uses the
  project's configured image or URL, or discovers a favicon from common files in
  the repository (`favicon.svg`, `favicon.png`, `icon.png`,
  `apple-touch-icon.png`, `logo.png` under the project root, `public/`,
  `static/`, `assets/`, `images/`, or `img/`). All agents in the same project
  share the icon.
- On older Paseo versions, the plugin scans local repository icon files, fetches
  a domain favicon when the project name is a domain, or shows a colored initial
  badge.
- To choose an icon explicitly, open **Settings → Projects**, pick the project,
  open **Edit project**, and choose a file, paste an image URL, or select **Use
  automatic**.

### Provider and model icons

Each agent's provider/model app icon appears beneath the favicon. When the
underlying model family differs from the hosting provider (such as Claude or
DeepSeek through OpenCode), both icons are shown. Claude models use Claude
orange, and the active icon is colored by status.

## Requirements

- **Paseo daemon and app 0.19.1 or newer**. Paseo 0.21.0+ provides native project
  icons; older versions use the fallback lookup.
- At least one supported provider CLI available and enabled in Paseo for AI
  summaries: **Claude, Codex, OpenCode, or Pi**. If no provider is available,
  rows use the local `raw` fallback.
- Optional environment overrides when no model setting is saved:
  - `AGENT_HUD_MODEL` selects an OpenCode model.
  - `AGENT_HUD_OPENCODE` points at a specific OpenCode executable.
- Paseo plugins are trusted, unsandboxed code: server code can access files,
  processes, credentials, and network services on the daemon machine, and client
  code runs inside the Paseo app. Review any plugin before installing it.

## Install

### From GitHub

```bash
paseo plugin add git:Lanlan-site/agent-hud
```

Then in Paseo:

1. Turn on **Enable plugins** under **Settings → Plugins**.
2. Open **Settings → Sidebar → Sidebar view** and select **Agents**.
3. Optionally open **Settings → Plugins → Agent HUD → Display & summaries** to
   choose a summary model, adjust cost guards, or change text size.

### From a local checkout

Paseo reads plugin TypeScript source directly; there is no build step.

1. Extract or clone this repository somewhere permanent, for example
   `~/paseo-plugins/agent-hud`. Paseo reads it in place; do not move it after
   installing.
2. Turn on **Enable plugins** under **Settings → Plugins**.
3. Install it:

   ```bash
   paseo plugin install /absolute/path/to/agent-hud
   ```

   Or paste the absolute path into **Settings → Plugins → Plugin source** and
   choose **Install plugin**.
4. Select **Agents** under **Settings → Sidebar → Sidebar view**.

After editing the source, run `paseo plugin reload agent-hud` or reload from
Paseo's plugin settings.

## Settings reference

All settings are managed by Paseo.

**Display & summaries → Display**
- **Sidebar text size** — Small / Medium / Large, stored per device.

**Display & summaries → Summaries**
- **Summary model** — Automatic (default) or any enabled provider/model Paseo
  reports for Claude, Codex, OpenCode, or Pi.
- **Minimum seconds between updates per agent** — default `300`, `0` disables.
- **Maximum model calls per UTC day** — default `200`, `0` disables, host-wide.

**Display & summaries → Usage**
- Current UTC date, calls / limit, failures, and per-provider call counts.

**Sidebar rows**
- Star button toggles a per-device pin.

## Data, privacy, and local files

- No accounts, API keys, or tokens are stored by Agent HUD. Provider CLIs use
  their existing logins on the daemon machine.
- Summary generation sends a compact digest of the agent's session (workspace,
  branch/project, agent title/provider, user requests, sampled assistant updates,
  and recent activity) to the selected model provider. The plugin sends nothing
  else.
- Search runs locally through Paseo host connections and does not call a model.
- Local JSON files under the Paseo home (`~/.paseo` by default):
  - `agent-hud-summaries.json` — cached one-line summaries, fingerprints,
    guidance flags, and model selection.
  - `agent-hud-usage.json` — daily UTC call ledger.
  - `agent-hud-projects.json` — fallback project icon cache for older Paseo
    versions without `ProjectIcon`.
- Client-side search and sidebar render failures are written to the host's
  plugin log (without transcript text or search queries) so mobile issues can be
  diagnosed from `paseo plugin logs agent-hud`.
- Pins and text-size settings are stored by Paseo's plugin settings system.
  Summary model and cost-limit settings are stored under
  `~/.paseo/plugin-settings/agent-hud/`.

## Development

```bash
npm install
npm run typecheck
```

Layout:

- `index.server.ts` — registers host-scoped summary settings and plugin RPCs
- `index.client.tsx` — registers the **Agents** sidebar view and **Display &
  summaries** settings screen
- `client/AgentHudView.tsx` — sidebar rows, ordering, search UI, icons, and text
  scaling
- `client/useAgentWorkSummary.ts` — event-driven summary/guidance request lifecycle from rows
- `client/summaryEvents.ts` — host-pushed summary and settings event store
- `client/search.ts` — query tokenization, metadata matching, progressive
  transcript search, and local cache
- `client/activity.ts` — timeline fetching, activity descriptions, digests
- `client/SummarySettings.tsx` — settings screen (display, model, cost guards,
  usage)
- `client/AgentHudErrorBoundary.tsx` — local recovery and error reporting for
  the sidebar view
- `server/summary.ts` — provider routing, model adapters, cost guards, usage
  ledger, and summary cache
- `server/project.ts` — project and model icon resolution
- `shared/` — settings schemas and RPC contracts
- `assets/` — icon and wordmark images

`npm run typecheck` is the local validation step; Paseo loads the TypeScript
source directly.

## License

MIT — see [LICENSE](LICENSE).
