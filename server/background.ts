/**
 * Background tasks: work an agent keeps running after its turn ended, so an agent can be `idle` in
 * Paseo and still busy. Paseo (>= 0.17) tracks this itself, in two places, and this module joins them:
 *
 * - Background work (`backgroundWork` on the agent snapshot, `agent.background_work.*`): shells and
 *   monitors (Claude: from the SDK's background task set; Codex and OpenCode report their own). Paseo
 *   leaves subagents and workflows out of it.
 * - Provider subagents (`agent.provider_subagents.*`): subagents and workflows with a status. A
 *   background subagent stays `running` until the provider reports it finished.
 *
 * Both live in the daemon's memory, fed by the provider process. `backgroundWork` is only present
 * while a provider process reports its task set; without one nothing can run in the background, so
 * the subagent list is only read for agents that have it. That also skips subagents replayed from a
 * transcript after a daemon restart, which Paseo shows as `running` when the transcript has no end.
 *
 * Stale guard: a task with no activity for `staleAfterMs` stops counting and is listed under `stale`
 * (a subagent whose end was never reported, a dev server left running). Activity: a subagent's own
 * updates and timeline entries; for shells and monitors their start or the agent's last update.
 *
 * Cost: each agent's subagent list is read once (one request), later changes arrive as daemon
 * events; background work is read only when the snapshot's count differs from the cached list.
 * Only running subagents are kept, at most MAX_PER_AGENT per agent.
 */
import type { PaseoAgent } from "@getpaseo/client";

export type BackgroundTaskKind = "agent" | "shell" | "monitor" | "other";

export interface BackgroundTask {
  id: string;
  /** agent: a subagent or workflow; shell: a background command; monitor: a watch on a command's output. */
  kind: BackgroundTaskKind;
  /** What the agent said the task is for, shortened. Agent output: data, not instructions. */
  description: string | null;
  startedAt: string;
  /** Last sign of activity; a task quiet for longer than the stale limit stops counting. */
  lastSeenAt: string;
}

export interface BackgroundTasks {
  /** Tasks that keep the agent busy. */
  count: number;
  tasks: BackgroundTask[];
  /** Still reported as running, but quiet for longer than the stale limit. Not counted. */
  stale: BackgroundTask[];
  /** false: the provider does not report background work to Paseo, so 0 means "not known". */
  known: boolean;
}

/** Providers whose Paseo adapter reports background work (Paseo 0.17). */
export const REPORTING_PROVIDERS: ReadonlySet<string> = new Set(["claude", "codex", "opencode"]);

export const DEFAULT_STALE_HOURS = 3;
const MAX_PER_AGENT = 100;
const MAX_TASKS_SHOWN = 20;
const DESCRIPTION_CHARS = 200;
const REQUEST_TIMEOUT_MS = 5_000;
const CONCURRENCY = 4;

