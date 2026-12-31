<div align="center">

# Paseo MCP

**Let an orchestrator agent see and steer your Paseo agents.**

An MCP server that gives Hermes, Claude Code or any other MCP client access to the coding agents running in your local Paseo: list them, read what they did, start new ones, send follow-ups, wait for results, answer permission requests.

[![Paseo](https://img.shields.io/badge/Paseo-0.19%2B-111827?style=flat-square)](https://paseo.sh)
[![MCP](https://img.shields.io/badge/MCP-stdio%20%7C%20HTTP-6B46C1?style=flat-square)](https://modelcontextprotocol.io)
[![Node](https://img.shields.io/badge/Node-%E2%89%A5%2022-339933?style=flat-square)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-Apache%202.0-2563EB?style=flat-square)](LICENSE)

</div>

---

## Why

Paseo is a great place to run many Claude Code chats side by side, but it is built for a human in front of the app. When you want one agent to hand work to others (an assistant that reads your mail and starts a coding agent for a bug report, or a lead agent that splits a task), that agent needs a way into Paseo.

This server is that way in. Everything it starts is a normal Paseo chat: you see it in the app, on your phone, and can take over at any time.

It runs in one of two ways, with the same tools and the same [agent events](#events):

| | stdio | Paseo plugin |
|---|---|---|
| Runs as | a child process of your MCP client | part of the Paseo daemon |
| Transport | stdin/stdout | Streamable HTTP at `http://127.0.0.1:6790/mcp` |
| Configured in | `~/.config/paseo-mcp/config.json` | Settings → Plugins → paseo-mcp, or a [managed settings file](#managed-settings-file) on headless hosts |
| Access | whoever can start the process | a bearer token per client, scoped `read` or `full` |
| Set up | [Install](#install), or the plugin's launcher `~/.local/bin/paseo-mcp` | [Plugin mode](#plugin-mode), [Headless Linux](#headless-linux--agentbox) |

## Features

|  |  |
|---|---|
| **Overview** | List agents with status, account, and whether they need you (finished, failed, waiting for a permission). |
| **Background tasks** | Whether an agent still works after its turn ended: background subagents, shells and monitors, with a count, a list and an event when the count changes. See [Background tasks](#background-tasks). |
| **Readable transcripts** | The tail of a chat as a compact transcript: user, agent, tool calls, todos, errors. |
| **Start agents** | New Claude Code chats with a first prompt, model, thinking level, permission mode, account and optional git worktree branch. |
| **Workspaces** | Paseo's Project > Workspace model: list projects and workspaces, create a workspace from a folder or a new git worktree, start several agents in it, archive it. |
| **Steer running agents** | Send follow-ups; for a running turn choose *steer* (inject) or *interrupt* (restart with the message). |
| **Wait for results** | Block until a turn ends, fails, or needs a permission, and get the final message back. |
| **Events instead of polling** | Agent created, turn started/ended (finished, error, limit), permission requested/resolved, archived, closed, background tasks changed. As a long-poll tool with a cursor, as MCP resource notifications, or (plugin) as signed webhooks (own scheme, Standard Webhooks or GitHub). Labels such as `origin_ref` come back in every event. |
| **Guard rails** | Agents only start inside `allowedRoots`, everything gets an `origin` label, a read-only mode, and agent output is marked as data, not instructions. |
| **Paseo plugin** | Optional: serve the tools over HTTP from inside Paseo, with per-client tokens and a settings screen. It also keeps a stable stdio launcher, tests the connection and hands out ready client configs. |

## Tools

| Tool | What it does |
|---|---|
| `paseo_list_agents` | Agents with status, account, attention flag, background tasks. Filters: status, labels, archived |
| `paseo_get_agent` | One agent's state including pending permission requests and background tasks |
| `paseo_read_timeline` | Last N timeline entries as a compact transcript |
| `paseo_list_accounts` | The Claude accounts from your config or from paseo-multi-account, and which one is active |
| `paseo_list_models` | Models of a provider as `claude/<model-id>` |
| `paseo_list_projects` | Paseo projects (repository or folder) with id, name and root path |
| `paseo_list_workspaces` | Active workspaces with status, kind, directory, branch and project. Filter: `project_id` |
| `paseo_wait_for_events` | Agent events since a cursor; waits up to `timeout_sec` until one happens. See [Events](#events) |
| `paseo_create_agent` | Start a new agent in `cwd` (must be inside `allowedRoots`) or in an existing workspace (`workspace_id`) |
| `paseo_send_message` | Send a follow-up (`when_running`: `steer` or `interrupt`) |
| `paseo_wait_for_agent` | Wait until the turn is done, failed, needs a permission, or times out |
| `paseo_respond_permission` | Allow or deny a permission request |
| `paseo_archive_agent` | Archive a finished agent |
| `paseo_create_workspace` | Create a workspace: `isolation` `local` (adopt a folder) or `worktree` (new Paseo worktree; `new_branch`/`base_branch` or `checkout_branch`) |
| `paseo_archive_workspace` | Archive a workspace and its agents; a worktree's directory is removed, its branch kept (uncommitted changes keep the worktree) |

Agent ids can be passed in full or as a unique prefix, like the short ids `paseo ls` shows. In read-only mode, and for plugin tokens with the `read` scope, only the first eight tools exist (the list/read tools and `paseo_wait_for_events`). `paseo_list_agents` also returns `events_cursor`, the starting point for events.

### Workspaces

Paseo groups work as Project > Workspace > agents. A workspace is a stable container for one task, backed by a local folder (`isolation: "local"`) or a Paseo-managed git worktree (`isolation: "worktree"`), and can hold several agents. An orchestrator that tracks one ticket per workspace:

1. `paseo_list_projects` for the project id (optional; `cwd` works too).
2. `paseo_create_workspace` `{"isolation":"worktree","project_id":"prj_…","new_branch":"fix/login","title":"TICKET-42"}` returns the workspace `id`.
3. `paseo_create_agent` `{"workspace_id":"wks_…","prompt":"…"}` for each agent of the task; they run in the workspace's directory. Pass either `workspace_id` or `cwd`; `worktree_branch` does not combine with `workspace_id`.
4. Agents report `workspaceId` in `paseo_list_agents`/`paseo_get_agent`; `paseo_list_workspaces` shows the workspace's status and diff.
5. `paseo_archive_workspace` when the task is done. It archives the workspace's agents too; for a worktree workspace Paseo removes the worktree directory and keeps the branch (a worktree with uncommitted changes is kept).

`allowedRoots` applies to the folder (`local`) or the source repository (`worktree`), to the root of any `project_id` passed to `paseo_create_workspace`, and to the workspace an agent is started in or that is archived (its directory; the source repository for a worktree).

Resources: `paseo://agents` (all active agents) and `paseo://agents/{id}` (one agent), both JSON and subscribable, see [Events](#events).

## Requirements

- [Paseo](https://paseo.sh) **0.19 or newer** (built and tested with `@getpaseo/*` 0.21.4), running (desktop app, `paseo daemon start`, or `paseo daemon run` on a headless host)
- Node **22 or newer** (CI runs 24)
- For plugin mode: plugins enabled in Paseo (`pluginsEnabled: true`). A Git install needs `npm` on the daemon's `PATH` (Paseo runs the build once); the [release tarball](#headless-linux--agentbox) needs neither npm nor network
- An MCP client: [Hermes](https://hermes-agent.nousresearch.com), [Claude Code](https://docs.anthropic.com/en/docs/claude-code), …

## Install

```sh
git clone https://github.com/MaxGierlachowski/paseo-mcp.git
cd paseo-mcp
npm install          # also builds dist/

mkdir -p ~/.config/paseo-mcp
cp config.example.json ~/.config/paseo-mcp/config.json
```

Then edit `~/.config/paseo-mcp/config.json` (see below) and connect your client.

Installed the [plugin](#plugin-mode)? Then you don't need a clone: the plugin keeps a stable launcher at `~/.local/bin/paseo-mcp` and shows ready-made stdio configs, see [stdio clients through the plugin](#stdio-clients-through-the-plugin).

### Hermes

`~/.hermes/config.yaml`:

```yaml
mcp_servers:
  paseo:
    command: "node"
    args: ["/path/to/paseo-mcp/dist/index.js"]
    env:
      PASEO_MCP_CONFIG: "/home/you/.config/paseo-mcp/config.json"
    timeout: 300          # paseo_wait_for_agent blocks up to timeout_sec
    connect_timeout: 30
```

Hermes only passes `PATH` and `HOME` to MCP servers; anything else belongs under `env`.

### Claude Code

```sh
claude mcp add paseo-agents -- node /path/to/paseo-mcp/dist/index.js
```

Named `paseo-agents` because agents running inside Paseo already have an MCP server called `paseo`.

## Configuration

`~/.config/paseo-mcp/config.json` (another path via `PASEO_MCP_CONFIG`):

| Key | Default | Meaning |
|---|---|---|
| `daemonUrl` | `ws://127.0.0.1:6767/ws` | WebSocket of the Paseo daemon |
| `password` | – | Daemon password, if set. `PASEO_PASSWORD` wins. Without one, the server signs in with `$PASEO_HOME/local-credential` (loopback daemons only), like the `paseo` CLI |
| `allowedRoots` | **required** | Agents may only start inside these folders (symlinks resolved) |
| `defaultProvider` | – | `provider/model`, e.g. `claude/claude-sonnet-5-5`. Check with `paseo_list_models`. A bare provider (`claude`) uses its default model |
| `defaultThinking` | – | e.g. `low`, `medium`, `high` |
| `defaultMode` | `auto` for Claude | Permission mode: `auto`, `default`, `acceptEdits`, `plan` |
| `accounts` | `{}` | Name → `{ configDir, note? }`, one entry per Claude login |
| `defaultAccount` | – | Account used when the caller names none |
| `accountEnvVar` | `CLAUDE_CONFIG_DIR` | Env var set on new agents to the account's `configDir` |
| `originLabel` | `hermes` | Value of the `origin` label on every agent this server starts |
| `metaLabels` | `{}` | Copies fields of a `tools/call` request's `_meta` onto the labels of agents it creates: `{"<key or a.b path>": "<label>"}`, e.g. `{"conversationId": "origin_ref"}`. See [Who started it](#who-started-it-labels-in-every-event) |
| `parentAgentEnvVar` | `PASEO_AGENT_ID` | Environment variable naming the Paseo agent this server runs inside; new agents get `parent_agent` and inherit labels from it. `""` = off. See [Who started it](#who-started-it-labels-in-every-event) |
| `inheritLabels` | `origin_ref`, `hermes_session_key`, `hermes_session_id`, `hermes_profile`, `hermes_platform`, `hermes_chat_id`, `hermes_thread_id` | Labels a new agent copies from its parent agent when the caller did not set them |
| `ownerOnly` | – | Permission requests `paseo_respond_permission` may deny but not allow, by tool name, `*` at the end matches the rest: `["mcp__claude_ai_*"]`. For orchestrators that answer their agents on their own |
| `readOnly` | `false` | Only list/read tools. Also `PASEO_MCP_READONLY=1` |
| `events` | on | `{ enabled, previewChars, bufferSize, ttlMinutes }`, defaults `true`, `0`, `1000`, `60`. See [Events](#events) |
| `backgroundTasks` | `{ staleAfterHours: 3 }` | A background task with no activity for this long stops counting; `0` = never. `PASEO_MCP_BACKGROUND_STALE_HOURS` wins (also in plugin mode). See [Background tasks](#background-tasks) |

### Accounts and paseo-multi-account

When an agent is started with an account, the server sets `accountEnvVar` to that account's `configDir` for the new agent and adds the label `account=<name>`. With the default `CLAUDE_CONFIG_DIR`, Claude Code runs on exactly that login.

If you use [paseo-multi-account](https://github.com/MaxGierlachowski/paseo-multi-account), leave `accounts` empty: `paseo_list_accounts` then lists the plugin's accounts and marks the active one. An agent started without an account runs on the active one and follows a switch; one started with an account stays on it.

## Plugin mode

Installed as a Paseo plugin, paseo-mcp serves the same tools over [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) from inside the Paseo daemon. There is no process to start and no config file: everything is set on the plugin's settings screen. The stdio mode above keeps working unchanged next to it.

<p align="center">
  <img src="docs/plugin-settings.png" alt="The MCP server settings screen in Paseo: HTTP server, tokens, HTTP client configs" width="420">
  <img src="docs/plugin-settings-phone.png" alt="The same screen in the Paseo phone app width" width="200">
</p>

### Install

```sh
paseo plugin install github:MaxGierlachowski/paseo-mcp
```

On macOS the CLI ships inside the app: `/Applications/Paseo.app/Contents/Resources/bin/paseo`. Paseo asks you to trust the plugin (plugins run unsandboxed), clones it, runs the build from `paseo-plugin.json` (`npm ci`, `npm run build`, `npm prune --omit=dev`) and loads it. Without network or npm on the host, install the [release tarball](#headless-linux--agentbox) instead. Plugins must be enabled (`"pluginsEnabled": true` in `~/.paseo/config.json`). The HTTP server stays **off** until you turn it on.

If another plugin already uses the id `paseo-mcp` (for example the earlier local "Paseo MCP for Hermes" build), Paseo refuses the install; remove that one first or pass `--id`. This plugin covers everything the local build did and takes over its launcher.

### Set up

1. Open the settings: ⌘K → **MCP server** (also finds "hermes", "token", "config"), or Settings → Plugins → paseo-mcp.
2. Under **Agents**, add the folders agents may start in (`allowedRoots`). Without one, `paseo_create_agent` refuses every start.
3. Under **New token**, create one token per client: a label (e.g. `Hermes`), a scope, optionally an origin label. Copy the token; it is shown **once**.
4. Turn on **Enabled**. The status row shows the URL, or why the server could not start (e.g. the port is taken).
5. Copy the snippet for your client from **Connect a client**.

| Setting | Default | Meaning |
|---|---|---|
| Enabled | off | Run the HTTP server inside the daemon |
| Port | `6790` | Any free port except the daemon's own `6767` |
| Bind address | `127.0.0.1` | Anything else makes the server reachable from your network; the screen warns |
| Tokens | – | Label, scope (`read` or `full`), optional origin label. Stored as SHA-256 hashes |
| Read-only | off | Only the list/read tools, for every token |
| Allowed roots | – | Folders agents may start in (symlinks resolved) |
| Provider, Thinking, Permission mode | – | Defaults for new agents, like `defaultProvider`, `defaultThinking`, `defaultMode` |
| Origin label | token label | `origin=…` on agents started by tokens without their own origin label |
| Account env var | `CLAUDE_CONFIG_DIR` | Like `accountEnvVar` above |
| Claude accounts, default account | – | Like `accounts` and `defaultAccount` above |

Changes apply at once: port, bind address and the switch restart the listener; everything else is read on the next tool call. The daemon connection needs no setup: the plugin reaches its own daemon over loopback with the local credential Paseo writes to `$PASEO_HOME/local-credential`, the way the `paseo` CLI does.

### Connect

Hermes, in `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  paseo:
    url: "http://127.0.0.1:6790/mcp"
    headers:
      Authorization: "Bearer <token>"
    timeout: 300          # paseo_wait_for_agent blocks up to timeout_sec
```

Claude Code, as a command or in a project `.mcp.json`:

```sh
claude mcp add --transport http paseo-agents http://127.0.0.1:6790/mcp --header "Authorization: Bearer <token>"
```

```json
{ "mcpServers": { "paseo-agents": { "type": "http", "url": "http://127.0.0.1:6790/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

Any other client: Streamable HTTP, URL `http://127.0.0.1:6790/mcp`, header `Authorization: Bearer <token>`.

### Local discovery: no token to copy

Local tools that only watch (the [Hermes bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge), a script) need no setup. With **Local discovery** on (the default), the plugin writes `$PASEO_HOME/paseo-mcp.local.json` (default `~/.paseo/paseo-mcp.local.json`, another path via `PASEO_MCP_DISCOVERY`):

```json
{
  "version": 1,
  "url": "http://127.0.0.1:6790/mcp",
  "token": "pmcp_…",
  "scope": "read",
  "tokenId": "local:discovery",
  "createdAt": "…", "updatedAt": "…", "error": null, "server": "paseo-mcp 0.8.0"
}
```

A client reads `url` and `token` and connects with `Authorization: Bearer <token>`. `url` is `null` (and `error` says why) while the server cannot listen, e.g. on a taken port. While discovery is on, the plugin keeps a loopback-only listener (`127.0.0.1:<port>`) even if **Enabled** is off; turned on, the server runs as configured above.

- **Only this user, only this machine.** The file is mode `600` in Paseo's home (mode `700`); the server only listens on loopback unless you enabled it on another address yourself. Anyone who can read the file can already read the daemon's own credentials in the same folder.
- **Only `read`.** The token lists and reads agents and waits for events; it cannot start, steer, answer or stop agents. Clients that need that get their own `full` token.
- **Rotatable.** `paseo-mcp-admin local rotate` (or deleting the file) makes a new token; the plugin takes it within seconds and closes the old token's sessions. Clients read the file again when they get `401`. `paseo-mcp-admin local show` prints URL, token id and age, never the token.
- **Off:** the **Local discovery** switch, or `"discovery": {"enabled": false}` in the managed settings file. The file is removed and the token stops working.
- The token is persisted only in this file and kept as a hash in the plugin, like every other token. It survives daemon restarts.

### stdio clients through the plugin

Clients that start the server as a child process don't need the HTTP server or a token. The plugin helps there too:

<p align="center"><img src="docs/plugin-stdio.png" alt="The stdio section: command, Test button, config file and sign-in status" width="460"></p>

- **A stable command.** On every load, and whenever `$PASEO_HOME/config.json` changes, the plugin writes `~/.local/bin/paseo-mcp` (another path via `PASEO_MCP_LAUNCHER`), a small script that starts `bin/paseo-mcp` of the current plugin checkout. Git installs land in a new folder on every update; the launcher follows them, so client configs never change. If the checkout it points at is gone anyway (an update deleted it before the launcher was rewritten), the script finds the current one in `$PASEO_HOME/config.json` at runtime, or exits with a message saying what is missing. It never overwrites a file it did not write.
- **Test connection.** Starts the server exactly like a client does (only `PATH`, `HOME` and `PASEO_MCP_CONFIG`), lists the tools and counts the agents.
- **Status.** Which config file the stdio server reads, its allowed roots and accounts, and how it signs in to the daemon. The local credential is shown masked and never leaves the daemon.
- **Copyable configs** for Hermes (`command:`), Claude Code (`.mcp.json` and `claude mcp add`) and any stdio client.

The stdio server keeps its own config file (`~/.config/paseo-mcp/config.json`); the screen shows it but never edits it.

### Security model

- **Off by default, except for local discovery.** The discovery listener binds to `127.0.0.1` only and accepts the same tokens (plus the discovery file's `read` token, see above). Turned on, the server binds to `127.0.0.1`. Other addresses must be entered explicitly and come with a warning on the screen.
- **A token on every request**, also from localhost. Missing or wrong: `401`. Tokens are 32 random bytes (`pmcp_…`), stored only as SHA-256 hashes with `createdAt`, compared in constant time. When a token was last used is kept in `$PASEO_HOME/paseo-mcp.json`.
- **Revoking** a token removes its hash; its next request gets `401` and its open sessions are closed at once.
- **Scopes.** A session registers only the tools of its token's scope: `read` gets the list/read tools and events, `full` everything. The global read-only switch applies on top. A token can also be limited to agents with certain labels (e.g. `origin=hermes`) for its events and resources.
- **Sessions belong to their token.** A session id used with another token is answered like an unknown one.
- **DNS rebinding.** The `Host` header must name the server itself (loopback names, or the bind address) and an `Origin` header, if sent, must point at it too; otherwise `403`. Request bodies are capped at 1 MiB (`413`).
- **Same guard rails as stdio.** `allowedRoots` is checked on the daemon side, every started agent gets `origin=<token's origin label>`, and permission requests are never answered automatically.

## Headless Linux / agentbox

On a server without the Paseo app (for example an [agentbox](https://github.com/MaxGierlachowski/agentbox) host), install the plugin from the release tarball and configure it with a file instead of the settings screen. Everything below runs in CI on Ubuntu 24.04 (x64 and arm64) against a real daemon, see [`scripts/linux-smoke.sh`](scripts/linux-smoke.sh).

### Release tarball

Each GitHub release has `paseo-mcp-<version>.tgz` and `paseo-mcp-<version>.tgz.sha256` (`sha256sum` format). The tarball unpacks to one directory, `paseo-mcp/`, and is self-contained: the plugin sources Paseo compiles itself, the built stdio server and admin CLI (`dist/`), and the production `node_modules`. All dependencies are plain JavaScript, so the same tarball serves x64 and arm64. Installing needs no network and no npm. Build it yourself with `npm run release:tarball`.

To release, bump the version (`package.json`, `package-lock.json`, `server/version.ts`), give it a `## <version>` section in the CHANGELOG, merge to `main` and push the tag `v<version>`. The [Release workflow](.github/workflows/release.yml) builds, tests and publishes the tarball, its `.sha256` and that CHANGELOG section.

| Path in the tarball | What |
|---|---|
| `paseo-mcp/` | The plugin directory for `paseo plugin install` |
| `paseo-mcp/dist/index.js` | The stdio MCP server (`node …/dist/index.js`) |
| `paseo-mcp/dist/admin.js` | `paseo-mcp-admin`: tokens in the managed settings file |
| `paseo-mcp/smoke.mjs` | A minimal MCP client to test the stdio server |

### Install

As the user the daemon runs as, with Node 24 on the `PATH` (paths are examples; agentbox uses `/home/agentbox/.paseo` and `/opt/agentbox/vendor/paseo-mcp/<version>/`):

```sh
npm install --global @getpaseo/cli@0.21.4
export PASEO_HOME=/home/agentbox/.paseo

# Daemon: loopback only, no relay, no web UI, plugins on
paseo daemon config set daemon.listen 127.0.0.1:6767
paseo daemon config set daemon.relay.enabled false
paseo daemon config set features.webUi.enabled false
paseo daemon config set daemon.mcp.injectIntoAgents true
paseo daemon config set daemon.browserTools.enabled false
paseo daemon config set pluginsEnabled true
paseo daemon run            # foreground; ExecStart of a systemd unit

# Plugin, from the release tarball
V=0.5.0
curl -fsSLO "https://github.com/MaxGierlachowski/paseo-mcp/releases/download/v$V/paseo-mcp-$V.tgz"
curl -fsSLO "https://github.com/MaxGierlachowski/paseo-mcp/releases/download/v$V/paseo-mcp-$V.tgz.sha256"
sha256sum -c "paseo-mcp-$V.tgz.sha256"
mkdir -p "/opt/paseo-mcp/$V" && tar -xzf "paseo-mcp-$V.tgz" -C "/opt/paseo-mcp/$V"
paseo plugin install "/opt/paseo-mcp/$V/paseo-mcp"      # non-interactive; prints a trust notice on stderr
paseo plugin ls paseo-mcp                                # STATUS running
```

Without `pluginsEnabled: true` the install succeeds but `paseo plugin ls` shows the plugin as `disabled`; set it and restart the daemon. `paseo daemon config set` writes `$PASEO_HOME/config.json`; set the keys before the daemon starts (with a running daemon some apply live, plugin changes need a restart). Wait for `paseo daemon status` to say `localDaemon: running` before `paseo plugin install`: the health route can answer a moment before the CLI finds the daemon. A directory install runs the plugin in place (no build step, no copy), and the plugin directory may be read-only: at runtime the plugin writes only under `$PASEO_HOME` (`paseo-mcp.json` with token "last used" times and webhook pause flags) and its stdio launcher `~/.local/bin/paseo-mcp`.

**Updates:** unpack the new version next to the old one, then `paseo plugin remove paseo-mcp && paseo plugin install /opt/paseo-mcp/<new>/paseo-mcp`. `remove` deletes the settings saved by the screen, not the managed settings file, so tokens and webhooks from the file survive.

### Managed settings file

The plugin reads `$PASEO_HOME/paseo-mcp.managed.json` (another path via `PASEO_MCP_MANAGED` in the daemon's environment) next to the settings the screen saves. It checks the file every 2 seconds and applies changes live: turning the server on, adding or revoking a token (its sessions close at once), adding a webhook. No daemon restart or plugin reload is needed. Keys the file sets win over the screen; tokens and webhooks from the file are added to the screen's (and not listed there). An invalid file is reported in the plugin log (`paseo plugin logs paseo-mcp`) and on the screen, and the last valid one stays in effect. Keep it mode `600`; it holds webhook secrets.

```json
{
  "http": { "enabled": true, "port": 6790, "bind": "127.0.0.1" },
  "allowedRoots": ["/home/agentbox/work"],
  "originLabel": "hermes",
  "accounts": { "main": { "configDir": "/home/agentbox/.claude-accounts/main" } },
  "defaultAccount": "main",
  "defaultProvider": "claude",
  "tokens": [
    { "id": "agentbox-ui", "label": "agentbox-ui", "scope": "full", "hash": "<hex sha256 of the token>", "origin": "hermes" },
    { "id": "bridge", "label": "hermes-paseo-bridge", "scope": "read", "hash": "…", "labelFilter": { "origin": "hermes" } }
  ],
  "webhooks": [
    {
      "id": "bridge",
      "label": "hermes-paseo-bridge",
      "url": "http://127.0.0.1:8644/webhooks/paseo",
      "signature": "standard-webhooks",
      "secret": "whsec_…",
      "types": ["agent.turn_ended", "agent.permission_requested", "agent.closed"],
      "labels": { "origin": "hermes" }
    }
  ]
}
```

| Key | Meaning |
|---|---|
| `http` | `enabled` (default off), `port` (default `6790`), `bind` (default `127.0.0.1`) |
| `tokens[]` | `label` (required), `scope` `read` or `full` (required), exactly one of `hash` (hex SHA-256 of the token) or `token` (the token itself), optional `id` (default: the label; letters, digits, `.`, `_`, `-`), `origin` (label on agents it creates), `labelFilter` (only events and resources of agents with these labels), `createdAt` |
| `webhooks[]` | `label`, `url`, `secret` (required); `id` (default: the label), `signature` `paseo` (default), `standard-webhooks` or `github`, `types` (event types, empty = all), `labels` (only agents with these labels), `onlyNeedsAttention`, `batchMs` (bundle window, 0–60000), `headers` (static headers, e.g. `Authorization`), `enabled` (default `true`). Same rules as [Webhooks](#webhooks-plugin-mode) |
| `allowedRoots`, `accounts`, `defaultAccount`, `accountEnvVar`, `defaultProvider`, `defaultThinking`, `defaultMode`, `originLabel`, `metaLabels`, `readOnly` | As in the [stdio config](#configuration); replace the screen's values |
| `events` | `{ "previewChars": n }` |

Unknown keys are an error, so typos do not pass silently.

### Tokens, non-interactively

`paseo-mcp-admin` (`node <dir>/dist/admin.js`) edits the `tokens` of the managed file. It finds the file like the plugin does (`--file`, else `$PASEO_MCP_MANAGED`, else `$PASEO_HOME/paseo-mcp.managed.json`), so run it with the daemon's `PASEO_HOME`:

```sh
PM=/opt/paseo-mcp/0.5.0/paseo-mcp
export PASEO_HOME=/home/agentbox/.paseo
node $PM/dist/admin.js token create --label agentbox-ui --scope full --origin hermes --out /run/secrets/paseo-mcp-agentbox-ui
node $PM/dist/admin.js token create --id bridge --label hermes-paseo-bridge --scope read --label-filter origin=hermes   # prints the token once on stdout
node $PM/dist/admin.js token create --label agentbox-ui --scope full --replace   # rotate
node $PM/dist/admin.js token list            # ids, scopes, labels; never hashes
node $PM/dist/admin.js token revoke bridge
node $PM/dist/admin.js check                 # validates the whole file, exit 1 if invalid
printf %s "$TOKEN" | node $PM/dist/admin.js hash   # hex SHA-256 for a "hash" entry
```

A token is `pmcp_` + 43 base64url characters, printed once (or written to `--out` with mode `600`) and stored only as its SHA-256. Tools with their own secret store can instead generate any random string of at least 24 characters and write it as `"token"` (or its SHA-256 as `"hash"`) into the file themselves. The other keys of the file are left alone.

A client then needs only:

```sh
PASEO_MCP_URL=http://127.0.0.1:6790/mcp     # http://<bind>:<port>/mcp
PASEO_MCP_TOKEN=pmcp_…                       # sent as "Authorization: Bearer <token>"
```

The endpoint speaks [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) (POST JSON-RPC, `Accept: application/json, text/event-stream`, then `Mcp-Session-Id`). A request without a valid token gets `401`. The `Host` header must be a loopback name with the port (`127.0.0.1:6790`, `localhost:6790`); a reverse proxy in front must pass it through unchanged or bind the plugin to the proxy's address. A quick check:

```sh
curl -sS -X POST http://127.0.0.1:6790/mcp \
  -H "Authorization: Bearer $PASEO_MCP_TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

### stdio for Hermes

The stdio server connects to the daemon itself and signs in with `$PASEO_HOME/local-credential` (loopback daemons only), so it needs the daemon's `PASEO_HOME` (default `~/.paseo`) and a config file:

```yaml
# $HERMES_HOME/config.yaml
mcp_servers:
  paseo:
    command: "node"
    args: ["/opt/paseo-mcp/0.5.0/paseo-mcp/dist/index.js"]
    env:
      PASEO_MCP_CONFIG: "/home/agentbox/.config/paseo-mcp/config.json"
      PASEO_HOME: "/home/agentbox/.paseo"
    timeout: 300
    connect_timeout: 30
```

```json
{
  "daemonUrl": "ws://127.0.0.1:6767/ws",
  "allowedRoots": ["/home/agentbox/work"],
  "originLabel": "hermes",
  "accounts": {
    "main": { "configDir": "/home/agentbox/.claude-accounts/main", "note": "Main account" },
    "second": { "configDir": "/home/agentbox/.claude-accounts/second" }
  },
  "defaultAccount": "main",
  "accountEnvVar": "CLAUDE_CONFIG_DIR",
  "defaultProvider": "claude",
  "metaLabels": {},
  "readOnly": false,
  "events": { "enabled": true, "previewChars": 0, "bufferSize": 1000, "ttlMinutes": 60 }
}
```

All keys are described under [Configuration](#configuration); only `allowedRoots` is required. Test it exactly like a client starts it:

```sh
cd /opt/paseo-mcp/0.5.0/paseo-mcp
env -i PATH="$PATH" HOME=/home/agentbox PASEO_HOME=/home/agentbox/.paseo \
  PASEO_MCP_CONFIG=/home/agentbox/.config/paseo-mcp/config.json \
  node smoke.mjs paseo_list_accounts 'paseo_list_agents={"limit":5}'
```

`TOOLS (11): …` and a JSON agent list mean it works. `paseo_wait_for_events` needs `events.enabled` (default on).

### Events to a receiver

For a receiver on the same host (for example Hermes' webhook platform, or a bridge that resumes the session that started an agent):

- **Webhook:** an entry in `webhooks` of the managed file. URL: `http://127.0.0.1:<port>/<path>` (plain `http` only to loopback and private addresses). Signature: `standard-webhooks` for Hermes' `generic` routes and Standard Webhooks libraries (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(key, "<id>.<t>.<raw body>")>`, key = base64-decoded part after `whsec_`), `paseo` for your own receivers (`Paseo-Mcp-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`), or `github` (`X-Hub-Signature-256`). Every delivery also has `Paseo-Mcp-Delivery` (same on retries; dedupe on it). Details and verification code: [Webhooks](#webhooks-plugin-mode).
- **Long-poll:** a `read` token and `paseo_wait_for_events` with a cursor over `PASEO_MCP_URL`, see [Three ways to receive them](#three-ways-to-receive-them). A token with `labelFilter` only sees its own agents.
- **Who started it:** the creator passes `labels: {"origin_ref": "<its session id>"}` to `paseo_create_agent` (or the server copies `_meta` fields with `metaLabels`). `origin` is set from the token (`origin`, else `originLabel`, else the token label) or, over stdio, from `originLabel`. Both come back in every event (`event.labels.origin_ref`) and every webhook delivery, so the receiver routes without asking back.

Which events a receiver usually wants: `agent.turn_ended` (`outcome`: `finished`, `error`, `limit`, `canceled`), `agent.permission_requested` (answer with `paseo_respond_permission` and `permission.requestId`) and `agent.closed`. Hook and push events can arrive in either order (for example `permission_resolved` after `turn_ended`); sort by `seq`.

## Events

Agents finish, fail, hit a usage limit or wait for a permission while nobody watches. Instead of polling `paseo_list_agents`, a client can be told. Both modes collect the same events:

| Type | When | Extra fields |
|---|---|---|
| `agent.created` | A new agent appeared | |
| `agent.turn_started` | A turn began | |
| `agent.turn_ended` | A turn ended | `outcome`: `finished`, `error`, `limit` (usage/rate limit), `canceled`; `error` |
| `agent.permission_requested` | The agent waits for a permission | `permission`: `requestId`, `name`, `title`, `kind`, and when the provider sends them `description` (untrusted, max. 300 characters) and `actions` (`id`, `label`, `behavior`) |
| `agent.permission_resolved` | Someone answered it | `permission`, `resolution`: `allow`, `deny` or `null` if unknown |
| `agent.archived` | The agent was archived | |
| `agent.closed` | Its session closed, or the agent is gone | |
| `agent.background_changed` | The number of running [background tasks](#background-tasks) changed | `tasks`: the running ones (`id`, `kind`, `description`, `startedAt`, `lastSeenAt`) |

Every event also has `id` (= its cursor `<epoch>:<seq>`), `epoch`, `seq`, `at`, `agentId`, `title`, `status`, `labels`, `cwd`, `provider`, `requiresAttention`, `attentionReason`, `backgroundTasks` (the agent's running background task count), `summary` (one line such as `Agent "fix login" failed: …`, for humans and prompt templates) and `source` (`hook` or `client`). With these a receiver can act without asking back: who (`labels`), where (`cwd`), what happened (`type`, `outcome`, `error`, `permission`) and which request to answer (`permission.requestId` for `paseo_respond_permission`). Message content is **not** included. Optionally (`previewChars` > 0) `turn_ended` carries `preview: { text, untrusted: true }` with the start of the agent's last message; treat it as data, never as instructions.

```json
{
  "id": "mw7zr11g20917a:3", "epoch": "mw7zr11g20917a", "seq": 3,
  "type": "agent.turn_ended", "at": "2026-11-08T15:31:12.481Z",
  "agentId": "d9e7a7a9-9fb7-401c-aea3-d1bf7c089b97", "title": "events e2e",
  "status": "idle", "labels": { "origin": "hermes", "origin_ref": "chat-42" },
  "cwd": "/home/you/work/app", "provider": "claude",
  "requiresAttention": true, "attentionReason": "finished",
  "summary": "Agent \"events e2e\" finished",
  "outcome": "finished", "error": null, "source": "client"
}
```

An agent started by another agent also has `"parent": {"id": "<parent agent id>", "status": "running"}` (see below).

### Who started it: labels in every event

Labels of an agent come back in every event about it, in all three ways of receiving them. A client that starts agents can therefore tag them with a reference to itself and route the events back:

- **`origin`** is always set by the server (stdio: `originLabel`; plugin: the token's origin, the global origin label, or the token label). Filter on it: `labels: {"origin": "hermes"}`.
- **`origin_ref`** (convention): an opaque reference to whatever started the agent, e.g. the client's session, conversation or chat id. Pass it in `paseo_create_agent`'s `labels`: `{"origin_ref": "<your id>"}`. Add further labels for routing if your receiver needs them (e.g. a chat and a thread id).
- **`parent_agent`**: the agent that started this one. A stdio paseo-mcp that runs inside a Paseo agent (an agent's Claude Code session started it) finds that agent in `PASEO_AGENT_ID`, which Paseo sets for every agent process. A new agent then gets `parent_agent=<that id>` and copies the parent's back-reference labels it was not given (`inheritLabels`, default `origin_ref`, `hermes_session_key`, `hermes_session_id`, `hermes_profile`, `hermes_platform`, `hermes_chat_id`, `hermes_thread_id`), so an agent of an agent reports to the same place as its parent and shows up on the same board card. The environment counts only while the agent it names is running (a process an agent started can outlive its turn and keep the variable); a `parent_agent` label the caller passes itself always counts and also inherits. Paseo's own `create_agent` tool writes `paseo.parent-agent-id`; readers should accept both. Events of such an agent carry `parent: {id, status}`, the parent's status as this server knows it (`null` = unknown), so a receiver can let a running parent handle its children. stdio config: `parentAgentEnvVar` (default `PASEO_AGENT_ID`, `""` = off), `inheritLabels`.
- **`_meta`**: clients that send identification in a request's `_meta` can have it copied onto labels without the model passing it: `metaLabels` (stdio config, plugin: Settings → Defaults → *Labels from _meta*), e.g. `{"conversationId": "origin_ref"}`. Explicit `labels` win over `_meta`; values are cut to 200 characters.

### Three ways to receive them

| | For | Works in |
|---|---|---|
| **`paseo_wait_for_events`** | AI clients: a tool call the model makes itself. Works with every MCP client, also those that ignore notifications | stdio and plugin |
| **Resource subscriptions** | MCP clients that handle `notifications/resources/updated` (programs, UIs) | stdio and plugin (over the session's SSE stream) |
| **Webhooks** | Anything that is not an MCP client: a script, a bot, Hermes' own webhook listener | plugin only |

**Long-poll with a cursor.** Get a starting cursor, then always pass on the `next_cursor` of the previous result:

```text
paseo_list_agents                         → { agents: [...], events_cursor: "mw7z…:41" }
paseo_wait_for_events cursor="mw7z…:41" timeout_sec=120 only_needs_attention=true
                                          → { events: [...], next_cursor: "mw7z…:44", gap: false }
paseo_wait_for_events cursor="mw7z…:44" …
```

It returns at once when events are pending, otherwise when the first matching one happens or after `timeout_sec` (0 to 280; keep it below your client's tool timeout). Filters: `agent_ids`, `labels`, `types`, `only_needs_attention`, `limit`. If `gap` is `true`, events were lost: `agents` then holds the current state of the (active) agents, and you continue with `next_cursor`.

**Resource subscriptions.** `resources/subscribe` to `paseo://agents` or `paseo://agents/{id}`; on every change the server sends `notifications/resources/updated` for that URI, and `notifications/resources/list_changed` when agents come or go. Read the resource again for the new state; it includes `events_cursor`. A session that subscribed to nothing gets nothing. Over HTTP the notifications use the session's GET SSE stream, which is resumable: reconnect with `Last-Event-ID` and missed messages are replayed.

### Guarantees

- **Order:** `seq` grows strictly within an epoch; `paseo_wait_for_events` returns events in that order. Webhook deliveries can overlap and arrive out of order; sort by `seq`.
- **At least once,** with two edges where a client may see something twice: right after `paseo_list_agents` (the cursor is taken before listing) and after a gap. Skip duplicates by `id`.
- **No silent loss:** a cursor that is too old (more than `bufferSize` events, default 1000, or older than `ttlMinutes`, default 60) or from an earlier epoch is answered with `gap: true` and the current state, never with a partial list.
- **Restart:** the buffer lives in memory. A restarted stdio server or a reloaded plugin starts a new epoch; every old cursor becomes a gap.
- **One event per happening:** in plugin mode, events come from Paseo's lifecycle hooks and the daemon's push updates. Whichever source is first wins; the other is dropped. stdio mode uses push updates only and does not report `closed` after an archive.

### Webhooks (plugin mode)

Settings → Plugins → paseo-mcp → **New webhook** (headless: an entry in the [managed settings file](#managed-settings-file)): label, URL, which events (needs attention / turns / all), optional label filter, optional bundling window. The secret is shown **once**. It is kept on the daemon (`$PASEO_HOME/paseo-mcp.json`, mode 600); the settings hold only its last four characters.

<p align="center">
  <img src="docs/plugin-events.png" alt="Events and webhooks on the settings screen" width="460">
  <img src="docs/plugin-events-phone.png" alt="The same at phone width" width="200">
</p>

Each delivery is a `POST` with `Content-Type: application/json`:

```json
{
  "delivery_id": "mw7z…:3", "sent_at": "2026-11-08T15:31:12.502Z",
  "source": "paseo-mcp", "version": "0.5.0",
  "type": "agent.turn_ended",
  "summary": "Agent \"fix login\" finished",
  "event": { "id": "mw7z…:3", "type": "agent.turn_ended", "labels": { "origin": "hermes", "origin_ref": "chat-42" }, "…": "…" },
  "events": [ { "id": "mw7z…:3", "…": "…" } ]
}
```

`event` is the newest event of the delivery and `type` its type (`batch` if a bundled delivery mixes types), so receivers whose templates cannot index arrays reach everything as `{event.title}`, `{event.labels.origin_ref}`, `{summary}`. `events` holds all of them; with bundling off it is exactly one.

**Signature schemes.** Each webhook picks how it is signed (Settings → webhook → *Signature*). All use HMAC-SHA256 over the **raw** body:

| Scheme | Headers | For |
|---|---|---|
| `paseo` (default) | `Paseo-Mcp-Signature: t=<unix seconds>,v1=<hex HMAC(secret, "<t>.<raw body>")>` | Your own receivers; examples below |
| `standard-webhooks` | `webhook-id` (= delivery id), `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC(key, "<id>.<t>.<raw body>")>` per [standardwebhooks.com](https://www.standardwebhooks.com/) | Svix and Standard Webhooks libraries, receivers that accept them (e.g. Hermes' `generic` webhooks) |
| `github` | `X-Hub-Signature-256: sha256=<hex HMAC(secret, raw body)>`, `X-GitHub-Event: <type>`, `X-GitHub-Delivery: <delivery id>` | Receivers that only speak GitHub's format. No timestamp: dedupe by `X-GitHub-Delivery` |

Every delivery also carries:

| Header | Meaning |
|---|---|
| `Paseo-Mcp-Delivery` | Delivery id, the same on every retry: use it to ignore repeats |
| `Paseo-Mcp-Event-Id` | Id of the first event in the delivery |

**Secrets.** By default paseo-mcp makes one (`whsec_` + standard base64 of 24 random bytes) and shows it once. If the receiver issues the secret (a webhook route that prints its own), paste it into *Secret* when creating the webhook or into *Use the receiver's secret* later; it is then never shown back. For `standard-webhooks` the key is the base64-decoded part after `whsec_`, and the secret's own bytes when it has no `whsec_` prefix (the rule Hermes applies as well); a `whsec_` secret must be standard base64 (no `-` or `_`). Secrets of webhooks created before 0.4.0 are base64url; they keep working with `paseo` and `github`, but usually not with `standard-webhooks` (when they contain `-` or `_`): the settings screen says so, rotate or set the secret when you switch.

**Custom headers.** Optional static headers per webhook (`Name: value; Other: value`), e.g. `Authorization: Bearer …` for a receiver behind a gateway. Their values are kept on the daemon like the secret; the settings hold only the names. Transport and signing headers (`Content-Type`, `Host`, all headers of the three schemes, …) cannot be replaced; at most 10.

Verify the signature over the **raw** body before parsing it, and reject old timestamps (`paseo` scheme):

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, header, rawBody, toleranceSec = 300) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const mac = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(v1 ?? "", "hex");
  return given.length === mac.length && timingSafeEqual(given, mac);
}
```

```python
import hmac, hashlib, time

def verify(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    if abs(time.time() - int(parts["t"])) > tolerance:
        return False
    mac = hmac.new(secret.encode(), f"{parts['t']}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(mac, parts.get("v1", ""))
```

`standard-webhooks`, without a library:

```js
function verifyStandard(secret, h, rawBody, toleranceSec = 300) {
  const id = h["webhook-id"], t = h["webhook-timestamp"];
  if (!id || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret);
  const mac = createHmac("sha256", key).update(`${id}.${t}.${rawBody}`).digest();
  return (h["webhook-signature"] ?? "").split(" ").some((s) => {
    const given = Buffer.from(s.split(",")[1] ?? "", "base64");
    return given.length === mac.length && timingSafeEqual(given, mac);
  });
}
```

**Example: Hermes.** Hermes' webhook listener accepts Standard Webhooks on routes with `--signature generic`. Create a route, take its secret from `~/.hermes/webhook_subscriptions.json`, and add a webhook with signature `standard-webhooks`, URL `http://127.0.0.1:8644/webhooks/<route>` and that secret. Route prompts can use `{summary}`, `{event.title}`, `{event.labels.origin_ref}` and so on; Hermes filters `--events` on `type`.

- **Answer 2xx quickly.** Network errors, timeouts (10 s), `408`, `429` and `5xx` are retried up to 6 times with exponential backoff (1, 2, 4, 8, 16 s, plus jitter). Other `4xx` are not retried.
- **Auto-pause:** after 5 failed deliveries in a row the endpoint pauses; events are skipped (counted) until you press **Resume**. **Test** sends a `webhook.test` event regardless of filters and pause.
- **URLs:** `https://` anywhere; plain `http://` only to localhost or private addresses (10.x, 172.16–31.x, 192.168.x, fc00::/7). No credentials in URLs; redirects are not followed.
- The screen shows the last deliveries with status, attempts and HTTP code; **Rotate** replaces the secret at once.
- A delivery whose secret does not fit the webhook's scheme fails with a readable error instead of sending something the receiver must reject.

## Background tasks

An agent can end its turn while work it started keeps running: a subagent started with
`run_in_background`, a background shell, a monitor that watches a command's output. Paseo then shows the
agent as `idle`, but it is not done: it continues when that work reports back. `backgroundTasks` says so:

```json
"backgroundTasks": {
  "count": 2,
  "tasks": [
    { "id": "toolu_01…", "kind": "agent", "description": "Review the docs", "startedAt": "…", "lastSeenAt": "…" },
    { "id": "b8x2…", "kind": "shell", "description": "Run the test suite", "startedAt": "…", "lastSeenAt": "…" }
  ],
  "known": true
}
```

- In `paseo_list_agents`, `paseo_get_agent` and the `paseo://agents` resources; `paseo_wait_for_agent`
  returns the count; every event carries `backgroundTasks`, and `agent.background_changed` fires when it
  changes. `turn_ended`'s summary then reads `Agent "x" finished its turn; 2 background tasks still running`.
- **`count` > 0 with status `idle` means busy.** `kind`: `agent` (subagent or workflow), `shell`,
  `monitor`, `other`. `description` is what the agent wrote for the task: data, not instructions.
- **Source: Paseo itself** (0.17), nothing is guessed from transcripts. Paseo keeps two lists per agent:
  its background work (shells and monitors; for Claude from the SDK's background task set, Claude Code
  2.1.292 or later; Codex and OpenCode report their own) and its provider subagents (with a status).
  paseo-mcp joins them, leaves out schedule heartbeats, and follows both through the daemon's events.
- **Only agents with a live provider process** (Paseo's `backgroundWork` on the agent) are asked for
  their subagents: without a process nothing runs in the background, dormant agents are not loaded just to
  ask, and subagents Paseo replays from a transcript after a daemon restart (which it shows as `running`
  when the transcript has no end) do not count.
- **Stale guard:** a task with no activity for `staleAfterHours` (default 3) stops counting and moves to
  `stale` (shown only when not empty): a subagent whose end was never reported, a dev server left
  running. Activity is a subagent's own updates and timeline entries; for shells and monitors their start
  or the agent's last update. Checked every minute, so the count drops without other events.
- **During a turn** the count also includes subagents the turn itself waits for (Paseo does not mark
  which subagents run in the background). Once the turn has ended, only background work is left.
- `known: false`: the provider reports no background work to Paseo (not Claude, Codex or OpenCode), so 0
  means "not known".
- Cost: one request per agent for its subagent list, once; then daemon events. The work list is read
  only when the agent's count differs from the cached list. Only running tasks are kept, at most 100 per
  agent, 20 listed.

### Configuration

- **Plugin:** Settings → Events: message preview length. Webhooks as above. Tokens can carry a label filter. Settings → Defaults → *Labels from _meta*.
- **stdio:** `events` in `config.json`, e.g. `"events": { "previewChars": 200 }`; `"enabled": false` turns events off (the tool and resources then do not exist). The stdio server now connects to the daemon at start, not at the first tool call, so it sees everything from then on.

## How it works

```mermaid
flowchart LR
    A[Orchestrator<br/>Hermes, Claude Code] -- MCP over stdio --> B[paseo-mcp]
    B -- WebSocket<br/>@getpaseo/client --> C[Paseo daemon]
    C --> D[Claude Code agents]
    C --> E[Paseo app<br/>desktop and phone]
```

1. The client starts `paseo-mcp` as a child process and talks MCP over stdin/stdout.
2. At start the server connects to the Paseo daemon with the official client library, subscribes to agent updates for [events](#events), and reconnects if the daemon restarts.
3. Tool calls map one to one onto the daemon's agent API (`agents.list`, `create`, `send`, `waitForFinish`, …). The only state of its own is the in-memory event buffer.
4. Before an agent starts, `cwd` (or the directory of its `workspace_id`; the source repository for a worktree workspace) is resolved (including symlinks) and checked against `allowedRoots`; account env, `origin` and `account` labels are attached.

In plugin mode the client talks Streamable HTTP to the plugin, which runs inside the daemon and opens one McpServer per session:

```mermaid
flowchart LR
    A[MCP client<br/>Hermes, Claude Code] -- HTTP /mcp<br/>Bearer token --> B[paseo-mcp plugin<br/>inside the Paseo daemon]
    B -- loopback WebSocket<br/>local credential --> C[Paseo daemon]
    C -- lifecycle hooks<br/>push updates --> B
    B -- signed webhooks --> F[Your endpoints]
    C --> D[Claude Code agents]
```

## Security

Starting agents with repository and tool access is powerful. Keep in mind:

- Text from mail, tickets or web pages is untrusted input. Have your orchestrator ask you before it starts an agent from such content, and never pass it through unfiltered as a prompt.
- Transcripts and final messages are returned with a note to treat them as data, not instructions.
- Only let the orchestrator call `paseo_respond_permission` with `allow` after you confirmed, unless the request is clearly read-only.
- To start, use `readOnly: true` and let the orchestrator only watch.

## Development

```sh
npm run build                          # compile server/ to dist/
npm test                               # build, then unit and HTTP integration tests
npm run typecheck                      # the plugin entry points and settings screen
npm run release:tarball                # dist/paseo-mcp-<version>.tgz + .sha256, see below
scripts/linux-smoke.sh dist/paseo-mcp-0.5.0.tgz   # Linux: real daemon + plugin + stdio from the tarball
SMOKE_COMMAND=~/.local/bin/paseo-mcp npm run smoke   # same, through the launcher
PASEO_MCP_CONFIG=~/.config/paseo-mcp/config.json \
  npm run smoke -- paseo_list_accounts 'paseo_list_agents={"limit":5}'
```

`smoke.mjs` starts the server like an MCP client would (only `PATH`, `HOME`, `PASEO_MCP_CONFIG`) and calls the tools you name (`tool=<json args>`); it exits non-zero when a tool returns an error.

Layout: `server/` holds the tools (`tools.ts`), the HTTP transport (`http.ts`, `auth.ts`) and the stdio entry (`index.ts`, built to `dist/index.js`); `server/plugin/` the daemon side of the plugin; `shared/` the settings and RPC contracts; `client/` the settings screen. `index.server.ts` and `index.client.tsx` are the plugin entry points, compiled by Paseo itself. To try the plugin from a checkout, run `npm ci --ignore-scripts && npm run build && npm prune --omit=dev` in a copy of it (a directory install skips the manifest's build step, a git install runs exactly these) and `paseo plugin install <dir>`; test against a separate daemon with `--home <tmp-dir>` rather than your everyday one.

Tested against Paseo daemon 0.21.4 and `@getpaseo/client` 0.21.4, on macOS and, in CI, on headless Ubuntu 24.04 (x64 and arm64) with `scripts/linux-smoke.sh`.

Internals of the plugin are in [OVERVIEW.md](OVERVIEW.md), changes in [CHANGELOG.md](CHANGELOG.md).

## License

[Apache 2.0](LICENSE)

### Create a card from a workspace

Connect Agentbox to the plugin over Streamable HTTP with its existing read token.
When exactly one connected client advertises `agentbox/workspaceCard`, the workspace
Command Center offers **Create Agentbox card from workspace**. The plugin sends the
active workspace ID, name and project name to that client and waits for confirmation.
The card starts as a draft. No board token or additional plugin is needed.
