import { Cron } from "croner";
import { Clock, Effect } from "effect";
import type { AgentSchedule } from "../config/loadAgent.js";
import { runEffect } from "../effect/runEffect.js";
import { sameOwner, type OwnerScope } from "../owner/ownerScope.js";
import type { RunStoreService } from "../runstore/runStoreEffect.js";
import type { TimerRecord, TimerStore } from "../timers/timerStore.js";
import { TimerStoreService } from "../timers/timerStoreEffect.js";
import type { AgentService } from "./service.js";

export const DEFAULT_AGENT_SCHEDULE_TICK_INTERVAL_MS = 30_000;

export function agentScheduleTickIntervalMsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.STAGEFLOW_AGENT_SCHEDULE_TICK_INTERVAL_MS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_AGENT_SCHEDULE_TICK_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_AGENT_SCHEDULE_TICK_INTERVAL_MS;
  return parsed;
}

const REFRESH_RETRY_MS = 2 * 60_000;
const REFRESH_ATTEMPTS = 3;
type RefreshRetry = { scheduledFor: string; wake: Date; attempt: number };

type Candidate = { projectRoot: string; agentId: string; schedule: AgentSchedule };

function occurrence(schedule: AgentSchedule, now: Date, stored?: string) {
  const job = new Cron(schedule.cron, schedule.timezone !== undefined ? { timezone: schedule.timezone } : {});
  const following = job.nextRun(now);
  const saved = stored && Number.isFinite(Date.parse(stored)) ? new Date(stored) : null;
  // Keep an overdue occurrence for catch-up only if it still belongs to the current schedule.
  const due = saved && job.match(saved) && (!following || saved <= following) ? saved : following;
  // A catch-up refresh needs to cover the most recent missed time, even after days offline.
  if (schedule.refresh_artifact && due && due <= now) {
    const throughNow = new Date(Math.floor(now.getTime() / 1000) * 1000 + 1000);
    const latest = job.previousRuns(1, throughNow)[0];
    return { due: latest && latest > due && latest <= now ? latest : due, following };
  }
  return { due, following };
}

export type AgentScheduleFireEvent = Pick<Candidate, "projectRoot" | "agentId"> &
  ({ message: string } | { refreshArtifact: string; scheduledFor: string });

function scheduleEvent({ projectRoot, agentId, schedule }: Candidate, due: Date): AgentScheduleFireEvent {
  return schedule.refresh_artifact !== undefined
    ? { projectRoot, agentId, refreshArtifact: schedule.refresh_artifact, scheduledFor: due.toISOString() }
    : { projectRoot, agentId, message: schedule.message ?? "Scheduled check-in." };
}

type AgentSchedulePayload = { projectRoot: string; agentId: string };

export function agentScheduleTimerId(projectRoot: string, agentId: string): string {
  return `agent.schedule:${projectRoot}:${agentId}`;
}

export function agentScheduleReconcileTimerId(projectRoot: string): string {
  return `trigger.reconcile:agent_schedule:${projectRoot}`;
}

export type AgentScheduleSourceOptions = {
  service: AgentService;
  projectRoot: string;
  additionalProjects?: () => Promise<string[]>;
  /** `STAGEFLOW_AGENT_SCHEDULE_TICK_INTERVAL_MS`: how often schedules are re-read. `0` disables the source. */
  intervalMs?: number;
  /** Where the source keeps its timers. */
  timers: TimerStore;
  owner: OwnerScope;
  /** Wake the timer driver after `start` writes the first reconcile timer. */
  poke?: () => void;
  now?: () => Date;
  logError?: (message: string) => void;
};

/**
 * Runs agent schedules on durable timers: a recurring reconcile timer re-reads
 * the schedules and keeps one `agent.schedule:<projectRoot>:<agentId>` timer per
 * enabled schedule, at the next run stored through `service.schedules`.
 */
