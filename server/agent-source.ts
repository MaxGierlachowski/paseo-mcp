/**
 * Events from the daemon's agent push updates, in both modes. It subscribes to the agent list once,
 * learns the current state without publishing, then turns every changed snapshot into events by
 * comparing it with the hub's state. After a lost connection it lists again; the comparison reports
 * what changed in between, so nothing is silently skipped.
 */
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { BackgroundTracker } from "./background.js";
import { isLimitError, type AgentState, type EventHub, type EventInput, type PermissionAction, type PermissionInfo } from "./events.js";

const RESYNC_CHECK_MS = 5_000;
/** How often agents with background tasks are looked at again, so a task that goes stale stops counting. */
const BACKGROUND_CHECK_MS = 60_000;

/** The answers a permission request offers, without styling hints. */
export function permissionActions(actions: readonly { id: string; label: string; behavior: "allow" | "deny" }[] | undefined): PermissionAction[] | undefined {
  return actions?.length ? actions.map(({ id, label, behavior }) => ({ id, label, behavior })) : undefined;
}

function permissions(a: PaseoAgent): PermissionInfo[] {
  return (a.pendingPermissions ?? []).map((p) => ({
    requestId: p.id,
    name: p.name ?? null,
    title: p.title ?? null,
    kind: p.kind ?? null,
    ...(p.description ? { description: p.description } : {}),
    ...(permissionActions(p.actions) ? { actions: permissionActions(p.actions) } : {}),
  }));
}

function base(a: PaseoAgent) {
  return {
    agentId: a.id,
    title: a.title ?? null,
    status: a.status,
    labels: a.labels ?? {},
    cwd: a.cwd ?? null,
    provider: a.provider ?? null,
    requiresAttention: a.requiresAttention ?? false,
    attentionReason: a.attentionReason ?? null,
  };
}

/** The state an agent snapshot implies. */
export function stateOf(a: PaseoAgent): Partial<AgentState> & { agentId: string } {
  return {
    ...base(a),
    inTurn: a.status === "running",
    pendingPermissions: permissions(a),
    // Only ever set here; a snapshot without them does not undo a reported archive/close (the hub
    // clears both when a new turn starts).
    archived: a.archivedAt ? true : undefined,
    closed: a.status === "closed" ? true : undefined,
  };
}

/** Events that lead from the hub's state of an agent to this snapshot. `known`: the agent was seen before. */
/** A snapshot taken before the last hook report on the agent says nothing new. */
export function isStale(prev: AgentState | undefined, a: PaseoAgent): boolean {
  if (!prev?.lastHookAt || !a.updatedAt) return false;
  return Date.parse(a.updatedAt) < Date.parse(prev.lastHookAt);
}

export function diff(prev: AgentState | undefined, a: PaseoAgent): EventInput[] {
  if (isStale(prev, a)) return [];
  const b = { ...base(a), source: "client" as const };
  const out: EventInput[] = [];
  const running = a.status === "running";
  if (!prev) out.push({ ...b, type: "agent.created" });
  if (running && !prev?.inTurn) out.push({ ...b, type: "agent.turn_started", requiresAttention: false, attentionReason: null });
  const nowPending = permissions(a);
  const before = prev?.pendingPermissions ?? [];
  for (const p of nowPending) {
    // A pending permission always waits on someone, even when the snapshot's attention flag lags behind.
    if (!before.some((q) => q.requestId === p.requestId)) {
      out.push({ ...b, type: "agent.permission_requested", permission: p, requiresAttention: true, attentionReason: "permission" });
    }
  }
  for (const p of before) {
    if (!nowPending.some((q) => q.requestId === p.requestId)) out.push({ ...b, type: "agent.permission_resolved", permission: p, resolution: null });
  }
  if (prev?.inTurn && (a.status === "idle" || a.status === "error" || a.status === "closed")) {
    const error = a.status === "error" ? (a.lastError ?? null) : null;
    out.push({
      ...b,
      type: "agent.turn_ended",
      outcome: a.status === "error" ? (isLimitError(error) ? "limit" : "error") : "finished",
      error,
    });
  }
  if (a.archivedAt && !prev?.archived) out.push({ ...b, type: "agent.archived" });
  if (a.status === "closed" && !prev?.closed) out.push({ ...b, type: "agent.closed" });
  return out;
}

/** The last assistant message of an agent, for the opt-in preview on turn_ended. */
export async function fetchPreview(api: PaseoApi, agentId: string): Promise<string | null> {
  const page = await api.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 10, projection: "projected" });
  for (let i = page.entries.length - 1; i >= 0; i--) {
    const item = page.entries[i].item;
    if (item.type === "assistant_message" && item.text.trim()) return item.text;
  }
  return null;
}

export interface ClientSourceOptions {
  hub: EventHub;
  paseo(): Promise<PaseoApi>;
  /** Called after a turn_ended to fetch a preview of the last agent message (opt-in). */
  preview?(api: PaseoApi, agentId: string): Promise<string | null>;
  /** Background tasks per agent; a changed count becomes an agent.background_changed event. */
  background?: BackgroundTracker;
  log?(message: string): void;
}

export class ClientEventSource {
  private api: PaseoApi | null = null;
  private unsubscribe: (() => void) | null = null;
  private release: (() => Promise<void>) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;
  private stopBackground: (() => void) | null = null;
  /** The newest snapshot per agent, to re-read background tasks when only they changed. */
  private readonly snapshots = new Map<string, PaseoAgent>();
  private syncing: Promise<void> | null = null;
  private stopped = false;
  private connected = false;

  constructor(private readonly opts: ClientSourceOptions) {}

