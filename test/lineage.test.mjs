// Agents started by agents: parent_agent, inherited labels, the stale-environment guard, and the
// parent field on events. Run after `npm run build`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerTools } from "../dist/tools.js";
import { EventHub } from "../dist/events.js";
import { envParentId, lineageLabels, parentOf, PARENT_LABEL, PASEO_PARENT_LABEL } from "../dist/lineage.js";

const config = {
  allowedRoots: [tmpdir()],
  accounts: {},
  accountEnvVar: "CLAUDE_CONFIG_DIR",
  originLabel: "hermes",
  metaLabels: {},
  readOnly: false,
  defaultProvider: "claude/test-model",
};

const parentAgent = (status, labels = {}) => ({
  id: "parent-0001-aaaa",
  title: "Parent",
  status,
  labels: { origin: "hermes", origin_ref: "local-abc", hermes_session_key: "agent:main:local:dm:local-abc", topic: "x", ...labels },
  pendingPermissions: [],
});

function fakePaseo(agents) {
  const created = [];
  return {
    created,
    agents: {
      async list() {
        return { entries: agents.map((agent) => ({ agent })), pageInfo: { nextCursor: null } };
      },
      ref(agent) {
        return { id: agent.id, current: () => agent, refresh: async () => ({ agent }) };
      },
      async create(req) {
        created.push(req);
        return { id: `child-${created.length}` };
      },
    },
  };
}

async function create(paseo, { env = {}, labels, cfg = config } = {}) {
  const server = new McpServer({ name: "paseo", version: "test" });
  registerTools(server, { config: () => cfg, paseo: async () => paseo, env });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const res = await client.callTool({
    name: "paseo_create_agent",
    arguments: { cwd: tmpdir(), prompt: "hi", ...(labels ? { labels } : {}) },
  });
  await client.close();
  assert.equal(res.isError, undefined, JSON.stringify(res.content));
  return { result: JSON.parse(res.content[0].text), labels: paseo.created.at(-1).labels };
}

test("an agent started inside a running agent gets parent_agent and the session labels", async () => {
  const paseo = fakePaseo([parentAgent("running")]);
  const { result, labels } = await create(paseo, { env: { PASEO_AGENT_ID: "parent-0001-aaaa" } });
  assert.equal(labels[PARENT_LABEL], "parent-0001-aaaa");
  assert.equal(labels.origin_ref, "local-abc");
  assert.equal(labels.hermes_session_key, "agent:main:local:dm:local-abc");
  assert.equal(labels.topic, undefined, "only inheritLabels are copied");
  assert.equal(labels.origin, "hermes");
  assert.equal(result.parent_agent, "parent-0001-aaaa");
});

test("the caller's own labels win over inherited ones, the environment wins for parent_agent", async () => {
  const paseo = fakePaseo([parentAgent("running")]);
  const { labels } = await create(paseo, {
    env: { PASEO_AGENT_ID: "parent-0001-aaaa" },
    labels: { origin_ref: "mine", [PARENT_LABEL]: "someone-else" },
  });
  assert.equal(labels.origin_ref, "mine");
  assert.equal(labels[PARENT_LABEL], "parent-0001-aaaa");
});

test("a stale environment (the named agent is not running) adds nothing", async () => {
  for (const status of ["idle", "closed", "error"]) {
    const paseo = fakePaseo([parentAgent(status)]);
    const { labels } = await create(paseo, { env: { PASEO_AGENT_ID: "parent-0001-aaaa" } });
    assert.equal(labels[PARENT_LABEL], undefined, status);
    assert.equal(labels.origin_ref, undefined, status);
  }
  const { labels } = await create(fakePaseo([]), { env: { PASEO_AGENT_ID: "gone" } });
  assert.equal(labels[PARENT_LABEL], undefined);
});

test("a parent the caller names itself counts whatever its state", async () => {
  const paseo = fakePaseo([parentAgent("idle")]);
  const { labels } = await create(paseo, { labels: { [PARENT_LABEL]: "parent-0001" } });
  assert.equal(labels[PARENT_LABEL], "parent-0001-aaaa");
  assert.equal(labels.hermes_session_key, "agent:main:local:dm:local-abc");
});

test("no environment, no parent; parentAgentEnvVar '' switches it off; inheritLabels configurable", async () => {
  let r = await create(fakePaseo([parentAgent("running")]));
  assert.equal(r.labels[PARENT_LABEL], undefined);
  r = await create(fakePaseo([parentAgent("running")]), {
    env: { PASEO_AGENT_ID: "parent-0001-aaaa" },
    cfg: { ...config, parentAgentEnvVar: "" },
  });
  assert.equal(r.labels[PARENT_LABEL], undefined);
  r = await create(fakePaseo([parentAgent("running")]), {
    env: { MY_AGENT: "parent-0001-aaaa" },
    cfg: { ...config, parentAgentEnvVar: "MY_AGENT", inheritLabels: ["topic"] },
  });
  assert.equal(r.labels[PARENT_LABEL], "parent-0001-aaaa");
  assert.equal(r.labels.topic, "x");
  assert.equal(r.labels.origin_ref, undefined);
});

test("helpers", () => {
  assert.equal(parentOf({ [PASEO_PARENT_LABEL]: "p1" }), "p1");
  assert.equal(parentOf({ [PARENT_LABEL]: "p2", [PASEO_PARENT_LABEL]: "p1" }), "p2");
  assert.equal(parentOf({}), undefined);
  assert.equal(envParentId({ PASEO_AGENT_ID: " a " }, undefined), "a");
  assert.equal(envParentId({ PASEO_AGENT_ID: "a" }, ""), undefined);
  assert.deepEqual(lineageLabels(null, {}, ["x"], true), {});
  assert.deepEqual(lineageLabels({ id: "p", status: "initializing", labels: { x: "1" } }, {}, ["x"], true), { parent_agent: "p", x: "1" });
});

test("events of a child carry the parent's id and status", () => {
  const hub = new EventHub();
  hub.seed({ agentId: "parent-0001-aaaa", status: "running", inTurn: true, labels: {} });
  const e = hub.publish({ type: "agent.turn_ended", agentId: "child-1", labels: { [PARENT_LABEL]: "parent-0001-aaaa" }, source: "push" });
  assert.deepEqual(e.parent, { id: "parent-0001-aaaa", status: "running" });
  hub.publish({ type: "agent.turn_ended", agentId: "parent-0001-aaaa", source: "push" });
  hub.publish({ type: "agent.turn_started", agentId: "child-1", source: "push" });
  const e2 = hub.publish({ type: "agent.turn_ended", agentId: "child-1", source: "push" });
  assert.deepEqual(e2.parent, { id: "parent-0001-aaaa", status: "idle" });
  const e3 = hub.publish({ type: "agent.turn_ended", agentId: "child-2", labels: { [PASEO_PARENT_LABEL]: "unknown" }, source: "push" });
  assert.deepEqual(e3.parent, { id: "unknown", status: null });
  const e4 = hub.publish({ type: "agent.turn_ended", agentId: "solo", labels: {}, source: "push" });
  assert.equal("parent" in e4, false);
});
