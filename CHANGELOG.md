# Changelog

## Unreleased

- Create an Agentbox draft from the workspace Command Center over an existing HTTP session.

## 0.10.0

- **Accounts from paseo-multi-account:** without `accounts` in the config, `paseo_list_accounts` lists the
  plugin's accounts and marks the active one. `paseo_create_agent` with `account` keeps the agent on it.
- **Claude agents start in `auto` mode** when neither the caller nor `defaultMode` names one, as the tool
  description always said. Set `defaultMode: "default"` to be asked for everything.
- **`ownerOnly`** (stdio config): permission requests an orchestrator may deny but not allow, by tool name.

## 0.9.2

- **Faster start:** the release tarball carries one bundled file per plugin side. Paseo compiles plugins at
  every daemon start and reads each imported file, type declarations included; the plugin now loads in about
  half the time. A GitHub install still builds from the sources.

## 0.9.1

- **Paseo 0.21 and newer:** the plugin manifest now requires `>=0.19.0` without an upper bound
  (like Paseo's built-in plugins), so a Paseo update no longer blocks loading. `@getpaseo/client`
  and `@getpaseo/plugin` pinned to 0.21.4. No code changes; typecheck, tests and a live smoke run
  against the Paseo 0.21.4 daemon pass.

## 0.9.0

Workspaces: group several agents under one task.

- **`paseo_list_projects`, `paseo_list_workspaces`** (read scope): Paseo's projects and active
  workspaces (status, kind, directory, branch, project, diff); `paseo_list_workspaces` filters by
  `project_id`.
- **`paseo_create_workspace`, `paseo_archive_workspace`** (full scope): create a workspace from an
  existing folder (`isolation: "local"`) or a new Paseo-managed git worktree (`isolation:
  "worktree"`, `new_branch`/`base_branch` or `checkout_branch`, repository by `cwd` or
  `project_id`); archive it (its agents are archived too; a worktree's directory is removed, its
  branch kept). `allowedRoots` applies to the folder or source repository, to a given
  `project_id`'s root, and to the workspace archived.
- **`paseo_create_agent` `workspace_id`:** start the agent inside an existing workspace instead of
  `cwd` (one of the two is required; not with `worktree_branch`). The workspace's directory (source
  repository for a worktree) must be inside `allowedRoots`. Returns `workspace_id`.
- Agent summaries (`paseo_list_agents`, `paseo_get_agent`, resources) carry `workspaceId`.

## 0.8.1

- **Paseo 0.19:** `@getpaseo/client` and `@getpaseo/plugin` pinned to 0.19.1; the plugin manifest
  requires `>=0.19.0 <0.20.0`. No code changes; typecheck, tests and a live smoke run against the
  Paseo 0.19.1 daemon pass.

## 0.8.0

Local clients find the endpoint and get a token by themselves.

- **Local discovery** (`discovery.enabled`, default on): the plugin writes
  `$PASEO_HOME/paseo-mcp.local.json` (mode 600; `PASEO_MCP_DISCOVERY` for another path) with the HTTP
  endpoint's URL and a generated token of scope `read`. A local client such as the Hermes bridge
  reads it and connects without anyone creating or copying a token. While discovery is on, a
  loopback-only listener runs even when the HTTP switch is off. The token survives restarts, is
  stored in the plugin only as a hash, and is rotated by `paseo-mcp-admin local rotate` or by
  deleting the file (old sessions close within seconds). Switch: settings screen, or
  `"discovery": {"enabled": false}` in the managed file.
- **`paseo-mcp-admin local show|rotate|path`.** `show` prints URL, token id and age, never the token.
- Status reports the discovery file (`discovery: {enabled, path, written}`).

## 0.7.0

Agents started by agents know their parent and report to the same place.

- **`parent_agent`:** a stdio paseo-mcp running inside a Paseo agent (Paseo sets `PASEO_AGENT_ID` for
  every agent process) labels each agent it starts with `parent_agent=<that agent's id>` and copies
  the parent's back-reference labels the caller left empty (`inheritLabels`, default `origin_ref`,
  `hermes_session_key`, `hermes_session_id`, `hermes_profile`, `hermes_platform`, `hermes_chat_id`,
  `hermes_thread_id`). A sub-agent thereby reports to the same session, and a board puts it on the
  parent's card. The environment only counts while the agent it names is running, so a service an
  agent restarted (and which inherited the variable) does not adopt every agent it starts. A
  `parent_agent` label the caller passes itself always counts and also inherits. `paseo_create_agent`
  returns `parent_agent`. stdio config: `parentAgentEnvVar` (`""` = off), `inheritLabels`.