  start(): void {
    void this.sync();
    this.timer = setInterval(() => void this.check(), RESYNC_CHECK_MS);
    this.timer.unref?.();
    const background = this.opts.background;
    if (background) {
      this.stopBackground = background.onChange((agentId) => this.refreshBackground(agentId));
      this.backgroundTimer = setInterval(() => {
        for (const agentId of background.activeAgentIds()) this.refreshBackground(agentId);
      }, BACKGROUND_CHECK_MS);
      this.backgroundTimer.unref?.();
    }
  }

  /** Lists again when the connection was lost or never made. */
  private async check(): Promise<void> {
    const state = (this.api as { getConnectionState?(): { status: string } } | null)?.getConnectionState?.();
    if (!this.connected || (state && state.status !== "connected")) {
      this.connected = false;
      await this.sync();
    }
  }

  private sync(): Promise<void> {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      try {
        const api = await this.opts.paseo();
        if (this.stopped) return;
        if (api !== this.api) {
          this.unsubscribe?.();
          this.api = api;
          this.unsubscribe = api.agents.subscribe((update) => this.onUpdate(update));
        }
        await this.release?.().catch(() => {});
        const first = this.opts.hub.allStates().length === 0;
        const result = await api.agents.list({ subscribe: {}, filter: { includeArchived: false }, page: { limit: 200 } });
        this.release = () => result.subscription.release();
        for (const { agent } of result.entries) {
          // The first list only teaches the state; later ones (after a reconnect) report changes.
          if (first) {
            this.snapshots.set(agent.id, agent);
            this.opts.hub.seed(stateOf(agent));
            this.enqueue(() => this.updateBackground(agent, false));
          } else this.apply(agent);
        }
        this.connected = true;
      } catch (e) {
        this.opts.log?.(`event source: ${e instanceof Error ? e.message : String(e)}; retrying`);
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing;
  }

  private queue: Promise<void> = Promise.resolve();

  private onUpdate(update: { kind: string; agent?: PaseoAgent; agentId?: string }): void {
    if (update.kind === "upsert" && update.agent) this.apply(update.agent);
    else if (update.kind === "remove" && update.agentId) {
      const agentId = update.agentId;
      this.snapshots.delete(agentId);
      this.opts.background?.forget(agentId);
      // Removes also come for internal helper agents never listed; only agents we know matter.
      if (!this.opts.hub.state(agentId)) return;
      this.enqueue(async () => {
        // Left the active list: archived, or gone for good.
        const agent = await this.lookup(agentId);
        if (!agent) this.opts.hub.publish({ type: "agent.closed", agentId, source: "client" });
        else if (agent.archivedAt) this.opts.hub.publish({ ...base(agent), type: "agent.archived", source: "client" });
      });
    }
  }

  private async lookup(agentId: string): Promise<PaseoAgent | null> {
    try {
      const handle = this.api!.agents.ref(agentId);
      return (await handle.refresh())?.agent ?? handle.current() ?? null;
    } catch {
      return null;
    }
  }

  /** Updates are handled one after another, so a slow preview fetch cannot reorder events. */
  private enqueue(work: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(work).catch((e) => this.opts.log?.(`event source: ${e instanceof Error ? e.message : String(e)}`));
    return this.queue;
  }

  apply(agent: PaseoAgent): Promise<void> {
    this.snapshots.set(agent.id, agent);
    return this.enqueue(async () => {
      const hub = this.opts.hub;
      const background = await this.readBackground(agent);
      const changed = (n: number | undefined) => background !== null && background.count !== (n ?? 0);
      const announce = () =>
        hub.publish({ ...base(agent), type: "agent.background_changed", backgroundTasks: background!.count, tasks: background!.tasks, source: "client" });
      // Before the other events, so a turn_ended already says what keeps running.
      const known = hub.state(agent.id);
      if (known && !isStale(known, agent) && changed(known.backgroundTasks)) announce();
      for (const input of diff(hub.state(agent.id), agent)) {
        if (input.type === "agent.turn_ended" && hub.previewChars > 0 && this.api && this.opts.preview) {
          input.preview = (await this.opts.preview(this.api, agent.id).catch(() => null)) ?? undefined;
        }
        hub.publish(input);
        if (input.type === "agent.created" && changed(0)) announce();
      }
      if (!isStale(hub.state(agent.id), agent)) hub.seed(stateOf(agent));
    });
  }

  private async readBackground(agent: PaseoAgent) {
    return this.opts.background ? this.opts.background.read(agent).catch(() => null) : null;
  }

  /** Re-reads an agent's background tasks after a daemon event or for the stale check. */
  private refreshBackground(agentId: string): void {
    const agent = this.snapshots.get(agentId);
    if (agent) void this.enqueue(() => this.updateBackground(agent, true));
  }

  /** Publishes agent.background_changed when the count differs from the hub's (or only learns it). */
  private async updateBackground(agent: PaseoAgent, publish: boolean): Promise<void> {
    const hub = this.opts.hub;
    const background = await this.readBackground(agent);
    const prev = hub.state(agent.id);
    if (!background || !prev || background.count === prev.backgroundTasks) return;
    if (publish) {
      hub.publish({ ...base(agent), type: "agent.background_changed", backgroundTasks: background.count, tasks: background.tasks, source: "client" });
    } else {
      hub.seed({ agentId: agent.id, backgroundTasks: background.count });
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.backgroundTimer) clearInterval(this.backgroundTimer);
    this.stopBackground?.();
    this.opts.background?.stop();
    this.unsubscribe?.();
    void this.release?.().catch(() => {});
  }
}
