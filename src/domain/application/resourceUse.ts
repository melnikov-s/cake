import { Effect, Schedule } from "effect";
import type { ResourceUse } from "../../contracts/application/resource-use";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { DiskWrites } from "../../services/diagnostics/DiskWrites";

/** Shown in Settings and returned to agents. */
export const readResourceUse = Effect.fn("ResourceUse.read")(function* () {
  const use: ResourceUse = { diskWrites: yield* (yield* DiskWrites).read() };
  return use;
});

interface ResourceWarning {
  readonly resource: keyof ResourceUse;
  readonly title: string;
  readonly message: string;
  /** Numbers and file labels for the log, never contents. */
  readonly evidence: object;
}

const checkDiskWrites = Effect.fn("ResourceUse.checkDiskWrites")(function* () {
  const { reading, news } = yield* (yield* DiskWrites).check();
  if (!news.length || !reading.warning) return undefined;
  const { limits, lastHour, lastDay } = reading;
  const warning: ResourceWarning = {
    resource: "diskWrites",
    title: "Cake is writing a lot to disk",
    message: reading.warning,
    evidence: { causes: news, limits, lastHour, lastDay },
  };
  return warning;
});

/** Each check returns a warning only when it has something new to tell the user. */
const checks = [checkDiskWrites];

export const checkResourceUse = Effect.fn("ResourceUse.check")(function* () {
  for (const check of checks) {
    const warning = yield* check();
    if (!warning) continue;
    const { resource, title, message, evidence } = warning;
    yield* Effect.logWarning("Excessive resource use", { resource, ...evidence });
    (yield* ClientEvents).broadcast({
      type: "notification",
      tone: "warning",
      title,
      message: `${message} Details are in Settings → Resource use.`,
    });
  }
});

/** The delay lets a window connect first, so that it can show the notice. */
export const runResourceMonitor = checkResourceUse().pipe(
  Effect.repeat(Schedule.spaced("10 minutes")),
  Effect.delay("30 seconds"),
);
