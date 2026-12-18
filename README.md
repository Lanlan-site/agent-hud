# Agent HUD

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png" />
    <img src="assets/wordmark-light.png" alt="Agent HUD" width="460" />
  </picture>
</p>

An **agent-first sidebar for Paseo**: a live, glanceable heads-up display for every
top-level coding agent across all connected hosts — with stable one-line AI
summaries, attention cues, pins, search, and cost guards.

Repository: https://github.com/Lanlan-site/agent-hud

Plugin ID: `agent-hud` · Sidebar view: **Agents** · Settings screen: **Display & summaries**

## Why it exists

Paseo shows agents one workspace at a time. Agent HUD puts every agent in one
compact list, whether it is running, idle, waiting on you, errored, or closed, and
keeps each row readable with a stable summary of the overall workstream instead of a
noisy progress log.

Each row gives you:

- **Project favicon + provider/model icon** on the left, aligned to the text edges
- **A stable one-line summary** of what the workstream is about
- **Live status and metadata** (running, permission, error, background work,
  branch/workspace, host, relative last activity, `raw` when falling back locally)
- **A muted indigo dot on the favicon corner** when the agent is blocked waiting
  for a human decision or guidance
- **A star** to pin important agents to the top
- **Direct open** — tap a row to jump straight into that agent's chat

## Features

### One-line workstream summaries

For each agent, Agent HUD reads its timeline history from the agent's host,
condenses the session charter, later user requests, sampled assistant updates,
workspace context, and recent micro-activity into a compact digest, and asks a
small model for a stable one-line summary. The previous summary is included as a
baseline so text stays consistent and only changes when the overall direction
shifts.

- Summaries do **not** require OpenCode. By default the plugin uses the providers
  already enabled in Paseo — **Claude, Codex, OpenCode, and Pi** — preferring
  small/fast models (Haiku, mini/Luna, MiniMax-M3, DeepSeek Flash) and falling
  back to the next provider when one fails or is rate-limited.
- If you have set a manual provider list in Paseo under **Settings → Host →
  Workspaces → Metadata generation**, that order is followed.
- You can override the provider/model per host under **Settings → Plugins →
  Agent HUD → Display & summaries**.
- Cached summaries written under a different model selection are regenerated as
  agents update; dormant rows keep showing the older cached text until they are
  active again.
- If no supported model is available, the row shows a local one-line digest of
  the latest timeline item and appends a `raw` marker in the warning color. `raw`
  means “this is the local fallback, not a model-written summary.”

### Only active sessions refresh

Only agents that are **running**, **initializing**, or had activity within the
last **10 minutes** may trigger a model refresh. Idle/closed rows make cheap
cached-only reads and never spend model calls until activity resumes.

### Needs guidance signal

The same summary call also classifies whether the agent is currently blocked on a
human decision or guidance — for example, its latest turn asks you to choose
between options, requests confirmation, or stops on an unresolved question. This
is broader than Paseo's formal permission/question prompts.

- Idle rows flagged this way show a small **muted indigo dot** at the top-right of
  the favicon.
- The dot sits inside a ring filled with the exact row background color, so it
  stays legible on any favicon color or background in both light and dark themes.
- Flagged rows sort to the top of the unpinned list:
  **Pinned → Needs guidance → Needs permission → Running → Error → Idle/closed**.
- The dot hides while the agent is running or closed, and is hidden on closed
  rows. The flag comes from the cached summary for dormant rows.
- A transition into a resting state (such as running → idle) is allowed to refresh
  once outside the 300-second window so the guidance flag reflects the latest
  turn; routine running refreshes stay throttled.

### Search that goes beyond titles

A search field pinned to the top of the sidebar:

- **Instant filtering** across summaries, agent titles, projects, branches,
  hosts, providers/models, status labels, and `raw` fallback text.
- **Conversation search** after two characters: searches user/assistant messages
  and tool-call targets across all agents on connected hosts.
