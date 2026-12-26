import { join } from "node:path";
import { Effect, Schedule, Schema, SubscriptionRef } from "effect";
import {
  ResourceIncidentError,
  type ResourceIncidentReport,
  type ResourceName,
  type ResourceUse,
} from "../../contracts/application/resource-use";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { DiskWrites } from "../../services/diagnostics/DiskWrites";
import type { HostProcesses } from "../../services/diagnostics/HostProcesses";
import { inspectMainProcess } from "../../services/diagnostics/main-process-evidence";
import { OperationTraces } from "../../services/diagnostics/OperationTraces";
import { ProcessUse } from "../../services/diagnostics/ProcessUse";
import { recentLogEvents } from "../../services/diagnostics/recent-log-events";
import {
  ResourceIncidents,
  type ResourceIncident,
} from "../../services/diagnostics/ResourceIncidents";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import { toJsonValue } from "../../utils/to-json-value";
import { runningWork } from "../projects/projectActivity";

const HOUR = 60 * 60_000;

/** Shown in Settings and returned to agents. */
export const readResourceUse = Effect.fn("ResourceUse.read")(function* () {
  const processes = yield* (yield* ProcessUse).read();
  const use: ResourceUse = {
    memory: processes?.memory ?? null,
    cpu: processes?.cpu ?? null,
    diskWrites: yield* (yield* DiskWrites).read(),
    incidents: yield* (yield* ResourceIncidents).list(),
  };
  return use;
});

const instructions = `Cake recorded that it used too much itself. Commands, agents and browser pages it started are not part of these numbers.

Find the cause in Cake's own source code. Start from the evidence below: it holds how use rose before the limit was crossed, by part of Cake, and which code was running or keeping memory at that time. Code locations refer to Cake's built files under \`out/\`. Say what the evidence proves and what is still a guess. Fix it if this project is Cake's source and the cause is clear; otherwise report what to look at next.`;

/** The recorded violation as a message for an agent. The user reads it and decides to send it. */
export const readResourceIncident = Effect.fn("ResourceUse.readIncident")(function* (id: string) {
  const incident = yield* (yield* ResourceIncidents).get(id);
  if (!incident)
    return yield* new ResourceIncidentError({
      message: "This problem is no longer recorded. Cake keeps the 20 newest.",
    });
  const { evidence, ...summary } = incident;
  const report: ResourceIncidentReport = {
    ...summary,
    prompt: [
      `${summary.message}`,
      instructions,
      `Recorded ${summary.at}, incident ${summary.id}:`,
      `\`\`\`json\n${JSON.stringify(evidence)}\n\`\`\``,
    ].join("\n\n"),
  };
  return report;
});

interface ResourceWarning {
  readonly resource: ResourceName;
  readonly title: string;
  readonly message: string;
  /** Numbers and file labels for the log, never contents. */
  readonly evidence: object;
  /** More of the same, only for the record. */
  readonly history?: object;
}

const checkDiskWrites = Effect.fn("ResourceUse.checkDiskWrites")(function* () {
  const { reading, news } = yield* (yield* DiskWrites).check();
  if (!news.length || !reading.warning) return [];
  const { limits, lastHour, lastDay } = reading;
  const warning: ResourceWarning = {
    resource: "diskWrites",
    title: "Cake is writing a lot to disk",
    message: reading.warning,
    evidence: { causes: news, limits, lastHour, lastDay },
  };
  return [warning];
});

const processTitles = {
  memory: "Cake is using a lot of memory",
  cpu: "Cake is keeping the processor busy",
} as const;

const checkProcesses = Effect.fn("ResourceUse.checkProcesses")(function* () {
  const agentsWork = yield* runningWork().pipe(
    Effect.map(({ sessionIds }) => sessionIds.length > 0),
    // Without an answer, busy minutes do not count as unexplained.
    Effect.catch(() => Effect.succeed(true)),
  );
  const checked = yield* (yield* ProcessUse).check({ agentsWork });
  return (checked?.news ?? []).flatMap((resource): ResourceWarning[] => {
    const { warning, ...numbers } = checked!.reading[resource];
    return warning
      ? [
          {
            resource,
            title: processTitles[resource],
            message: warning,
            evidence: numbers,
            history: checked!.trend,
          },
        ]
      : [];
  });
});

