// Workspace and project tools against a stub of @getpaseo/client's workspaces/projects API.
// Run after `npm run build`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerTools } from "../dist/tools.js";

const allowedRoot = realpathSync(mkdtempSync(join(tmpdir(), "paseo-mcp-ws-")));
const outsideRoot = realpathSync(mkdtempSync(join(tmpdir(), "paseo-mcp-outside-")));

const config = {
  allowedRoots: [allowedRoot],
  accounts: {},
  accountEnvVar: "CLAUDE_CONFIG_DIR",
  originLabel: "hermes",
  metaLabels: {},
  readOnly: false,
  defaultProvider: "claude/test-model",
};

const project = (id, rootPath) => ({
  projectId: id,
  projectDisplayName: id,
  projectRootPath: rootPath,
  projectKind: "git",
});

const workspace = (id, overrides = {}) => ({
  id,
  projectId: "prj-app",
  projectDisplayName: "app",
  projectRootPath: allowedRoot,
  workspaceDirectory: allowedRoot,
  workspaceKind: "local_checkout",
  name: id,
  status: "done",
  activityAt: "2026-12-09T10:00:00Z",
  createdAt: "2026-12-09T09:00:00Z",
  archivingAt: null,
  gitRuntime: { currentBranch: "main" },
  githubRuntime: null,
  scripts: [],
  ...overrides,
});

/** Records every call; workspaces is a map id -> descriptor of active workspaces. */
function fakePaseo({ projects = [], workspaces = {} } = {}) {
  const calls = { list: [], create: [], archive: [], agentCreate: [], workspaceAgentCreate: [] };
  const workspaceHandle = (id) => {
    let current = null;
    return {
      id,
      current: () => current,
      async refresh() {
        current = workspaces[id] ?? null;
        return current;
      },
      agents: {
        async create(options) {
          calls.workspaceAgentCreate.push({ workspaceId: id, options });
          return { id: `agent-in-${id}` };
        },
      },
      async archive() {
        calls.archive.push(id);
        delete workspaces[id];
        return { requestId: "r", workspaceId: id, archivedAt: "2026-12-09T11:00:00Z", error: null };
      },
    };
  };
  return {
    calls,
    agents: {
      async list() {
        return { entries: [], pageInfo: { nextCursor: null } };
      },
      async create(options) {
        calls.agentCreate.push(options);
        return { id: "agent-plain" };
      },
    },
    projects: {
      async list() {
        return { requestId: "r", projects };
      },
    },
    workspaces: {
      async list(options) {
        calls.list.push(options);
        const entries = Object.values(workspaces).filter(
          (entry) => !options?.filter?.projectId || entry.projectId === options.filter.projectId,
        );
        return { requestId: "r", entries, pageInfo: { nextCursor: null, prevCursor: null, hasMore: false } };
      },
      ref: (id) => workspaceHandle(id),
      async create(options) {
        calls.create.push(options);
        const id = `wks_${String(calls.create.length).padStart(16, "0")}`;
        const directory = options.source.kind === "directory" ? options.source.path : join(allowedRoot, "wt");
        workspaces[id] = workspace(id, {
          workspaceDirectory: directory,
          workspaceKind: options.source.kind === "directory" ? "local_checkout" : "worktree",
          name: options.title ?? id,
        });
        const handle = workspaceHandle(id);
        await handle.refresh();
        return handle;
      },
    },
  };
}

async function connect(paseo, { cfg = config, scope } = {}) {
  const server = new McpServer({ name: "paseo", version: "test" });
  registerTools(server, { config: () => cfg, paseo: async () => paseo, scope });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
}

async function call(paseo, name, args, options) {
  const client = await connect(paseo, options);
  const res = await client.callTool({ name, arguments: args });
  await client.close();
  return { isError: Boolean(res.isError), text: res.content[0].text };
}