- Supports **quoted phrases**, e.g. `"login error"`.
- Matching text is **highlighted** in summaries, meta lines, and matching
  snippets.
- Matching rows show a compact **snippet** under the meta line with the role
  (`You:`, `Agent:`, `Tool:`, `Error:`) and highlighted query terms.
- Results arrive **progressively** while scanning (180ms debounce, up to 4 agents
  at a time, ~20-second local cache). Each transcript search scans up to 200
  recent timeline entries per agent.
- Search is **local and makes zero model calls**. Filtered rows stay mounted so
  their summaries, pins, and guidance state are preserved when the query clears.
- Results retain the sidebar's existing priority order rather than a separate
  relevance ranking.

### Cost controls

Set these under **Settings → Plugins → Agent HUD → Display & summaries**:

| Guard | Default | Behavior |
| --- | --- | --- |
| Minimum seconds between refreshes per agent | **300** | An active agent that already has a summary is refreshed at most this often. `0` disables the throttle. |
| Maximum model-call attempts per UTC day | **200** | Host-wide cap across all agents, providers, and fallback attempts. `0` disables the cap. |

- Every actual model attempt counts against the cap, including failures, so a
  fallback chain cannot loop uncapped.
- Failed candidates cool down for 2 minutes before being retried.
- When the throttle, cap, or a failed refresh skips generation, existing cached
  summaries are preserved; rows without one show the local `raw` fallback.
- The **Usage** section shows the current UTC day's calls, limit, failures, and
  per-provider counts. The ledger is stored at `~/.paseo/agent-hud-usage.json`
  and rolls over automatically each UTC day.
- The cap counts **attempts**, not dollars; model prices differ. Pick a cheaper
  model or lower the daily cap if you want to reduce spend.

### Display and typography

Set **Sidebar text size** to **Small**, **Medium** (default), or **Large** under
**Settings → Plugins → Agent HUD → Display & summaries**. The setting is stored per
device. Typography, line heights, icons, and the guidance dot scale together while
retaining alignment:

| Size | Summary font / line | Meta font / line | Favicon / model icon |
| --- | --- | --- | --- |
| Small | 11 / 15 | 9 / 13 | 15 / 11 |
| Medium | 12 / 16 | 10 / 14 | 16 / 12 |
| Large | 14 / 19 | 11 / 16 | 18 / 14 |

The favicon is optically offset to align with the visible top of the summary text,
and the model icon bottom stays aligned with the second text line (the meta line,
or the second summary line when the summary wraps).

### Pins and ordering

- Stats live in each row and the header shows the open/closed counts and the
  active summary model.
- Star any row to pin it. Pins are stored per device, survive app launches, and
  sort to the top.
- Unpinned agents sort by guidance, permission, running state, error state, then
  debounced relative-activity buckets, so the list stays stable while agents run.

### Project favicons

Project icons come from Paseo configuration, with no hardcoded project mapping:

- On **Paseo 0.21+**, the plugin renders Paseo's native `ProjectIcon`, which uses
  the custom image/URL set on the project or discovers a favicon from common repo
  files (`favicon.svg`, `favicon.png`, `icon.png`, `apple-touch-icon.png`,
  `logo.png` under the project root, `public/`, `static/`, `assets/`, `images/`,
  or `img/`). All agents in the same project share it.
- On older Paseo versions, the plugin falls back to scanning local repository icon
  files, fetching a domain favicon when the project display name is a domain, or
  showing a colored initial badge.
- To choose a project icon explicitly, open **Settings → Projects**, pick the
  project, open **Edit project**, and choose a file, paste an image URL, or select
  **Use automatic**.

### Provider and model icons

Each agent's provider/model is shown beneath the favicon. When the underlying
model family differs from the hosting provider (for example Claude or DeepSeek
through OpenCode), both logos are shown. Claude models use Claude orange, and the
active icon is colored by status.

## Requirements

