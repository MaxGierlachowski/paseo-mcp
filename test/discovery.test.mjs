// Local discovery file and `paseo-mcp-admin local`. Run after `npm run build`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findToken, hashToken } from "../dist/auth.js";
import {
  DISCOVERY_TOKEN_ID,
  discoveryPath,
  discoveryTokenRecord,
  newDiscoveryToken,
  readDiscoveryToken,
  removeDiscoveryFile,
  withDiscovery,
  writeDiscoveryFile,
} from "../dist/discovery.js";
import { mergeManaged, resolveManaged } from "../dist/managed.js";

const ADMIN = fileURLToPath(new URL("../dist/admin.js", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "paseo-mcp-discovery-"));

const base = {
  http: { enabled: false, port: 6790, bind: "0.0.0.0" },
  tokens: [{ id: "u1", label: "Screen", scope: "full", hash: "a".repeat(64), createdAt: "2026-01-01T00:00:00Z" }],
  discovery: { enabled: true },
};

test("discoveryPath: $PASEO_MCP_DISCOVERY, else $PASEO_HOME/paseo-mcp.local.json", () => {
  const prev = { d: process.env.PASEO_MCP_DISCOVERY, h: process.env.PASEO_HOME };
  try {
    delete process.env.PASEO_MCP_DISCOVERY;
    process.env.PASEO_HOME = "/var/lib/paseo";
    assert.equal(discoveryPath(), "/var/lib/paseo/paseo-mcp.local.json");
    process.env.PASEO_MCP_DISCOVERY = "/run/paseo-mcp/local.json";
    assert.equal(discoveryPath(), "/run/paseo-mcp/local.json");
  } finally {
    for (const [k, v] of [["PASEO_MCP_DISCOVERY", prev.d], ["PASEO_HOME", prev.h]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("withDiscovery: adds a read token and a loopback listener while http is off", () => {
  const token = newDiscoveryToken();
  const s = withDiscovery(base, token);
  assert.deepEqual(s.http, { enabled: true, port: 6790, bind: "127.0.0.1" });
  assert.equal(s.tokens.length, 2);
  const rec = s.tokens[1];
  assert.equal(rec.id, DISCOVERY_TOKEN_ID);
  assert.equal(rec.scope, "read");
  assert.equal(rec.hash, hashToken(token.token));
  assert.ok(!JSON.stringify(s).includes(token.token), "only the hash is in the settings");
  assert.equal(findToken(token.token, s.tokens)?.id, DISCOVERY_TOKEN_ID);
});

test("withDiscovery: keeps an enabled listener as configured, does nothing when off", () => {
  const token = newDiscoveryToken();
  const on = { ...base, http: { enabled: true, port: 7000, bind: "10.0.0.5" } };
  assert.deepEqual(withDiscovery(on, token).http, on.http);
  const off = { ...base, discovery: { enabled: false } };
  assert.equal(withDiscovery(off, token), off);
  assert.equal(withDiscovery(base, null), base);
});

test("discovery file: mode 600, token read back, unusable files ignored", () => {
  const dir = tmp();
  const path = join(dir, "sub", "paseo-mcp.local.json");
  const token = newDiscoveryToken();
  writeDiscoveryFile(path, { version: 1, url: "http://127.0.0.1:6790/mcp", scope: "read", tokenId: DISCOVERY_TOKEN_ID, ...token, updatedAt: token.createdAt });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readDiscoveryToken(path), token);
  assert.equal(discoveryTokenRecord(token).hash, hashToken(token.token));
  removeDiscoveryFile(path);
  assert.equal(readDiscoveryToken(path), null);
  assert.equal(readDiscoveryToken(join(dir, "missing.json")), null);
});

test("managed file: discovery.enabled overrides the screen", () => {
  const managed = resolveManaged({ discovery: { enabled: false } });
  const merged = mergeManaged({ ...base, webhooks: [], events: { previewChars: 0 }, metaLabels: {} }, managed);
  assert.deepEqual(merged.discovery, { enabled: false });
  assert.throws(() => resolveManaged({ discovery: { enabled: "yes" } }));
});

test("paseo-mcp-admin local rotate/show: new token, never printed", () => {
  const dir = tmp();
  const env = { ...process.env, PASEO_HOME: dir };
  delete env.PASEO_MCP_DISCOVERY;
  const path = join(dir, "paseo-mcp.local.json");
  const old = newDiscoveryToken();
  writeDiscoveryFile(path, { version: 1, url: "http://127.0.0.1:6790/mcp", scope: "read", tokenId: DISCOVERY_TOKEN_ID, ...old, updatedAt: old.createdAt });

  const rotate = spawnSync(process.execPath, [ADMIN, "local", "rotate"], { env, encoding: "utf8" });
  assert.equal(rotate.status, 0, rotate.stderr);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  assert.notEqual(doc.token, old.token);
  assert.equal(doc.url, "http://127.0.0.1:6790/mcp");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(!rotate.stdout.includes(doc.token) && !rotate.stderr.includes(doc.token));

  const show = spawnSync(process.execPath, [ADMIN, "local", "show", "--json"], { env, encoding: "utf8" });
  assert.equal(show.status, 0, show.stderr);
  const view = JSON.parse(show.stdout);
  assert.equal(view.url, "http://127.0.0.1:6790/mcp");
  assert.equal(view.tokenId, DISCOVERY_TOKEN_ID);
  assert.ok(!show.stdout.includes(doc.token));

  const p = spawnSync(process.execPath, [ADMIN, "local", "path"], { env, encoding: "utf8" });
  assert.equal(p.stdout.trim(), path);
});
