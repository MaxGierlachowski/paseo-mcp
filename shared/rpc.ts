// Contracts between the settings screen and the daemon side.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { TokenRecordSchema, WebhookSchema } from "./settings.js";

export const StatusSchema = z.object({
  enabled: z.boolean(),
  listening: z.boolean(),
  /** The URL clients connect to, when listening. */
  url: z.string().nullable(),
  /** Why the server is not listening although enabled, e.g. a port collision. */
  error: z.string().nullable(),
  /** Open sessions per token id. */
  sessions: z.record(z.string(), z.number()),
  /** Last authenticated request per token id (ISO time). */
  lastUsed: z.record(z.string(), z.string()),
  /** The managed settings file (headless installs): what it adds, or why it is ignored. */
  managed: z
    .object({
      path: z.string(),
      loaded: z.boolean(),
      tokens: z.number(),
      webhooks: z.number(),
      error: z.string().nullable(),
    })
    .optional(),
  /** Local discovery file: where it is and whether local clients can use it. */
  discovery: z
    .object({
      enabled: z.boolean(),
      path: z.string(),
      written: z.boolean(),
    })
    .optional(),
});

export type McpStatus = z.infer<typeof StatusSchema>;

export const statusRpc = defineRpc({
  name: "mcp.status",
  input: z.object({}),
  output: StatusSchema,
});

/**
 * Creates a token on the daemon and returns it with the record to store. The daemon keeps neither:
 * the screen saves the record (hash only) into the settings and shows the token once.
 */
export const createTokenRpc = defineRpc({
  name: "mcp.tokens.create",
  input: z.object({
    label: z.string().trim().min(1).max(60),
    scope: z.enum(["read", "full"]),
    origin: z.string().trim().max(60).optional(),
    labelFilter: z.record(z.string(), z.string()).optional(),
  }),
  output: z.object({ token: z.string(), record: TokenRecordSchema }),
});

// ---------------------------------------------------------------- stdio clients

export const SnippetSchema = z.object({
  id: z.string(),
  label: z.string(),
  hint: z.string(),
  text: z.string(),
});

export type SnippetView = z.infer<typeof SnippetSchema>;

export const StdioStatusSchema = z.object({
  pluginDirectory: z.string().nullable(),
  /** What stdio clients should run: the launcher when it is ours, else bin/paseo-mcp in the checkout. */
  command: z.string().nullable(),
  built: z.boolean(),
  launcher: z.object({
    path: z.string(),
    status: z.enum(["written", "unchanged", "foreign-file", "plugin-not-found"]),
  }),
  config: z.object({
    path: z.string(),
    exists: z.boolean(),
    error: z.string().nullable(),
    allowedRoots: z.array(z.string()),
    accounts: z.array(z.string()),
    readOnly: z.boolean(),
    hasPassword: z.boolean(),
  }),
  auth: z.object({
    /** open: the daemon has no password; local-credential: the server reads Paseo's loopback token. */
    mode: z.enum(["open", "local-credential", "password-in-config", "missing-credential"]),
    /** Masked preview of the loopback token, never the token itself. */
    masked: z.string().nullable(),
  }),
  snippets: z.array(SnippetSchema),
});

export type StdioStatusView = z.infer<typeof StdioStatusSchema>;

export const ProbeSchema = z.object({
  ok: z.boolean(),
  tools: z.number().nullable(),
  agents: z.number().nullable(),
  ms: z.number(),
  error: z.string().nullable(),
});

export type ProbeView = z.infer<typeof ProbeSchema>;

export const stdioStatusRpc = defineRpc({ name: "mcp.stdio.status", input: z.object({}), output: StdioStatusSchema });

/** Starts the stdio server like a client would and calls tools/list and paseo_list_agents. */
export const probeRpc = defineRpc({ name: "mcp.stdio.probe", input: z.object({}), output: ProbeSchema });

// ---------------------------------------------------------------- webhooks

const HeadersSchema = z.record(z.string(), z.string());

const WebhookInputSchema = WebhookSchema.pick({
  label: true,
  url: true,
  types: true,
  labels: true,
  onlyNeedsAttention: true,
  batchMs: true,
}).extend({
  signature: WebhookSchema.shape.signature.optional(),
  /** Use this secret instead of generating one, e.g. the one the receiver issued. */
  secret: z.string().optional(),
  /** Static headers sent with every delivery; the daemon keeps the values. */
  headers: HeadersSchema.optional(),
});

/**
 * Creates a webhook: the daemon checks the URL, makes an id and a secret (or takes the given one)
 * and keeps the secret and header values. The screen saves the returned record into the settings
 * and shows a generated secret once.
 */
export const createWebhookRpc = defineRpc({
  name: "mcp.webhooks.create",
  input: WebhookInputSchema,
  output: z.object({ secret: z.string(), imported: z.boolean(), record: WebhookSchema }),
});

/**
 * A new secret for an existing webhook; the old one stops working at once. With `secret`, that one
 * is used (imported from the receiver) and not echoed back.
 */
export const rotateWebhookSecretRpc = defineRpc({
  name: "mcp.webhooks.rotate",
  input: z.object({ id: z.string().min(1), secret: z.string().optional() }),
  output: z.object({ secret: z.string(), imported: z.boolean(), secretHint: z.string() }),
});

/** Replaces the static headers of a webhook. Returns the names for the settings. */
export const setWebhookHeadersRpc = defineRpc({
  name: "mcp.webhooks.headers",
  input: z.object({ id: z.string().min(1), headers: HeadersSchema }),
  output: z.object({ headerNames: z.array(z.string()) }),
});

const DeliverySchema = z.object({
  id: z.string(),
  endpointId: z.string(),
  at: z.string(),
  events: z.number(),
  test: z.boolean(),
  status: z.enum(["delivered", "failed", "retrying"]),
  attempts: z.number(),
  httpStatus: z.number().nullable(),
  error: z.string().nullable(),
  ms: z.number(),
});

export type DeliveryView = z.infer<typeof DeliverySchema>;

export const testWebhookRpc = defineRpc({
  name: "mcp.webhooks.test",
  input: z.object({ id: z.string().min(1) }),
  output: DeliverySchema,
});

export const resumeWebhookRpc = defineRpc({
  name: "mcp.webhooks.resume",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ id: z.string() }),
});

export const WebhookStatusSchema = z.object({
  paused: z.boolean(),
  consecutiveFailures: z.number(),
  dropped: z.number(),
  hasSecret: z.boolean(),
  /** Why the stored secret does not work with the endpoint's signature scheme, if it does not. */
  secretError: z.string().nullable(),
  deliveries: z.array(DeliverySchema),
});

export type WebhookStatusView = z.infer<typeof WebhookStatusSchema>;

export const webhookStatusRpc = defineRpc({
  name: "mcp.webhooks.status",
  input: z.object({}),
  output: z.object({
    webhooks: z.record(z.string(), WebhookStatusSchema),
    /** Current event cursor and how many events are retained, for the screen. */
    events: z.object({ cursor: z.string(), sources: z.array(z.string()) }),
  }),
});

export const agentboxAvailable = defineSubscription({
  name: "agentbox.available",
  input: z.object({}),
  event: z.boolean(),
});

export const workspaceCard = defineRpc({
  name: "agentbox.workspace-card",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({}),
});