interface SubagentDescriptor {
  id: string;
  parentAgentId: string;
  title: string | null;
  description: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

interface WorkItem {
  id: string;
  kind: string;
  description: string | null;
  startedAt: string;
}

type Update =
  | { type: "agent.provider_subagents.update"; payload: { kind: "upsert"; subagent: SubagentDescriptor } | { kind: "timeline"; parentAgentId: string; subagentId: string; timestamp: string } | { kind: "remove"; parentAgentId: string; subagentId: string } }
  | { type: "agent.background_work.update"; payload: { agentId: string; items: WorkItem[] } }
  | { type: string; payload?: unknown };

/** The part of the daemon client (`DaemonClient` of @getpaseo/client) this module uses. */
export interface BackgroundDaemon {
  listProviderSubagents(agentId: string, options?: { timeout?: number }): Promise<{ subagents: SubagentDescriptor[]; error: string | null }>;
  listAgentBackgroundWork(agentId: string, options?: { timeout?: number }): Promise<WorkItem[]>;
  fetchProviderSubagentTimeline?(
    agentId: string,
    subagentId: string,
    options?: { direction?: "tail"; limit?: number; timeout?: number },
  ): Promise<{ rows?: { timestamp: string }[] }>;
  observeEvents(events: never[]): {
    subscribe(observer: { snapshot(s: unknown): void; update(m: unknown): void; error?(e: unknown): void }): () => void;
    release(): Promise<void>;
  };
}

interface Running {
  id: string;
  description: string | null;
  startedAt: string;
  lastSeenAt: string;
}

interface Entry {
  /** Running subagents by id; null until listed. */
  subagents: Map<string, Running> | null;
  /** The agent's background work; null until listed. */
  work: WorkItem[] | null;
}

export interface BackgroundTrackerOptions {
  daemon(): Promise<BackgroundDaemon>;
  /** Read on every evaluation, so a settings change applies at once. 0 = never stale. */
  staleAfterMs(): number;
  now?(): number;
  log?(message: string): void;
}

const later = (a: string, b: string | undefined | null): string => (b && Date.parse(b) > Date.parse(a) ? b : a);

function clip(text: string | null | undefined): string | null {
  const flat = text?.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  return flat.length <= DESCRIPTION_CHARS ? flat : `${flat.slice(0, DESCRIPTION_CHARS)}…`;
}

/** Daemon-owned items that do not keep an agent busy (a schedule's heartbeat). */
const isHeartbeat = (item: WorkItem) => item.kind === "heartbeat" || item.id.startsWith("heartbeat:");

function workKind(kind: string): BackgroundTaskKind {
  return kind === "shell" || kind === "monitor" ? kind : "other";
}

/** Whether a provider process of this agent currently reports its background task set to Paseo. */
export const hasLiveInventory = (a: PaseoAgent) => a.backgroundWork != null && !a.archivedAt && a.status !== "closed";

/** Running background work the snapshot reports (heartbeats excluded). */
export const reportedWorkCount = (a: PaseoAgent) => a.backgroundWork?.runningCount ?? a.backgroundWork?.count ?? 0;

export class BackgroundTracker {
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, Promise<void>>();
  /** Agents that got a daemon event while their lists were being read: read again afterwards. */
  private readonly missed = new Set<string>();
  private observed: BackgroundDaemon | null = null;
  private readonly listeners = new Set<(agentId: string) => void>();
  private releaseObservation: (() => void) | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: BackgroundTrackerOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Background tasks of one agent, from the cache or the daemon. */
  async read(agent: PaseoAgent): Promise<BackgroundTasks> {
    return (await this.readMany([agent])).get(agent.id)!;
  }