const data = (res) => {
  assert.equal(res.isError, false, res.text);
  return JSON.parse(res.text);
};

test("workspace tools are registered by scope: list tools read, create/archive full", async () => {
  const reader = await connect(fakePaseo(), { scope: "read" });
  const readNames = (await reader.listTools()).tools.map((tool) => tool.name);
  await reader.close();
  assert.ok(readNames.includes("paseo_list_projects"));
  assert.ok(readNames.includes("paseo_list_workspaces"));
  assert.ok(!readNames.includes("paseo_create_workspace"));
  assert.ok(!readNames.includes("paseo_archive_workspace"));

  const writer = await connect(fakePaseo());
  const fullNames = (await writer.listTools()).tools.map((tool) => tool.name);
  await writer.close();
  assert.ok(fullNames.includes("paseo_create_workspace"));
  assert.ok(fullNames.includes("paseo_archive_workspace"));
});

test("paseo_list_projects returns id, name, root path and kind", async () => {
  const paseo = fakePaseo({ projects: [project("prj-app", allowedRoot)] });
  assert.deepEqual(data(await call(paseo, "paseo_list_projects", {})), {
    count: 1,
    projects: [{ id: "prj-app", name: "prj-app", rootPath: allowedRoot, kind: "git" }],
  });
});

test("paseo_list_workspaces passes project_id and limit to the daemon and summarizes entries", async () => {
  const paseo = fakePaseo({
    workspaces: {
      wks_a: workspace("wks_a"),
      wks_b: workspace("wks_b", { projectId: "prj-other" }),
    },
  });
  const result = data(await call(paseo, "paseo_list_workspaces", { project_id: "prj-app", limit: 10 }));
  assert.equal(paseo.calls.list[0].filter.projectId, "prj-app");
  assert.equal(paseo.calls.list[0].page.limit, 10);
  assert.equal(result.count, 1);
  assert.equal(result.more, false);
  assert.deepEqual(result.workspaces[0], {
    id: "wks_a",
    name: "wks_a",
    status: "done",
    kind: "local_checkout",
    directory: allowedRoot,
    branch: "main",
    projectId: "prj-app",
    projectName: "app",
    projectRootPath: allowedRoot,
    diffStat: null,
    activityAt: "2026-12-09T10:00:00Z",
    createdAt: "2026-12-09T09:00:00Z",
    archivingAt: null,
  });
});

test("paseo_create_workspace local adopts a folder inside allowedRoots", async () => {
  const paseo = fakePaseo();
  const result = data(await call(paseo, "paseo_create_workspace", { isolation: "local", cwd: allowedRoot, title: "TICKET-1" }));
  assert.deepEqual(paseo.calls.create[0], {
    source: { kind: "directory", path: allowedRoot, projectId: undefined },
    title: "TICKET-1",
  });
  assert.equal(result.name, "TICKET-1");
  assert.equal(result.directory, allowedRoot);
  assert.match(result.id, /^wks_/);
});

test("paseo_create_workspace worktree branches off or checks out", async () => {
  const paseo = fakePaseo();
  data(await call(paseo, "paseo_create_workspace", { isolation: "worktree", cwd: allowedRoot, new_branch: "feat/x", base_branch: "main" }));
  assert.deepEqual(paseo.calls.create[0].source, {
    kind: "worktree",
    cwd: allowedRoot,
    projectId: undefined,
    action: "branch-off",
    branchName: "feat/x",
    baseBranch: "main",
  });
  data(await call(paseo, "paseo_create_workspace", { isolation: "worktree", cwd: allowedRoot, checkout_branch: "fix/y" }));
  assert.deepEqual(paseo.calls.create[1].source, {
    kind: "worktree",
    cwd: allowedRoot,
    projectId: undefined,
    action: "checkout",
    refName: "fix/y",
  });
});

