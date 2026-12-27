import { readFileSync } from "node:fs";
import { join } from "node:path";
import { paseoHome, type ToolConfig } from "./config.js";

/** Launch env paseo-multi-account reads: the chat stays on this account. */
const PIN_ENV = "PASEO_CLAUDE_ACCOUNT";
const PLUGIN = "claude-accounts-usage";

interface PaseoFile {
  plugins?: Record<string, { enabled?: boolean }>;
  agents?: { providers?: Record<string, { extends?: string; label?: string; env?: Record<string, string> }> };
}

export interface Accounts {
  accounts: Record<string, { configDir: string; note?: string }>;
  /** The account an agent runs on when the caller names none. */
  active: string | null;
  envVar: string;
}

function readJson<T>(name: string): T | null {
  try {
    return JSON.parse(readFileSync(join(paseoHome(), name), "utf8")) as T;
  } catch {
    return null;
  }
}

/** The accounts of the config, else those paseo-multi-account manages: providers extending "claude". */
export function claudeAccounts(cfg: ToolConfig): Accounts {
  const own = { accounts: cfg.accounts, active: cfg.defaultAccount ?? null, envVar: cfg.accountEnvVar };
  if (Object.keys(cfg.accounts).length) return own;
  const paseo = readJson<PaseoFile>("config.json");
  const plugin = paseo?.plugins?.[PLUGIN];
  if (!plugin || plugin.enabled === false) return own;

  const accounts: Accounts["accounts"] = {};
  for (const [id, provider] of Object.entries(paseo?.agents?.providers ?? {})) {
    const configDir = provider.env?.CLAUDE_CONFIG_DIR?.trim();
    if (provider.extends === "claude" && configDir) accounts[id] = { configDir, note: provider.label };
  }
  const chosen = readJson<{ activeAccountId?: string | null }>("claude-accounts.json")?.activeAccountId;
  // Like the plugin: without a valid choice the first account is the active one.
  const active = chosen && accounts[chosen] ? chosen : (Object.keys(accounts)[0] ?? null);
  return { accounts, active, envVar: PIN_ENV };
}