- **`parent` on events:** events of an agent with `parent_agent` (or Paseo's own
  `paseo.parent-agent-id`) carry `parent: {id, status}`, the parent's status at that moment, so a
  receiver can leave a running parent to orchestrate its children and step in once it stopped.

## 0.6.1

The stdio launcher survives plugin updates.

- **Fixed:** after `paseo plugin update`, `~/.local/bin/paseo-mcp` could still point at the deleted
  old checkout, and stdio clients failed with `MCP error -32000: Connection closed`. Paseo reloads the
  plugin before it records the new checkout in `$PASEO_HOME/config.json`, so the sync on load still
  saw the old path. The plugin now also re-syncs the launcher whenever `config.json` changes.
- **Self-healing launcher:** if the checkout it points at is gone, the script looks the current one up
  in `$PASEO_HOME/config.json` at runtime (the plugin whose `paseo-plugin.json` has id `paseo-mcp`;
  without `PASEO_HOME` in the client's environment it uses the daemon's). If none is found it exits
  with a message saying why (no such plugin, unreadable config, checkout without `bin/paseo-mcp`)
  instead of closing the connection silently. Paths are shell-quoted. Existing launchers are rewritten
  on the first load of 0.6.1.

## 0.6.0

Background tasks: whether an agent still works after its turn ended.

- **`backgroundTasks`** on every agent in `paseo_list_agents`, `paseo_get_agent` and the
  `paseo://agents` resources: `{ count, tasks: [{ id, kind, description, startedAt, lastSeenAt }],
  stale?, known }`. `kind`: `agent` (background subagent or workflow), `shell`, `monitor`, `other`. An
  agent that is `idle` with `count` > 0 is still busy. `paseo_wait_for_agent` returns the count.
- **From Paseo, not guessed:** Paseo 0.17 already tracks background shells and monitors (its
  `backgroundWork` inventory) and subagents (its provider-subagent track); paseo-mcp joins both and
  follows them through daemon events. Only agents with a live provider process are asked, so dormant
  agents are not loaded and subagents replayed from a transcript after a daemon restart do not count.
- **New event `agent.background_changed`** when the count changes (with `tasks`); every event carries
  `backgroundTasks`; `turn_ended`'s summary says what still runs. Resource subscribers are notified.
  Webhooks can filter on the new type.
- **Stale guard:** a task with no activity for 3 hours stops counting (listed under `stale`).
  `backgroundTasks.staleAfterHours` in `config.json`, or `PASEO_MCP_BACKGROUND_STALE_HOURS` (both modes);
  `0` = never.
- The stdio server builds its daemon client directly (needed for the subagent calls); behaviour and
  config are unchanged.

## 0.5.0

Paseo 0.17 and headless Linux hosts.

- **Paseo 0.17:** `@getpaseo/client` and `@getpaseo/plugin` pinned to 0.17.3; the plugin manifest
  requires `>=0.17.0 <0.18.0`.
- **Bare providers work again:** Paseo 0.17 wants `provider/model` for new agents. A bare provider
  (`defaultProvider: "claude"`, or `provider: "claude"` in `paseo_create_agent`) now gets the
  provider's default model instead of failing.
- **Release tarball:** `npm run release:tarball` builds `dist/paseo-mcp-<version>.tgz` (top-level
  `paseo-mcp/`) and a `sha256sum`-format `.sha256`. Self-contained (plugin sources, built stdio server,
  production `node_modules`, no native modules), so `paseo plugin install <dir>` and
  `node <dir>/dist/index.js` work offline on any platform. The same commit and tar give the same bytes.
- **Managed settings file** for hosts without the Paseo app: `$PASEO_HOME/paseo-mcp.managed.json`
  (or `PASEO_MCP_MANAGED`) turns the HTTP server on and adds tokens and webhooks; watched and applied
  live, its values win over the settings screen, which shows that it is in use.
- **`paseo-mcp-admin`** (`dist/admin.js`): create, rotate, list and revoke tokens in that file
  non-interactively; the token is printed once or written to a file, only its hash is stored.
- **Headless Linux smoke test** (`scripts/linux-smoke.sh`), run in CI on Ubuntu 24.04 x64 and arm64:
  a real daemon (relay and web UI off), the plugin from the tarball, the HTTP endpoint per scope, an
  agent on a model-free ACP provider, events with `origin_ref`, a permission round trip, a verified
  Standard Webhooks delivery, live token revocation and the stdio server.
- README: "Headless Linux / agentbox" (install commands, endpoint, tokens, stdio config, webhooks);
  examples use generic paths.

## 0.4.0 (unreleased)

