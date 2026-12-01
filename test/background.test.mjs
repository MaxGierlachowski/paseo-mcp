// Background tasks: the tracker over a fake daemon, the events it leads to, and the tool output.
// Run after `npm run build`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BackgroundTracker } from "../dist/background.js";
import { ClientEventSource } from "../dist/agent-source.js";
import { EventHub } from "../dist/events.js";
import { summarize } from "../dist/tools.js";
import { backgroundStaleMs } from "../dist/config.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const HOUR = 3_600_000;

const agent = (over = {}) => ({
  id: "a1", title: "parent", status: "idle", provider: "claude", labels: {}, pendingPermissions: [],
  updatedAt: ago(10), backgroundWork: { count: 0 }, ...over,
});
const sub = (id, over = {}) => ({
  id, parentAgentId: "a1", title: "Explore", description: `task ${id}`, status: "running",
  createdAt: ago(30), updatedAt: ago(1), ...over,
});

/** A daemon client with canned lists that counts its calls and lets the test push events. */
function fakeDaemon({ subagents = {}, work = {}, timeline = {}, fail = false } = {}) {
  const calls = { subagents: 0, work: 0, timeline: 0, observe: 0 };
  let observer = null;
  return {
    calls,
    subagents,
    work,
    emit: (message) => observer?.update(message),
    reconnect: () => observer?.snapshot({}),
    async listProviderSubagents(id) {
      calls.subagents++;
      if (fail) throw new Error("down");
      return { subagents: subagents[id] ?? [], error: null };
    },
    async listAgentBackgroundWork(id) {
      calls.work++;
      if (fail) throw new Error("down");
      return work[id] ?? [];
    },
    async fetchProviderSubagentTimeline(_id, subagentId) {
      calls.timeline++;
      return { rows: timeline[subagentId] ? [{ timestamp: timeline[subagentId] }] : [] };
    },
    observeEvents() {
      calls.observe++;
      return {
        subscribe(o) {
          observer = o;
          o.snapshot({});
          return () => { observer = null; };
        },
        async release() {},
      };
    },
  };
}

const tracker = (daemon, staleHours = 3) =>
  new BackgroundTracker({ daemon: async () => daemon, staleAfterMs: () => staleHours * HOUR, now: () => NOW });

test("no provider process reporting background work: nothing to count, no daemon calls", async () => {
  const d = fakeDaemon({ subagents: { a1: [sub("s1")] } });
  const t = tracker(d);
  const r = await t.read(agent({ backgroundWork: undefined }));
  assert.deepEqual(r, { count: 0, tasks: [], stale: [], known: true });
  assert.equal(d.calls.subagents, 0, "a dormant agent is not loaded in the daemon just to ask");
  // A provider without a background inventory: unknown, not "none".
  assert.equal((await t.read(agent({ provider: "some-acp", backgroundWork: undefined }))).known, false);
  // Archived or closed agents have nothing running.
  assert.equal((await t.read(agent({ status: "closed", backgroundWork: { count: 1 } }))).count, 0);
  assert.equal(d.calls.subagents, 0);
});

test("running subagents plus shells and monitors; heartbeats and finished subagents do not count", async () => {
  const d = fakeDaemon({
    subagents: { a1: [sub("s1"), sub("s2", { status: "completed" }), sub("s3", { description: null, title: "Workflow" })] },
    work: {
      a1: [
        { id: "b1", kind: "shell", description: "dev server", startedAt: ago(5) },
        { id: "b2", kind: "monitor", description: "x".repeat(500), startedAt: ago(4) },
        { id: "heartbeat:h1", kind: "heartbeat", description: "nightly", startedAt: ago(600) },
      ],
    },
  });
  const r = await tracker(d).read(agent({ backgroundWork: { count: 3, runningCount: 2 } }));
  assert.equal(r.count, 4);
  assert.deepEqual(r.tasks.map((t) => [t.id, t.kind]), [["s1", "agent"], ["s3", "agent"], ["b1", "shell"], ["b2", "monitor"]]);
  assert.equal(r.tasks[1].description, "Workflow", "title when there is no description");
  assert.equal(r.tasks[3].description.length, 201, "descriptions are clipped");
  assert.equal(r.tasks[0].lastSeenAt, ago(1));
  assert.equal(r.tasks[2].lastSeenAt, ago(5), "a shell's start or the agent's last update, whichever is later");
  assert.deepEqual(r.stale, []);
});

