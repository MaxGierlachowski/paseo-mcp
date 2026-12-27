// What an orchestrator on a box relies on: the accounts of paseo-multi-account, the default mode and
// requests only the owner may allow. Run after `npm run build`.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerTools } from "../dist/tools.js";

const config = {
  allowedRoots: [tmpdir()],
  accounts: {},
  accountEnvVar: "CLAUDE_CONFIG_DIR",
  originLabel: "hermes",
  metaLabels: {},
  readOnly: false,
  defaultProvider: "claude/test-model",
};
const provider = (label, dir) => ({ extends: "claude", label, enabled: false, env: { CLAUDE_CONFIG_DIR: dir } });

let home;
let created;
let answered;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "paseo-home-"));
  process.env.PASEO_HOME = home;
  created = [];
  answered = [];
});
const write = (name, data) => writeFileSync(join(home, name), JSON.stringify(data));

async function call(name, args = {}, cfg = {}) {
  const agent = {
    id: "agent-1",
    status: "idle",
    labels: {},
    pendingPermissions: [
      { id: "r-mail", kind: "tool", name: "mcp__claude_ai_Gmail__send_message" },
      { id: "r-bash", kind: "tool", name: "Bash" },
    ],
  };
  const paseo = {
    agents: {
      list: async () => ({ entries: [{ agent }], pageInfo: { nextCursor: null } }),
      ref: () => ({
        id: agent.id,
        current: () => agent,
        refresh: async () => ({ agent }),
        respondToPermission: async (r) => void answered.push([r.requestId, r.response.behavior]),
      }),
      create: async (req) => (created.push(req), { id: "new" }),
    },
  };
  const server = new McpServer({ name: "paseo", version: "test" });
  registerTools(server, { config: () => ({ ...config, ...cfg }), paseo: async () => paseo, env: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const res = await client.callTool({ name, arguments: args });
  await client.close();
  const text = res.content[0].text;
  return res.isError ? { error: text } : JSON.parse(text);
}
const start = (args, cfg) => call("paseo_create_agent", { cwd: tmpdir(), prompt: "hi", ...args }, cfg);

test("lists and uses the accounts of paseo-multi-account", async () => {
  write("config.json", {
    plugins: { "claude-accounts-usage": { enabled: true } },
    agents: { providers: { claude: {}, "claude-a": provider("A", "/a"), "claude-b": provider("B", "/b") } },
  });
  assert.equal((await call("paseo_list_accounts")).defaultAccount, "claude-a", "the first one without a choice");
  write("claude-accounts.json", { version: 1, activeAccountId: "claude-b", agents: {} });
  assert.deepEqual(await call("paseo_list_accounts"), {
    defaultAccount: "claude-b",
    accounts: [
      { name: "claude-a", active: false, configDir: "/a", note: "A" },
      { name: "claude-b", active: true, configDir: "/b", note: "B" },
    ],
  });
  await start({ account: "claude-a" });
  assert.deepEqual(created[0].env, { PASEO_CLAUDE_ACCOUNT: "/a" });
  await start({});
  assert.deepEqual(created[1].env, {}, "without a name the plugin decides");
});

test("accounts of the config win, and without the plugin there are no others", async () => {
  const agents = { providers: { "claude-a": provider("A", "/a") } };
  write("config.json", { agents });
  assert.deepEqual((await call("paseo_list_accounts")).accounts, []);
  write("config.json", { agents, plugins: { "claude-accounts-usage": { enabled: true } } });
  const { accounts } = await call("paseo_list_accounts", {}, { accounts: { work: { configDir: "/w" } } });
  assert.deepEqual(accounts.map((a) => a.name), ["work"]);
});

test("Claude agents start in auto mode unless the caller or the config says otherwise", async () => {
  const mode = async (args, cfg) => {
    const { mode } = await start(args, cfg);
    assert.equal(created.at(-1).config.modeId ?? null, mode);
    return mode;
  };
  assert.equal(await mode({}), "auto");
  assert.equal(await mode({ provider: "claude-work/x" }), "auto");
  assert.equal(await mode({ mode: "plan" }), "plan");
  assert.equal(await mode({}, { defaultMode: "default" }), "default");
  assert.equal(await mode({ provider: "codex/x" }), null, "other providers have other modes");
});

test("a request for the owner only can be denied but not allowed", async () => {
  const cfg = { ownerOnly: ["mcp__claude_ai_*"] };
  const answer = (request_id, decision, c = cfg) =>
    call("paseo_respond_permission", { agent_id: "agent-1", request_id, decision }, c);
  assert.match((await answer("r-mail", "allow")).error, /Only the owner can allow mcp__claude_ai_Gmail__send_message/);
  assert.match((await answer("r-gone", "allow")).error, /No pending permission request/);
  assert.deepEqual(answered, []);
  await answer("r-bash", "allow");
  await answer("r-mail", "deny");
  await answer("r-mail", "allow", {});
  assert.deepEqual(answered, [["r-bash", "allow"], ["r-mail", "deny"], ["r-mail", "allow"]]);
});
