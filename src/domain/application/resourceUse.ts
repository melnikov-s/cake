import { join } from "node:path";
import { Duration, Effect, Schedule, Schema, SubscriptionRef } from "effect";
import {
  ResourceIncidentError,
  type ResourceIncidentReport,
  type ResourceName,
  type ResourceUse,
} from "../../contracts/application/resource-use";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { AbandonedHelpers } from "../../services/diagnostics/AbandonedHelpers";
import { DiskWrites } from "../../services/diagnostics/DiskWrites";
import { Freezes } from "../../services/diagnostics/Freezes";
import type { HostProcesses } from "../../services/diagnostics/HostProcesses";
import { inspectMainProcess } from "../../services/diagnostics/main-process-evidence";
import { NetworkUse } from "../../services/diagnostics/NetworkUse";
import { OperationTraces } from "../../services/diagnostics/OperationTraces";
import { ProcessUse } from "../../services/diagnostics/ProcessUse";
import { safeError } from "../../utils/safe-error";
import { recentLogEvents } from "../../services/diagnostics/recent-log-events";
import {
  ResourceIncidents,
  type ResourceIncident,
} from "../../services/diagnostics/ResourceIncidents";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import { toJsonValue } from "../../utils/to-json-value";
import { cakeSourceProject } from "../projects/cakeSourceProject";
import { runningWork } from "../projects/projectActivity";

const HOUR = 60 * 60_000;

/** Everything that measures Cake itself. */
export type ResourceMonitors =
  | AbandonedHelpers
  | DiskWrites
  | Freezes
  | NetworkUse
  | ProcessUse
  | ResourceIncidents;

/** Shown in Settings and returned to agents. */
export const readResourceUse = Effect.fn("ResourceUse.read")(function* () {
  const processes = yield* (yield* ProcessUse).read();
  const use: ResourceUse = {
    memory: processes?.memory ?? null,
    cpu: processes?.cpu ?? null,
    diskWrites: yield* (yield* DiskWrites).read(),
    network: yield* (yield* NetworkUse).read(),
    helpers: yield* (yield* AbandonedHelpers).read(),
    freezes: yield* (yield* Freezes).read(),
    incidents: yield* (yield* ResourceIncidents).list(),
  };
  return use;
});

const instructions = `Cake recorded this problem about itself. Commands, agents and browser pages it started are not part of its numbers.

Find the cause in Cake's own source code. Start from the evidence below: it holds the numbers that crossed the limit and, where they are known, how use rose before that and which code was running or keeping memory. For a freeze, \`numbers.code\` is the code that blocked the thread, innermost first. Do not stop any process. Code locations refer to Cake's built files under \`out/\`. Say what the evidence proves and what is still a guess.

This chat only reads. If the cause is clear, delegate the fix to a Project Session in the project with Cake's source; it can read this evidence with \`settings.resources.incident\` and the incident ID. Otherwise report what to look at next. If no project has Cake's source, say so and report what the evidence shows.`;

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
    projectPath: yield* cakeSourceProject(),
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

interface CheckState {
  /** Whether Cake's use is explained by work in progress. */
  readonly agentsWork: boolean;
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

const checkProcesses = Effect.fn("ResourceUse.checkProcesses")(function* (state: CheckState) {
  const checked = yield* (yield* ProcessUse).check(state);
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

const checkNetwork = Effect.fn("ResourceUse.checkNetwork")(function* (state: CheckState) {
  const { reading, news } = yield* (yield* NetworkUse).check(state);
  const { warning, ...numbers } = reading;
  if (!news.length || !warning) return [];
  const found: ResourceWarning = {
    resource: "network",
    title: "Cake is using a lot of network data",
    message: warning,
    evidence: { causes: news, ...numbers },
  };
  return [found];
});

const checkHelpers = Effect.fn("ResourceUse.checkHelpers")(function* () {
  const checked = yield* (yield* AbandonedHelpers).check();
  if (!checked?.news.length || !checked.reading.warning) return [];
  const { warning, ...numbers } = checked.reading;
  const found: ResourceWarning = {
    resource: "helpers",
    title: "Cake left a helper process running",
    message: warning,
    evidence: { causes: checked.news, ...numbers },
  };
  return [found];
});

const checkFreezes = Effect.fn("ResourceUse.checkFreezes")(function* () {
  const { news } = yield* (yield* Freezes).check();
  return news.map(({ freeze, message }): ResourceWarning => ({
    resource: "freezes",
    title: freeze.where === "main" ? "Cake froze" : "A Cake window froze",
    message,
    evidence: freeze,
  }));
});

/** Each check returns a warning only when it has something new to tell the user. */
const checks = [checkProcesses, checkDiskWrites, checkNetwork, checkHelpers, checkFreezes];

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
  readonly checkSeconds?: number;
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
      Effect.catch((error) => Effect.succeed({ unavailable: safeError(error.cause) })),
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
  const agentsWork = yield* runningWork().pipe(
    Effect.map(({ sessionIds }) => sessionIds.length > 0),
    // Without an answer, use does not count as unexplained.
    Effect.catch(() => Effect.succeed(true)),
  );
  for (const check of checks)
    for (const warning of yield* check({ agentsWork })) {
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
export const runResourceMonitor = ({ checkSeconds = 60, ...options }: ResourceMonitorOptions) =>
  checkResourceUse(options).pipe(
    Effect.repeat(Schedule.spaced(Duration.seconds(checkSeconds))),
    Effect.delay(Duration.seconds(checkSeconds / 2)),
  );

export const resourceLogFile = (logs: string) =>
  join(logs, process.versions.electron ? "desktop.log" : "server.log");