export class AgentScheduleSource {
  private readonly service: AgentService;
  private readonly projectRoot: string;
  private readonly additionalProjects: AgentScheduleSourceOptions["additionalProjects"];
  private readonly intervalMs: number;
  private readonly nowOverride: (() => Date) | undefined;
  private readonly now: () => Date;
  private readonly logError: (message: string) => void;
  private readonly timers: TimerStore;
  private readonly owner: OwnerScope;
  private readonly poke: () => void;
  private onFire: ((event: AgentScheduleFireEvent) => Promise<void>) | undefined;
  /** Timer ids this process has set, so an agent whose schedule went away gets cancelled. */
  private readonly known = new Set<string>();
  /** Agents with a scheduled action still in flight. */
  private readonly running = new Map<string, "refresh" | "turn">();

  private readonly retries = new Map<string, RefreshRetry>();

  constructor(options: AgentScheduleSourceOptions) {
    this.timers = options.timers;
    this.owner = options.owner;
    this.poke = options.poke ?? (() => {});
    this.service = options.service;
    this.projectRoot = options.projectRoot;
    this.additionalProjects = options.additionalProjects;
    this.intervalMs = options.intervalMs ?? DEFAULT_AGENT_SCHEDULE_TICK_INTERVAL_MS;
    this.nowOverride = options.now;
    this.now = options.now ?? (() => new Date());
    this.logError =
      options.logError ??
      ((message: string) => {
        console.error(message);
      });
  }