test("lists are read once; daemon events keep them current and report changes", async () => {
  const d = fakeDaemon({ subagents: { a1: [sub("s1"), sub("s2")] } });
  const t = tracker(d);
  const changed = [];
  t.onChange((id) => changed.push(id));
  const a = agent();
  assert.equal((await t.read(a)).count, 2);
  assert.equal((await t.read(a)).count, 2);
  assert.equal(d.calls.subagents, 1, "cached");
  assert.equal(d.calls.work, 0, "no work list while the snapshot reports none");
  assert.equal(d.calls.observe, 1);

  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("s1", { status: "completed" }) } });
  assert.deepEqual(changed, ["a1"]);
  assert.equal((await t.read(a)).count, 1);

  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("s4") } });
  assert.equal((await t.read(a)).count, 2, "a new background subagent counts at once");

  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "remove", parentAgentId: "a1", subagentId: "s2" } });
  assert.equal((await t.read(a)).count, 1);

  // Background work: the update carries the whole list; the snapshot's count follows.
  d.emit({ type: "agent.background_work.update", payload: { agentId: "a1", items: [{ id: "b1", kind: "shell", description: null, startedAt: ago(1) }] } });
  assert.equal((await t.read(agent({ backgroundWork: { count: 1 } }))).count, 2);
  assert.equal(d.calls.work, 0, "the pushed list matches the snapshot's count, no read needed");
  assert.equal(d.calls.subagents, 1);
  assert.ok(changed.length >= 4);

  // Other agents' events for agents never listed are only passed on.
  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("x", { parentAgentId: "other" }) } });
});

test("a snapshot count that disagrees with the cached work list reads it again", async () => {
  const d = fakeDaemon({ work: { a1: [{ id: "b1", kind: "shell", description: null, startedAt: ago(1) }] } });
  const t = tracker(d);
  assert.equal((await t.read(agent({ backgroundWork: { count: 1 } }))).count, 1);
  d.work.a1 = [...d.work.a1, { id: "b2", kind: "shell", description: null, startedAt: ago(0) }];
  assert.equal((await t.read(agent({ backgroundWork: { count: 2 } }))).count, 2);
  assert.equal(d.calls.work, 2);
  // The snapshot says nothing runs any more: that wins over the cached list.
  assert.equal((await t.read(agent({ backgroundWork: { count: 0 } }))).count, 0);
});

test("stale guard: a task quiet for longer than the limit stops counting until it shows activity", async () => {
  const d = fakeDaemon({
    subagents: { a1: [sub("old", { createdAt: ago(600), updatedAt: ago(500) }), sub("busy", { createdAt: ago(600), updatedAt: ago(400) })] },
    timeline: { busy: ago(2) },
  });
  const t = tracker(d, 3);
  const changed = [];
  t.onChange((id) => changed.push(id));
  const r = await t.read(agent());
  assert.equal(d.calls.timeline, 2, "a quiet-looking subagent gets one look at its newest timeline entry");
  assert.equal(r.count, 1);
  assert.deepEqual(r.tasks.map((x) => x.id), ["busy"]);
  assert.deepEqual(r.stale.map((x) => x.id), ["old"]);
  assert.equal(r.stale[0].lastSeenAt, ago(500));

  // Activity brings it back.
  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "timeline", parentAgentId: "a1", subagentId: "old", timestamp: ago(0), seq: 9, epoch: "e" } });
  assert.deepEqual(changed, ["a1"]);
  assert.equal((await t.read(agent())).count, 2);

  // 0 = never stale; a shell is judged by its start and the agent's last update.
  const never = tracker(fakeDaemon({ subagents: { a1: [sub("old", { updatedAt: ago(5000) })] } }), 0);
  assert.equal((await never.read(agent())).count, 1);
  const shells = tracker(fakeDaemon({ work: { a1: [{ id: "srv", kind: "shell", description: "server", startedAt: ago(900) }] } }), 3);
  assert.equal((await shells.read(agent({ updatedAt: ago(800), backgroundWork: { count: 1 } }))).count, 0);
  assert.equal((await shells.read(agent({ updatedAt: ago(10), backgroundWork: { count: 1 } }))).count, 1);
});

test("after a reconnect everything is read again and every known agent is reported", async () => {
  const d = fakeDaemon({ subagents: { a1: [sub("s1")] } });
  const t = tracker(d);
  const changed = [];
  t.onChange((id) => changed.push(id));
  await t.read(agent());
  d.reconnect();
  assert.deepEqual(changed, ["a1"]);
  await t.read(agent());
  assert.equal(d.calls.subagents, 2);
});

test("the provider process ended: its tasks are forgotten", async () => {
  const d = fakeDaemon({ subagents: { a1: [sub("s1")] } });
  const t = tracker(d);
  assert.equal((await t.read(agent())).count, 1);
  assert.deepEqual(t.activeAgentIds(), ["a1"]);
  assert.equal((await t.read(agent({ backgroundWork: undefined }))).count, 0);
  assert.deepEqual(t.activeAgentIds(), []);
});

test("daemon unreachable: the snapshot's work count still counts, without details", async () => {
  const t = tracker(fakeDaemon({ fail: true }));
  const r = await t.read(agent({ backgroundWork: { count: 2 } }));
  assert.equal(r.count, 2);
  assert.deepEqual(r.tasks.map((x) => x.kind), ["other", "other"]);
  const down = new BackgroundTracker({ daemon: async () => { throw new Error("no daemon"); }, staleAfterMs: () => 0, now: () => NOW });
  assert.equal((await down.read(agent({ backgroundWork: { count: 1 } }))).count, 1);
});