- **Paseo daemon and app 0.19.1 or newer**. Paseo 0.21.0+ gives native project
  icons; older versions use the smaller fallback lookup.
- At least one supported summarization provider CLI available and enabled in
  Paseo for AI summaries: **Claude, Codex, OpenCode, or Pi**. Without one — or if
  all fail — rows still work using the local `raw` fallback.
- Optional legacy environment overrides when no model setting is saved:
  - `AGENT_HUD_MODEL` (or legacy `WORKTREE_OVERVIEW_MODEL`) selects an OpenCode
    model.
  - `AGENT_HUD_OPENCODE` (or legacy `WORKTREE_OVERVIEW_OPENCODE`) points at a
    specific OpenCode executable.
- The plugin is trusted, unsandboxed code. Paseo plugins run with the daemon's
  permissions, so review any plugin before installing it.

## Install

### From GitHub

```bash
paseo plugin add git:Lanlan-site/agent-hud
```

Then in Paseo:

1. Turn on **Enable plugins** under **Settings → Plugins**.
2. Open **Settings → Sidebar → Sidebar view** and select **Agents**.
3. Optionally open **Settings → Plugins → Agent HUD → Display & summaries** to pick a
   summary model, adjust cost guards, or change text size.

### From a local checkout

Paseo reads plugin TypeScript source directly; there is no build step.

1. Extract or clone this folder somewhere permanent, for example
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

After editing the source, run `paseo plugin reload agent-hud` (or reload from
Paseo's plugin settings). Restarting the daemon is not normally required.

## Settings reference

All settings are per plugin installation and managed by Paseo.

**Display & summaries → Display**
- **Sidebar text size** — Small / Medium / Large, stored per device.

**Display & summaries → Summaries**
- **Summary model** — Automatic (default) or any enabled provider/model Paseo
  reports for Claude, Codex, OpenCode, or Pi.
- **Minimum seconds between updates per agent** — default `300`, `0` disables.
- **Maximum model calls per UTC day** — default `200`, `0` disables. Host-wide.

**Display & summaries → Usage**
- Today's UTC date, calls / limit, failures, and per-provider call counts.

**Sidebar rows**
- Star button toggles a per-device pin.

## Data, privacy, and local files

- No accounts, API keys, or tokens are stored by Agent HUD. Provider CLIs use
  their own existing logins on the daemon machine.
- Summary generation sends a compact digest of the agent's session (workspace,
  branch/project, agent title/provider, user requests, sampled assistant updates,
  and recent activity) to the selected model provider. Nothing is sent anywhere
  else by the plugin.
- Search runs entirely locally through Paseo host connections and never calls a
  model.
- Local JSON files under the Paseo home (`~/.paseo` by default):
  - `agent-hud-summaries.json` — cached one-line summaries, fingerprints,
    guidance flags, and model selection.
  - `agent-hud-usage.json` — daily UTC call ledger.
  - `agent-hud-projects.json` — fallback project icon cache for older Paseo
    versions that lack `ProjectIcon`.
- Pins and text-size settings are stored by Paseo's plugin settings system.
  Summary model and cost-limit settings are stored in Paseo's plugin-settings
  directory under `agent-hud/`.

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
- `client/useAgentWorkSummary.ts` — summary/guidance request lifecycle from rows
- `client/search.ts` — query tokenization, metadata matching, progressive
  transcript search, and local cache
- `client/activity.ts` — timeline fetching, activity descriptions, digests
- `client/SummarySettings.tsx` — settings screen (display, model, cost guards,
  usage)
- `server/summary.ts` — provider routing, model adapters, cost guards, usage
  ledger, and summary cache
- `server/project.ts` — project and model icon resolution
- `shared/` — settings schemas and RPC contracts

The plugin requires Paseo's plugin host to run; `typecheck` is the local validation
step. There is no separate build output.

## License

MIT — see [LICENSE](LICENSE).