/** Each check returns a warning only when it has something new to tell the user. */
const checks = [checkProcesses, checkDiskWrites];

/** What Cake was doing: IDs and counts from state it keeps anyway. */
const readActivity = Effect.fn("ResourceUse.readActivity")(function* () {
  const live = yield* (yield* CakeSessionRuntimes).liveSessions();
  const { handles } = yield* SubscriptionRef.get((yield* SubagentCoordinator).state);
  const { projects } = (yield* ApplicationState).snapshot();
  return {
    uptimeMinutes: Math.round(process.uptime() / 60),
    projects: projects.length,
    openSessions: live.length,
    workingSessionIds: live.filter(({ working }) => working).map(({ sessionId }) => sessionId),
    sessionsWithBackgroundCommands: live.filter(({ backgroundCommand }) => backgroundCommand)
      .length,
    subagents: handles.size,
  };
});

export interface ResourceMonitorOptions {
  readonly host: HostProcesses;
  /** Cake's own operational log, for what happened just before. */
  readonly logFile: string;
  /** Profiling takes seconds of real time; tests of everything else replace it. */
  readonly inspectMain?: typeof inspectMainProcess;
}

/**
 * Assembles the lasting record of one violation. Each kind of evidence is one entry, so another
 * kind is one more line here. A kind that fails is recorded as unavailable, never the record.
 */
const recordIncident = Effect.fn("ResourceUse.recordIncident")(function* (
  { resource, title, message, evidence, history }: ResourceWarning,
  { host, logFile, inspectMain = inspectMainProcess }: ResourceMonitorOptions,
) {
  const at = new Date();
  const inspect = <Evidence>(run: (signal: AbortSignal) => Promise<Evidence>) =>
    Effect.tryPromise(run).pipe(
      Effect.catch((error) => Effect.succeed({ unavailable: String(error.cause) })),
    );
  const collected = yield* Effect.all(
    {
      numbers: Effect.succeed(evidence),
      history: Effect.succeed(history),
      activity: readActivity(),
      operations: (yield* OperationTraces).saveForResource(resource),
      recentEvents: recentLogEvents(logFile, at.valueOf() - HOUR),
      mainProcess: inspect((signal) => inspectMain(resource, signal)),
      windows: inspect((signal) => host.inspectWindows(resource, signal)),
    },
    { concurrency: "unbounded" },
  );
  const incident: ResourceIncident = {
    id: crypto.randomUUID(),
    at: at.toISOString(),
    resource,
    title,
    message,
    evidence: yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Json))(
      // Also leaves out what is undefined.
      toJsonValue(collected),
    ).pipe(Effect.orDie),
  };
  yield* (yield* ResourceIncidents).add(incident);
  return incident;
});

/** Records and logs every new violation. Alerts only decide whether the user is told. */
export const checkResourceUse = Effect.fn("ResourceUse.check")(function* (
  options: ResourceMonitorOptions,
) {
  for (const check of checks)
    for (const warning of yield* check()) {
      const { id } = yield* recordIncident(warning, options);
      const { resource, title, message, evidence } = warning;
      yield* Effect.logWarning("Excessive resource use", { resource, incident: id, ...evidence });
      if (!(yield* ApplicationState).snapshot().resourceAlerts) continue;
      (yield* ClientEvents).broadcast({
        type: "notification",
        tone: "warning",
        title,
        message: `${message} Details are in Settings → Resource use.`,
        resourceIncidentId: id,
      });
    }
});

/** The delay lets a window connect first, so that it can show the notice. */
export const runResourceMonitor = (options: ResourceMonitorOptions) =>
  checkResourceUse(options).pipe(
    Effect.repeat(Schedule.spaced("1 minute")),
    Effect.delay("30 seconds"),
  );

export const resourceLogFile = (logs: string) =>
  join(logs, process.versions.electron ? "desktop.log" : "server.log");
