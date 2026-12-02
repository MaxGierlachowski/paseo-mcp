/**
 * Agents started by agents. When paseo-mcp runs inside a Paseo agent (the stdio server a Claude Code
 * session in Paseo starts), the daemon put that agent's id into the environment (`PASEO_AGENT_ID`).
 * A new agent then gets `parent_agent=<that id>` and copies the parent's back-reference labels
 * (`origin_ref`, `hermes_session_key`, ...), so whatever the parent reports to also learns about the
 * child, and a board shows it on the parent's card.
 *
 * Label contract:
 * - `parent_agent`: id of the agent that started this one. Paseo's own `create_agent` tool writes
 *   `paseo.parent-agent-id`; readers accept either.
 * - inherited labels: copied from the parent only when the caller did not set them.
 *
 * An environment variable can be inherited by accident (a process an agent started that outlives the
 * agent's turn, e.g. a restarted service). So the environment only counts while the agent it names
 * is running: an agent calling a tool is always in a turn.
 */
import type { AgentEvent } from "./events.js";

export const PARENT_LABEL = "parent_agent";
export const PASEO_PARENT_LABEL = "paseo.parent-agent-id";
export const DEFAULT_PARENT_ENV_VAR = "PASEO_AGENT_ID";
export const DEFAULT_INHERIT_LABELS: readonly string[] = [
  "origin_ref",
  "hermes_session_key",
  "hermes_session_id",
  "hermes_profile",
  "hermes_platform",
  "hermes_chat_id",
  "hermes_thread_id",
];
/** Parent states in which an agent can be the caller. */
const CALLER_STATES = new Set(["running", "initializing"]);

export interface ParentInfo {
  id: string;
  status: string | null;
  labels: Readonly<Record<string, string>>;
}

/** The parent named by an agent's labels (ours first, then Paseo's own). */
export function parentOf(labels: Readonly<Record<string, string>> | null | undefined): string | undefined {
  const id = labels?.[PARENT_LABEL] || labels?.[PASEO_PARENT_LABEL];
  return id?.trim() || undefined;
}

/** The agent id the environment names, or undefined (no variable, or switched off with ""). */
export function envParentId(env: NodeJS.ProcessEnv, varName: string | undefined): string | undefined {
  const name = (varName ?? DEFAULT_PARENT_ENV_VAR).trim();
  if (!name) return undefined;
  return env[name]?.trim() || undefined;
}

/**
 * Labels a new agent gets from its parent: `parent_agent` plus every inherited label the caller left
 * empty. `fromEnv` parents count only while running (see the module comment); a parent the caller
 * named itself always counts.
 */
export function lineageLabels(
  parent: ParentInfo | null,
  given: Readonly<Record<string, string>>,
  inherit: readonly string[],
  fromEnv: boolean,
): Record<string, string> {
  if (!parent) return {};
  if (fromEnv && !CALLER_STATES.has(parent.status ?? "")) return {};
  const out: Record<string, string> = { [PARENT_LABEL]: parent.id };
  for (const name of inherit) {
    const value = parent.labels[name];
    if (value && !given[name]) out[name] = value;
  }
  return out;
}

/** `parent` field of an event: the parent's id and status as the hub knows them (status null = unknown). */
export function parentField(
  labels: Readonly<Record<string, string>>,
  statusOf: (agentId: string) => string | null | undefined,
): AgentEvent["parent"] | undefined {
  const id = parentOf(labels);
  if (!id) return undefined;
  return { id, status: statusOf(id) ?? null };
}