Webhooks any receiver can verify, and events that say who started an agent.

- **Signature schemes per webhook:** `paseo` (default, unchanged), `standard-webhooks`
  ([standardwebhooks.com](https://www.standardwebhooks.com/), Svix-compatible: `webhook-id`,
  `webhook-timestamp`, `webhook-signature`) and `github` (`X-Hub-Signature-256`, `X-GitHub-Event`,
  `X-GitHub-Delivery`). Receiver-side helpers `verifyStandardWebhook` and `verifyGithubSignature`.
- **Receiver-issued secrets:** create a webhook with, or switch it to, a secret the receiver gave you;
  it is never echoed back. Generated secrets are now `whsec_` + standard base64 (valid Standard
  Webhooks keys); a secret that does not fit the scheme is reported on the screen and fails deliveries
  with a readable error.
- **Custom headers** per webhook (e.g. `Authorization`), values kept on the daemon like secrets;
  transport and signing headers are protected.
- **Richer payloads:** every event has `cwd`, `provider` and a one-line `summary`; permission events
  carry `description` (untrusted, shortened) and `actions`. Deliveries add `source`, `version`, `type`,
  `summary` and `event` (the newest event) at top level for templates without array indexes.
- **Back-reference to the caller:** labels come back in every event; documented convention
  `origin_ref=<client session id>`, and `metaLabels` copies `_meta` fields of `tools/call` onto labels.
- Fixed: in stdio mode a permission request from a lagging snapshot had `requiresAttention: false`
  and was missed by `only_needs_attention`.
- Fixed: concurrent writes of the plugin's state file could fail on the shared temporary file.

## 0.3.0 (unreleased)

Agent events: push instead of polling.

- **EventHub** with normalized events (`agent.created`, `turn_started`, `turn_ended` with outcome
  finished/error/limit/canceled, `permission_requested`, `permission_resolved`, `archived`, `closed`),
  a cursor `<epoch>:<seq>`, a bounded buffer (1000 events, 60 min) and `gap: true` plus the current
  state when a cursor is too old or from before a restart. Message content only as an opt-in,
  untrusted preview.
- **Two sources:** the plugin's lifecycle hooks and the daemon's agent push updates (also in stdio
  mode); the same happening is reported once.
- **`paseo_wait_for_events`** (read scope): long-poll with cursor and filters. `paseo_list_agents`
  returns `events_cursor`.
- **Resources** `paseo://agents` and `paseo://agents/{id}` with `resources/subscribe`,
  `notifications/resources/updated` and `list_changed`; resumable SSE (`Last-Event-ID`) over HTTP.
- **Webhooks** (plugin): several endpoints with filters, HMAC-SHA256 signatures, delivery id for
  idempotency, retries with backoff, optional bundling, auto-pause, test button, recent deliveries.
  Secrets stay on the daemon and are shown once.
- **Per-token label filter** for events and resources (e.g. only `origin=hermes`).
- stdio connects to the daemon at start; `events` block in `config.json`.

## 0.2.0 (unreleased)

Paseo plugin mode, which replaces the earlier local "Paseo MCP for Hermes" plugin build.

- **Streamable HTTP** at `/mcp` from inside the Paseo daemon, one MCP session per client. Off by
  default, binds to `127.0.0.1`.
- **Bearer tokens** per client with scope `read` (5 tools) or `full` (10), stored as SHA-256 hashes,
  revocable (open sessions end), per-token `origin` label. Host/Origin checks against DNS rebinding,
  1 MiB body limit.
- **Settings screen** (Settings → Plugins → paseo-mcp, ⌘K "MCP server"): server switch and status,
  port and bind address, tokens, allowed roots, defaults, accounts, copyable configs for Hermes and
  Claude Code (CLI and `.mcp.json`).
- **stdio through the plugin:** stable launcher `~/.local/bin/paseo-mcp` that follows plugin updates
  and never overwrites a foreign file, a Test button that starts the server like a client, config and
  sign-in status, copyable stdio configs.
- **stdio signs in with `local-credential`** when no password is configured (loopback only), so it
  keeps working when the daemon has a password.
- Tools moved to `server/tools.ts`, shared by both modes; names, schemas and behaviour unchanged.
  Source moved from `src/` to `server/`; `dist/index.js` stays.
- `npm test` (unit and HTTP integration tests), `npm run typecheck`; `smoke.mjs` takes
  `SMOKE_COMMAND` and fails on tool errors.

## 0.1.0 (2026-11-04)

- stdio MCP server with ten tools: list, read and start agents, send follow-ups, wait, answer
  permissions, archive. `allowedRoots`, `origin`/`account` labels, read-only mode.