  private get nowEffect(): Effect.Effect<Date> {
    const override = this.nowOverride;
    return override !== undefined
      ? Effect.sync(override)
      : Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms)));
  }

  private async projects(): Promise<Set<string>> {
    return new Set([this.projectRoot, ...(await this.additionalProjects?.() ?? [])]);
  }

  private async candidates(root?: string): Promise<Candidate[]> {
    const projects = await this.projects();
    const candidates: Candidate[] = [];
    for (const projectRoot of projects) {
      if (root !== undefined && root !== projectRoot) continue;
      try {
        for (const agent of await this.service.scheduledAgents(projectRoot)) {
          candidates.push({ projectRoot, ...agent });
        }
      } catch (error) {
        this.logError(`agent schedule scan failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return candidates;
  }

  private async timing({ projectRoot, agentId, schedule }: Candidate, now: Date) {
    const stored = await this.service.schedules.nextRun(projectRoot, agentId);
    try {
      const { due, following } = occurrence(schedule, now, stored);
      const key = agentScheduleTimerId(projectRoot, agentId);
      const retry = this.retries.get(key);
      if (retry && schedule.refresh_artifact && retry.scheduledFor === due?.toISOString() && stored === retry.scheduledFor) {
        return { due, following, stored, wake: retry.wake, attempt: retry.attempt };
      }
      this.retries.delete(key);
      return { due, following, stored, wake: due, attempt: 1 };
    } catch (error) {
      this.logError(`invalid schedule for agent "${agentId}": ${error instanceof Error ? error.message : String(error)}`);
      return { due: null, following: null, stored, wake: null, attempt: 1 };
    }
  }

  private get reconcileTimerId(): string {
    return agentScheduleReconcileTimerId(this.projectRoot);
  }

  async start(onFire: (event: AgentScheduleFireEvent) => Promise<void>): Promise<void> {
    this.onFire = onFire;
    if (this.intervalMs <= 0) {
      await this.timers.cancel(this.owner, this.reconcileTimerId);
      for (const candidate of await this.candidates()) {
        await this.timers.cancel(this.owner, agentScheduleTimerId(candidate.projectRoot, candidate.agentId));
      }
      return;
    }
    await this.timers.set(this.reconcileTimer(await runEffect(this.nowEffect)));
    this.poke();
  }

  async stop(): Promise<void> {
    this.onFire = undefined;
    this.known.clear();
    this.retries.clear();
  }

  private reconcileTimer(dueAt: Date): TimerRecord {
    return {
      owner: this.owner,
      timerId: this.reconcileTimerId,
      kind: "trigger.reconcile",
      dueAt: dueAt.toISOString(),
      payload: { source: "agent_schedule", projectRoot: this.projectRoot },
    };
  }

  private agentTimer({ projectRoot, agentId }: Candidate, dueAt: Date): TimerRecord {
    const payload: AgentSchedulePayload = { projectRoot, agentId };
    return {
      owner: this.owner,
      timerId: agentScheduleTimerId(projectRoot, agentId),
      kind: "agent.schedule",
      dueAt: dueAt.toISOString(),
      payload,
    };
  }

  /**
   * `trigger.reconcile` handler for agent schedules: re-arm itself, then make the
   * timers match the enabled schedules. The stored next run (`service.schedules`)
   * is reused while it still matches the schedule.
   */
  reconcile(): Effect.Effect<void, unknown, TimerStoreService | RunStoreService> {
    const source = this;
    return Effect.gen(function* () {
      if (source.onFire === undefined || source.intervalMs <= 0) return;
      const timers = yield* TimerStoreService;
      const now = yield* source.nowEffect;
      yield* timers.set(source.reconcileTimer(new Date(now.getTime() + source.intervalMs)));
      const candidates = yield* Effect.tryPromise(() => source.candidates());
      const wanted = new Set<string>();
      for (const candidate of candidates) {
        const key = agentScheduleTimerId(candidate.projectRoot, candidate.agentId);
        if (source.running.get(key) === "refresh") {
          wanted.add(key);
          continue;
        }
        const { due, wake, stored } = yield* Effect.tryPromise(() => source.timing(candidate, now));
        if (!due || !wake) continue;
        const timer = source.agentTimer(candidate, wake);
        if (stored !== due.toISOString()) {
          yield* Effect.promise(() => source.service.schedules.setNextRun(candidate.projectRoot, candidate.agentId, due.toISOString()));
        }
        wanted.add(timer.timerId);
        yield* timers.set(timer);
      }
      for (const timerId of source.known) {
        if (!wanted.has(timerId)) {
          source.retries.delete(timerId);
          yield* timers.cancel(source.owner, timerId);
        }
      }
      source.known.clear();
      for (const timerId of wanted) source.known.add(timerId);
    });
  }

  /**
   * A Host that was down past a due time fires once for missed occurrences.
   * Keep the driver free for other timers while the scheduled action runs.
   */
  fire(timer: TimerRecord): Effect.Effect<void, unknown, TimerStoreService | RunStoreService> {
    const source = this;
    return Effect.gen(function* () {
      const onFire = source.onFire;
      if (onFire === undefined || source.intervalMs <= 0) return;
      const { agentId, projectRoot } = timer.payload as AgentSchedulePayload;
      if (!projectRoot || !sameOwner(timer.owner, source.owner)) return;
      const candidates = yield* Effect.tryPromise(() => source.candidates(projectRoot));
      const candidate = candidates.find((c) => c.agentId === agentId);
      if (candidate === undefined) {
        source.known.delete(timer.timerId);
        source.retries.delete(timer.timerId);
        return;
      }
      const timers = yield* TimerStoreService;
      const now = yield* source.nowEffect;
      const key = agentScheduleTimerId(projectRoot, agentId);
      if (source.running.get(key) === "refresh") return;
      const { due, following, wake, attempt, stored } = yield* Effect.tryPromise(() => source.timing(candidate, now));
      if (!due || !wake) return;
      if (wake > now && attempt > 1) {
        yield* timers.set(source.agentTimer(candidate, wake));
        return;
      }
      const refresh = due <= now && candidate.schedule.refresh_artifact !== undefined && !source.running.has(key);
      // Chat advances before dispatch. A refresh keeps its occurrence due until the attempt settles.
      if (refresh && stored !== due.toISOString()) {
        yield* Effect.promise(() => source.service.schedules.setNextRun(projectRoot, agentId, due.toISOString()));
      }
      const next = due > now ? due : following;
      if (next && !refresh) {
        const nextTimer = source.agentTimer(candidate, next);
        if (stored !== nextTimer.dueAt) {
          yield* Effect.promise(() => source.service.schedules.setNextRun(projectRoot, agentId, nextTimer.dueAt));
        }
        yield* timers.set(nextTimer);
      }
      if (due > now) return;
      if (source.running.has(key)) {
        source.logError(`scheduled turn skipped for agent "${agentId}": previous turn still running`);
        return;
      }
      source.running.set(key, refresh ? "refresh" : "turn");
      let failed = false;
      void Promise.resolve()
        .then(() => onFire(scheduleEvent(candidate, due)))
        .catch((err: unknown) => {
          failed = true;
          source.logError(
            `scheduled ${candidate.schedule.refresh_artifact ? "refresh" : "turn"} failed for agent "${agentId}": ${err instanceof Error ? err.message : String(err)}`,
          );
        })
        .then(() => refresh && source.onFire === onFire ? source.finishRefresh(candidate, due, failed ? attempt : 0) : undefined)
        .catch((error: unknown) => source.logError(`could not advance refresh for agent "${agentId}": ${String(error)}`))
        .finally(() => { source.running.delete(key); });
    });
  }

  private async finishRefresh({ projectRoot, agentId }: Candidate, due: Date, failures: number): Promise<void> {
    const key = agentScheduleTimerId(projectRoot, agentId);
    this.retries.delete(key);
    const current = (await this.candidates(projectRoot)).find((c) => c.agentId === agentId);
    if (!current?.schedule.refresh_artifact) return;
    const saved = await this.service.schedules.nextRun(projectRoot, agentId);
    if (saved !== due.toISOString() || !this.onFire) return;
    const now = this.now();
    const { following, due: latest } = occurrence(current.schedule, now, saved);
    if (!following) return;
    const wake = new Date(now.getTime() + REFRESH_RETRY_MS);
    if (failures > 0 && failures < REFRESH_ATTEMPTS && latest?.toISOString() === saved && wake < following) {
      // Keep the original due time for snapshot reuse and restart recovery.
      this.retries.set(key, { scheduledFor: saved, wake, attempt: failures + 1 });
      await this.timers.set(this.agentTimer(current, wake));
    } else {
      const timer = this.agentTimer(current, following);
      await this.service.schedules.setNextRun(projectRoot, agentId, timer.dueAt);
      await this.timers.set(timer);
    }
    this.poke();
  }

  /**
   * When the next enabled agent schedule fires: the stored next run, or the computed one before the first tick
   * stored it. Null when no agent has a schedule, or when this source does not tick (nothing would fire).
   */
  async nextFireAt(): Promise<string | null> {
    if (this.intervalMs <= 0) return null;
    const now = this.now();
    let earliest: number | undefined;
    for (const candidate of await this.candidates()) {
      const { wake: due } = await this.timing(candidate, now);
      if (due && (earliest === undefined || due.getTime() < earliest)) earliest = due.getTime();
    }
    return earliest === undefined ? null : new Date(earliest).toISOString();
  }

  /**
   * Without timers: fire every enabled agent whose stored next run is due, then
   * store the following occurrence. Public for tests and one-off catch-up. A host that was down past a due time fires once,
   * not once per missed occurrence.
   */
  async tick(onFire: (event: AgentScheduleFireEvent) => Promise<void>): Promise<void> {
    const now = this.now();
    for (const candidate of await this.candidates()) {
      const { due, following, stored, wake } = await this.timing(candidate, now);
      if (!due || (wake && wake > now && due <= now)) continue;
      if (due > now) {
        if (stored !== due.toISOString()) {
          await this.service.schedules.setNextRun(candidate.projectRoot, candidate.agentId, due.toISOString());
        }
        continue;
      }
      try {
        await onFire(scheduleEvent(candidate, due));
      } catch (err) {
        this.logError(
          `scheduled ${candidate.schedule.refresh_artifact ? "refresh" : "turn"} failed for agent "${candidate.agentId}": ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        if (following) await this.service.schedules.setNextRun(candidate.projectRoot, candidate.agentId, following.toISOString());
      }
    }
  }
}
