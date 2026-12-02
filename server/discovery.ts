// Local discovery: a file local clients (a Hermes plugin, a script) read to find the HTTP endpoint
// and get a read token, so nobody has to create a token and copy it into their config.
//
// The file is `$PASEO_HOME/paseo-mcp.local.json` (mode 600, in Paseo's own home, which is 700): only
// the user the daemon runs as can read it, and that user can read the daemon's own credentials
// anyway. The token has scope `read` (list, read and wait for events; no create, send or stop) and
// is accepted on the loopback listener like any other. Delete the file or run
// `paseo-mcp-admin local rotate` to get a new token; the old one stops working within seconds.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateToken, hashToken } from "./auth.js";
import { expandHome, paseoHome } from "./config.js";

/** File path override; default `$PASEO_HOME/paseo-mcp.local.json`. */
export const DISCOVERY_ENV = "PASEO_MCP_DISCOVERY";
/** Id of the token the discovery file carries (managed ids use "managed:", screen ids are UUIDs). */
export const DISCOVERY_TOKEN_ID = "local:discovery";
export const DISCOVERY_VERSION = 1;
const LOOPBACK = "127.0.0.1";

export function discoveryPath(): string {
  const fromEnv = process.env[DISCOVERY_ENV]?.trim();
  return fromEnv ? expandHome(fromEnv) : join(paseoHome(), "paseo-mcp.local.json");
}

/** What the file holds. `url` is null while the HTTP server is not listening (`error` says why). */
export interface DiscoveryFile {
  version: number;
  url: string | null;
  token: string;
  scope: "read";
  tokenId: string;
  createdAt: string;
  updatedAt: string;
  error?: string | null;
  server?: string;
}

/** The token from an existing file, or null when the file is missing or unusable. */
export function readDiscoveryToken(path = discoveryPath()): { token: string; createdAt: string } | null {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<DiscoveryFile>;
    if (raw && typeof raw.token === "string" && raw.token.length >= 24) {
      return { token: raw.token, createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString() };
    }
  } catch {
    // Missing or not JSON: a new token is made.
  }
  return null;
}

export function writeDiscoveryFile(path: string, doc: DiscoveryFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export function removeDiscoveryFile(path = discoveryPath()): void {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/** A new token for the file (rotation), keeping nothing of the old one. */
export function newDiscoveryToken(): { token: string; createdAt: string } {
  return { token: generateToken(), createdAt: new Date().toISOString() };
}

/** The token record the HTTP server checks requests against (hash only, like every other token). */
export function discoveryTokenRecord(token: { token: string; createdAt: string }) {
  return {
    id: DISCOVERY_TOKEN_ID,
    label: "Local clients (discovery file)",
    scope: "read" as const,
    hash: hashToken(token.token),
    createdAt: token.createdAt,
  };
}

interface ListenSettings {
  http: { enabled: boolean; port: number; bind: string };
  tokens: { id: string; label: string; scope: "read" | "full"; hash: string; createdAt: string }[];
  discovery: { enabled: boolean };
}

/**
 * The settings with the discovery token added and, while discovery is on, a listener even when
 * `http.enabled` is off (then on loopback only).
 */
export function withDiscovery<S extends ListenSettings>(s: S, token: { token: string; createdAt: string } | null): S {
  if (!s.discovery.enabled || !token) return s;
  return {
    ...s,
    http: s.http.enabled ? s.http : { ...s.http, enabled: true, bind: LOOPBACK },
    tokens: [...s.tokens, discoveryTokenRecord(token)],
  };
}