test("paseo_create_workspace worktree resolves project_id to the project root and checks allowedRoots", async () => {
  const paseo = fakePaseo({ projects: [project("prj-app", allowedRoot), project("prj-out", outsideRoot)] });
  data(await call(paseo, "paseo_create_workspace", { isolation: "worktree", project_id: "prj-app", new_branch: "feat/z" }));
  assert.equal(paseo.calls.create[0].source.cwd, allowedRoot);
  assert.equal(paseo.calls.create[0].source.projectId, "prj-app");

  const outside = await call(paseo, "paseo_create_workspace", { isolation: "worktree", project_id: "prj-out" });
  assert.ok(outside.isError);
  assert.match(outside.text, /outside allowedRoots/);
  const unknown = await call(paseo, "paseo_create_workspace", { isolation: "worktree", project_id: "prj-none" });
  assert.match(unknown.text, /No project with id "prj-none"/);
  assert.equal(paseo.calls.create.length, 1);
});

test("paseo_create_workspace rejects invalid combinations and folders outside allowedRoots", async () => {
  const paseo = fakePaseo();
  const cases = [
    [{ isolation: "local" }, /needs cwd/],
    [{ isolation: "local", cwd: allowedRoot, new_branch: "x" }, /only apply to isolation "worktree"/],
    [{ isolation: "worktree" }, /needs cwd or project_id/],
    [{ isolation: "worktree", cwd: allowedRoot, checkout_branch: "a", new_branch: "b" }, /does not combine/],
    [{ isolation: "local", cwd: outsideRoot }, /outside allowedRoots/],
  ];
  for (const [args, message] of cases) {
    const res = await call(paseo, "paseo_create_workspace", args);
    assert.ok(res.isError, JSON.stringify(args));
    assert.match(res.text, message);
  }
  assert.equal(paseo.calls.create.length, 0);
});

test("paseo_archive_workspace archives an active workspace and reports unknown ids", async () => {
  const paseo = fakePaseo({ workspaces: { wks_a: workspace("wks_a") } });
  assert.deepEqual(data(await call(paseo, "paseo_archive_workspace", { workspace_id: "wks_a" })), {
    id: "wks_a",
    archivedAt: "2026-12-09T11:00:00Z",
  });
  assert.deepEqual(paseo.calls.archive, ["wks_a"]);
  const again = await call(paseo, "paseo_archive_workspace", { workspace_id: "wks_a" });
  assert.ok(again.isError);
  assert.match(again.text, /No active workspace with id "wks_a"/);
});

test("write workspace tools refuse in read-only mode", async () => {
  const paseo = fakePaseo({ workspaces: { wks_a: workspace("wks_a") } });
  const client = await connect(paseo, { cfg: { ...config, readOnly: true } });
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  await client.close();
  assert.ok(!names.includes("paseo_create_workspace"));
  assert.ok(!names.includes("paseo_archive_workspace"));
});

test("paseo_create_agent with workspace_id starts the agent inside that workspace", async () => {
  const paseo = fakePaseo({ workspaces: { wks_a: workspace("wks_a") } });
  const result = data(await call(paseo, "paseo_create_agent", { workspace_id: "wks_a", prompt: "hi", labels: { origin_ref: "t-1" } }));
  assert.equal(paseo.calls.agentCreate.length, 0);
  const [{ workspaceId, options }] = paseo.calls.workspaceAgentCreate;
  assert.equal(workspaceId, "wks_a");
  assert.equal(options.prompt, "hi");
  assert.equal(options.cwd, undefined);
  assert.equal(options.worktree, undefined);
  assert.equal(options.labels.origin, "hermes");
  assert.equal(options.labels.origin_ref, "t-1");
  assert.equal(result.id, "agent-in-wks_a");
  assert.equal(result.workspace_id, "wks_a");
  assert.equal(result.cwd, allowedRoot);
});