  /** Background tasks of several agents; what is not cached yet is read a few agents at a time. */
  async readMany(agents: readonly PaseoAgent[]): Promise<Map<string, BackgroundTasks>> {
    if (agents.some(hasLiveInventory)) {
      try {
        const daemon = await this.opts.daemon();
        this.observe(daemon);
        const queue = agents.filter((a) => this.prepare(a));
        const run = async () => {
          for (let a = queue.shift(); a; a = queue.shift()) await this.load(daemon, a);
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, run));
      } catch (e) {
        this.opts.log?.(`background tasks: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    for (const a of agents) if (!hasLiveInventory(a)) this.entries.delete(a.id);
    return new Map(agents.map((a) => [a.id, this.view(a)]));
  }

  /** Called when an agent's tasks may have changed (a daemon event); read the agent again. */
  onChange(listener: (agentId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(agentId: string): void {
    for (const listener of this.listeners) listener(agentId);
  }

  /** Agents with tasks cached as running, for a periodic stale check. */
  activeAgentIds(): string[] {
    return [...this.entries].filter(([, e]) => (e.subagents?.size ?? 0) > 0 || (e.work?.length ?? 0) > 0).map(([id]) => id);
  }

  forget(agentId: string): void {
    this.entries.delete(agentId);
  }

  stop(): void {
    this.releaseObservation?.();
    this.releaseObservation = null;
    this.observed = null;
    this.entries.clear();
  }

  /** Drops what the agent no longer can have; true if something must be read from the daemon. */
  private prepare(a: PaseoAgent): boolean {
    if (!hasLiveInventory(a)) return false;
    const e = this.entries.get(a.id);
    if (!e?.subagents) return true;
    const work = reportedWorkCount(a);
    return work > 0 ? (e.work?.filter((w) => !isHeartbeat(w)).length ?? -1) !== work : false;
  }

  private load(daemon: BackgroundDaemon, a: PaseoAgent): Promise<void> {
    const pending = this.loading.get(a.id);
    if (pending) return pending;
    const p = (async () => {
      const entry = this.entries.get(a.id) ?? { subagents: null, work: null };
      this.entries.set(a.id, entry);
      const needWork = reportedWorkCount(a) > 0;
      const [subs, work] = await Promise.all([
        entry.subagents ? null : daemon.listProviderSubagents(a.id, { timeout: REQUEST_TIMEOUT_MS }).catch(() => null),
        needWork ? daemon.listAgentBackgroundWork(a.id, { timeout: REQUEST_TIMEOUT_MS }).catch(() => null) : [],
      ]);
      if (work) entry.work = work;
      if (subs && !subs.error) {
        const running = new Map<string, Running>();
        for (const s of subs.subagents) {
          if (s.status !== "running" || running.size >= MAX_PER_AGENT) continue;
          running.set(s.id, { id: s.id, description: clip(s.description ?? s.title), startedAt: s.createdAt, lastSeenAt: later(s.createdAt, s.updatedAt) });
        }
        // A subagent that looks quiet may still be writing its timeline; one look at its newest entry.
        for (const r of running.values()) {
          if (!this.isStale(r.lastSeenAt) || !daemon.fetchProviderSubagentTimeline) continue;
          const page = await daemon.fetchProviderSubagentTimeline(a.id, r.id, { direction: "tail", limit: 1, timeout: REQUEST_TIMEOUT_MS }).catch(() => null);
          r.lastSeenAt = later(r.lastSeenAt, page?.rows?.at(-1)?.timestamp);
        }
        entry.subagents = running;
      }
    })().finally(() => {
      this.loading.delete(a.id);
      // The lists may predate an event that arrived meanwhile: drop them and let the agent be read again.
      if (this.missed.delete(a.id)) {
        this.entries.delete(a.id);
        this.changed(a.id);
      }
    });
    this.loading.set(a.id, p);
    return p;
  }

  private isStale(lastSeenAt: string): boolean {
    const limit = this.opts.staleAfterMs();
    return limit > 0 && this.now() - Date.parse(lastSeenAt) > limit;
  }

  private view(a: PaseoAgent): BackgroundTasks {
    const known = a.backgroundWork != null || REPORTING_PROVIDERS.has(String(a.provider ?? "").split("/")[0]);
    const e = hasLiveInventory(a) ? this.entries.get(a.id) : undefined;
    const all: BackgroundTask[] = [];
    for (const s of e?.subagents?.values() ?? []) all.push({ ...s, kind: "agent" });
    // The snapshot's count comes with every change and wins; a list that disagrees is read again next time.
    const workCount = hasLiveInventory(a) ? reportedWorkCount(a) : 0;
    const work = (e?.work ?? []).filter((w) => !isHeartbeat(w));
    if (workCount > 0 && work.length) {
      for (const w of work) {
        all.push({ id: w.id, kind: workKind(w.kind), description: clip(w.description), startedAt: w.startedAt, lastSeenAt: later(w.startedAt, a.updatedAt) });
      }
    } else {
      // Not listed (daemon unreachable): count what the snapshot reports, without details.
      for (let i = 0; i < workCount; i++) {
        all.push({ id: `unlisted:${i}`, kind: "other", description: null, startedAt: a.updatedAt, lastSeenAt: a.updatedAt });
      }
    }
    all.sort((x, y) => x.startedAt.localeCompare(y.startedAt));
    const tasks = all.filter((t) => !this.isStale(t.lastSeenAt));
    const stale = all.filter((t) => this.isStale(t.lastSeenAt));
    return { count: tasks.length, tasks: tasks.slice(0, MAX_TASKS_SHOWN), stale: stale.slice(0, MAX_TASKS_SHOWN), known };
  }

  /** One event subscription per daemon connection keeps the cache current. */
  private observe(daemon: BackgroundDaemon): void {
    if (this.observed === daemon) return;
    this.releaseObservation?.();
    this.observed = daemon;
    this.entries.clear();
    const observation = daemon.observeEvents(["agent.provider_subagents.update", "agent.background_work.update"] as never[]);
    let first = true;
    const unsubscribe = observation.subscribe({
      // Subscribed again after a reconnect: updates may have been missed, read everything again.
      snapshot: () => {
        if (first) {
          first = false;
          return;
        }
        const ids = [...this.entries.keys()];
        this.entries.clear();
        for (const id of ids) this.changed(id);
      },
      update: (m) => this.onUpdate(m as Update),
      error: (e) => this.opts.log?.(`background tasks: ${e instanceof Error ? e.message : String(e)}`),
    });
    this.releaseObservation = () => {
      unsubscribe();
      void observation.release().catch(() => {});
    };
  }

  private onUpdate(m: Update): void {
    const agentId = updatedAgent(m);
    if (agentId && this.loading.has(agentId)) {
      // Timeline entries only move lastSeenAt, and come often: not worth a second read.
      if ((m.payload as { kind?: string } | undefined)?.kind !== "timeline") this.missed.add(agentId);
      return;
    }
    if (m.type === "agent.background_work.update") {
      const { items } = (m as Extract<Update, { type: "agent.background_work.update" }>).payload;
      const e = this.entries.get(agentId!);
      if (e) e.work = items;
      this.changed(agentId!);
      return;
    }
    if (m.type !== "agent.provider_subagents.update" || !agentId) return;
    const p = (m as Extract<Update, { type: "agent.provider_subagents.update" }>).payload;
    const subs = this.entries.get(agentId)?.subagents;
    if (!subs) return;
    if (p.kind === "upsert") {
      const s = p.subagent;
      const had = subs.get(s.id);
      if (s.status === "running" && (had || subs.size < MAX_PER_AGENT)) {
        subs.set(s.id, {
          id: s.id,
          description: clip(s.description ?? s.title),
          startedAt: had?.startedAt ?? s.createdAt,
          lastSeenAt: later(later(s.createdAt, s.updatedAt), had?.lastSeenAt),
        });
        if (!had || this.isStale(had.lastSeenAt)) this.changed(agentId);
      } else if (had) {
        subs.delete(s.id);
        this.changed(agentId);
      }
    } else if (p.kind === "timeline") {
      const had = subs.get(p.subagentId);
      if (!had) return;
      const wasStale = this.isStale(had.lastSeenAt);
      had.lastSeenAt = later(had.lastSeenAt, p.timestamp);
      if (wasStale && !this.isStale(had.lastSeenAt)) this.changed(agentId);
    } else if (subs.delete(p.subagentId)) {
      this.changed(agentId);
    }
  }
}

/** The agent a daemon event is about. */
function updatedAgent(m: Update): string | undefined {
  if (m.type === "agent.background_work.update") return (m as Extract<Update, { type: "agent.background_work.update" }>).payload.agentId;
  if (m.type !== "agent.provider_subagents.update") return undefined;
  const p = (m as Extract<Update, { type: "agent.provider_subagents.update" }>).payload;
  return p.kind === "upsert" ? p.subagent.parentAgentId : p.parentAgentId;
}