test("events: background_changed when the count changes, before the turn_ended it explains", async () => {
  const d = fakeDaemon({ subagents: { a1: [] } });
  const t = tracker(d);
  const hub = new EventHub({ epoch: "e" });
  const source = new ClientEventSource({ hub, paseo: async () => ({}), background: t });
  await source.apply(agent({ status: "running" }));
  const start = hub.cursor();

  // The agent starts a background subagent and its turn ends.
  d.subagents.a1 = [sub("s1")];
  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("s1") } });
  await source.apply(agent({ status: "idle", requiresAttention: true, attentionReason: "finished" }));
  let events = hub.since(start).events;
  assert.deepEqual(events.map((e) => e.type), ["agent.background_changed", "agent.turn_ended"]);
  assert.equal(events[0].backgroundTasks, 1);
  assert.deepEqual(events[0].tasks.map((x) => [x.id, x.kind]), [["s1", "agent"]]);
  assert.equal(events[0].summary, 'Agent "parent" has 1 background task running');
  assert.equal(events[1].summary, 'Agent "parent" finished its turn; 1 background task still running');
  assert.equal(events[1].backgroundTasks, 1);
  assert.equal(hub.state("a1").backgroundTasks, 1);

  // The subagent finishes while the agent stays idle: only the tracker sees it.
  const mid = hub.cursor();
  source.start();
  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("s1", { status: "completed" }) } });
  await new Promise((r) => setTimeout(r, 20));
  source.stop();
  events = hub.since(mid).events.filter((e) => e.agentId === "a1");
  assert.deepEqual(events.map((e) => [e.type, e.backgroundTasks]), [["agent.background_changed", 0]]);
  assert.equal(events[0].summary, 'Agent "parent" has no background tasks running anymore');
  assert.deepEqual(events[0].tasks, []);
});

test("events: a new agent's first count, and no event when nothing changed", async () => {
  const d = fakeDaemon({ work: { a2: [{ id: "b1", kind: "shell", description: null, startedAt: ago(1) }] } });
  const hub = new EventHub({ epoch: "e" });
  const source = new ClientEventSource({ hub, paseo: async () => ({}), background: tracker(d) });
  const a = agent({ id: "a2", backgroundWork: { count: 1 } });
  await source.apply(a);
  await source.apply(a);
  assert.deepEqual(hub.since(`e:0`).events.map((e) => [e.type, e.backgroundTasks]), [
    ["agent.created", 0],
    ["agent.background_changed", 1],
  ]);
  assert.equal(hub.publish({ type: "agent.background_changed", agentId: "a2", backgroundTasks: 1, source: "client" }), null, "same count: duplicate");
});

test("summaries carry backgroundTasks; stale only when not empty", () => {
  const s = summarize(agent(), { count: 1, tasks: [{ id: "s1", kind: "agent", description: null, startedAt: ago(1), lastSeenAt: ago(1) }], stale: [], known: true });
  assert.deepEqual(Object.keys(s.backgroundTasks), ["count", "tasks", "known"]);
  assert.equal(summarize(agent()).backgroundTasks, undefined, "no tracker, no field");
  const withStale = summarize(agent(), { count: 0, tasks: [], stale: [{ id: "x", kind: "shell", description: null, startedAt: ago(900), lastSeenAt: ago(900) }], known: true });
  assert.equal(withStale.backgroundTasks.stale.length, 1);
});

test("stale limit: env wins over config, default 3 hours", () => {
  const prev = process.env.PASEO_MCP_BACKGROUND_STALE_HOURS;
  try {
    delete process.env.PASEO_MCP_BACKGROUND_STALE_HOURS;
    assert.equal(backgroundStaleMs(), 3 * HOUR);
    assert.equal(backgroundStaleMs(5), 5 * HOUR);
    process.env.PASEO_MCP_BACKGROUND_STALE_HOURS = "0.5";
    assert.equal(backgroundStaleMs(5), HOUR / 2);
    process.env.PASEO_MCP_BACKGROUND_STALE_HOURS = "nope";
    assert.equal(backgroundStaleMs(5), 5 * HOUR);
  } finally {
    if (prev === undefined) delete process.env.PASEO_MCP_BACKGROUND_STALE_HOURS;
    else process.env.PASEO_MCP_BACKGROUND_STALE_HOURS = prev;
  }
});

test("an event that arrives while the lists are read leads to a second read", async () => {
  const d = fakeDaemon({ subagents: { a1: [sub("s1")] } });
  let release;
  const gate = new Promise((r) => { release = r; });
  const list = d.listProviderSubagents.bind(d);
  d.listProviderSubagents = async (id) => { const r = await list(id); await gate; return r; };
  const t = tracker(d);
  const changed = [];
  t.onChange((id) => changed.push(id));
  const first = t.read(agent());
  await new Promise((r) => setTimeout(r, 5));
  // s1 finishes while the (older) list is on its way; a timeline entry alone would not matter.
  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "timeline", parentAgentId: "a1", subagentId: "s1", timestamp: ago(0) } });
  d.emit({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("s1", { status: "completed" }) } });
  d.subagents.a1 = [sub("s1", { status: "completed" })];
  release();
  await first;
  assert.deepEqual(changed, ["a1"], "asked to read again");
  assert.equal((await t.read(agent())).count, 0);
  assert.equal(d.calls.subagents, 2);
});