test("paseo_create_agent without workspace_id keeps the cwd path", async () => {
  const paseo = fakePaseo();
  const result = data(await call(paseo, "paseo_create_agent", { cwd: allowedRoot, prompt: "hi" }));
  assert.equal(paseo.calls.agentCreate[0].cwd, allowedRoot);
  assert.equal(paseo.calls.workspaceAgentCreate.length, 0);
  assert.equal(result.workspace_id, undefined);
});

test("paseo_create_agent validates workspace_id against cwd, worktree_branch, unknown ids and allowedRoots", async () => {
  const paseo = fakePaseo({
    workspaces: {
      wks_out: workspace("wks_out", { workspaceDirectory: outsideRoot, projectRootPath: outsideRoot }),
      // A Paseo worktree lives elsewhere; its source checkout is what allowedRoots governs.
      wks_wt: workspace("wks_wt", { workspaceKind: "worktree", workspaceDirectory: outsideRoot, projectRootPath: allowedRoot }),
    },
  });
  const cases = [
    [{ prompt: "hi" }, /either cwd or workspace_id/],
    [{ prompt: "hi", cwd: allowedRoot, workspace_id: "wks_wt" }, /either cwd or workspace_id/],
    [{ prompt: "hi", workspace_id: "wks_wt", worktree_branch: "b" }, /does not combine with workspace_id/],
    [{ prompt: "hi", workspace_id: "wks_none" }, /No active workspace with id "wks_none"/],
    [{ prompt: "hi", workspace_id: "wks_out" }, /outside allowedRoots/],
  ];
  for (const [args, message] of cases) {
    const res = await call(paseo, "paseo_create_agent", args);
    assert.ok(res.isError, JSON.stringify(args));
    assert.match(res.text, message);
  }
  assert.equal(paseo.calls.workspaceAgentCreate.length, 0);
  data(await call(paseo, "paseo_create_agent", { prompt: "hi", workspace_id: "wks_wt" }));
  assert.equal(paseo.calls.workspaceAgentCreate[0].workspaceId, "wks_wt");
});

test("paseo_archive_workspace refuses a workspace outside allowedRoots", async () => {
  const paseo = fakePaseo({
    workspaces: {
      wks_out: workspace("wks_out", { workspaceDirectory: outsideRoot, projectRootPath: outsideRoot }),
      // A Paseo worktree lives elsewhere; its source checkout is what allowedRoots governs.
      wks_wt: workspace("wks_wt", { workspaceKind: "worktree", workspaceDirectory: outsideRoot, projectRootPath: allowedRoot }),
    },
  });
  const outside = await call(paseo, "paseo_archive_workspace", { workspace_id: "wks_out" });
  assert.ok(outside.isError);
  assert.match(outside.text, /outside allowedRoots/);
  assert.deepEqual(paseo.calls.archive, []);
  data(await call(paseo, "paseo_archive_workspace", { workspace_id: "wks_wt" }));
  assert.deepEqual(paseo.calls.archive, ["wks_wt"]);
});

test("paseo_create_workspace checks the root of a project_id given together with cwd", async () => {
  const paseo = fakePaseo({ projects: [project("prj-app", allowedRoot), project("prj-out", outsideRoot)] });
  for (const isolation of ["local", "worktree"]) {
    const outside = await call(paseo, "paseo_create_workspace", { isolation, cwd: allowedRoot, project_id: "prj-out" });
    assert.ok(outside.isError, isolation);
    assert.match(outside.text, /outside allowedRoots/);
    const unknown = await call(paseo, "paseo_create_workspace", { isolation, cwd: allowedRoot, project_id: "prj-none" });
    assert.match(unknown.text, /No project with id "prj-none"/);
  }
  assert.equal(paseo.calls.create.length, 0);
  data(await call(paseo, "paseo_create_workspace", { isolation: "local", cwd: allowedRoot, project_id: "prj-app" }));
  assert.deepEqual(paseo.calls.create[0].source, { kind: "directory", path: allowedRoot, projectId: "prj-app" });
});
