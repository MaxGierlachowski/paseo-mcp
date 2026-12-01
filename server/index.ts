#!/usr/bin/env node
/**
 * paseo-mcp — MCP server that lets an orchestrator agent (Hermes, Claude, …)
 * see and steer the coding agents managed by a local Paseo daemon.
 *
 * Transport: stdio. Talks to the daemon over its WebSocket API via @getpaseo/client.
 * The same tools also run inside Paseo as a plugin over Streamable HTTP; see ../index.server.ts.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { backgroundStaleMs, loadConfig, readLocalCredential, type Config } from "./config.js";
import { BackgroundTracker } from "./background.js";
import { errText, registerTools } from "./tools.js";
import { EventHub } from "./events.js";
import { ClientEventSource, fetchPreview } from "./agent-source.js";
import { registerAgentResources } from "./resources.js";
import { VERSION } from "./version.js";

const cfg: Config = loadConfig();

// ---------------------------------------------------------------- connection

// The daemon client itself, not createPaseoClient: background tasks need calls PaseoApi does not wrap.
interface Connection {
  daemon: DaemonClient;
  api: PaseoApi;
}

let client: Connection | null = null;
let connecting: Promise<Connection> | null = null;

async function close(c: Connection): Promise<void> {
  try {
    await c.api.dispose();
  } finally {
    await c.daemon.close();
  }
}

async function connection(): Promise<Connection> {
  if (client && client.daemon.getConnectionState().status === "connected") return client;
  if (connecting) return connecting;
  connecting = (async () => {
    if (client) await close(client).catch(() => {});
    const daemon = new DaemonClient({
      url: cfg.daemonUrl,
      password: cfg.password,
      // Without a password, authenticate like the paseo CLI does on this machine. Read on every
      // connect: the daemon rotates it on restart.
      localCredential: cfg.password ? undefined : () => readLocalCredential(cfg.daemonUrl),
      clientId: "paseo-mcp",
      clientType: "cli",
      connectTimeoutMs: 10_000,
      reconnect: { enabled: true },
      // stdout belongs to the MCP protocol; keep the SDK quiet.
      logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    });
    // getConnectionState lets the event source notice a lost connection, as with createPaseoClient.
    const c: Connection = { daemon, api: Object.assign(createPaseoApi(daemon), { getConnectionState: () => daemon.getConnectionState() }) };
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        daemon.connect(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("connect timed out after 8s")), 8000);
        }),
      ]);
    } catch (e) {
      await close(c).catch(() => {});
      throw e;
    } finally {
      clearTimeout(timer);
    }
    client = c;
    return c;
  })();
  try {
    return await connecting;
  } catch (e) {
    throw new Error(
      `Cannot reach Paseo daemon at ${cfg.daemonUrl}. Is Paseo running? (${errText(e)})`,
    );
  } finally {
    connecting = null;
  }
}

const paseo = async (): Promise<PaseoApi> => (await connection()).api;

// ---------------------------------------------------------------- server

const hub = cfg.events.enabled
  ? new EventHub({
      capacity: cfg.events.bufferSize,
      ttlMs: cfg.events.ttlMinutes * 60_000,
      previewChars: cfg.events.previewChars,
    })
  : undefined;
const background = new BackgroundTracker({
  daemon: async () => (await connection()).daemon,
  staleAfterMs: () => backgroundStaleMs(cfg.backgroundTasks.staleAfterHours),
});
// Events start with the server, not with the first tool call, so nothing before it is missed.
const source = hub ? new ClientEventSource({ hub, paseo, preview: fetchPreview, background }) : undefined;
source?.start();

const server = new McpServer({ name: "paseo", version: VERSION });
if (hub) registerAgentResources(server, { events: hub, paseo, background });
registerTools(server, { config: () => cfg, paseo, events: hub, background });

// ---------------------------------------------------------------- start

const transport = new StdioServerTransport();

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  // Don't let a hanging WebSocket close keep the process alive.
  setTimeout(() => process.exit(0), 2000).unref();
  source?.stop();
  background.stop();
  if (client) await close(client).catch(() => {});
  process.exit(0);
};
transport.onclose = shutdown;
process.stdin.on("end", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(transport);
