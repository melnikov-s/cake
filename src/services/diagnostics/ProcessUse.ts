import { cpus } from "node:os";
import { Context, Effect, FileSystem, Layer, Path, Schema, Semaphore } from "effect";
import {
  cpuLimits,
  formatCpu,
  formatMemory,
  memoryLimits,
  WIDGETS,
  type CpuReading,
  type MemoryReading,
} from "../../contracts/application/process-use";
import type { ResourceLimits } from "../../contracts/application/resource-use";
import { atomicWriteFile } from "../storage/internal/atomicFile";
import type { HostProcesses } from "./HostProcesses";
import {
  makeProcessHistory,
  SavedProcessUse,
  sustained,
  TOTAL,
  type UseSample,
} from "./process-history";
import { ProcessMeter, type MeterReading } from "./ProcessMeter";

const MINUTE = 60_000;
const SAVE_INTERVAL = 60 * MINUTE;
/** A limit that was respected this long and is then exceeded again is news again. */
const FORGET_WARNING_AFTER = 7 * 24 * 60 * MINUTE;
/** Between the two readings that a first look at current CPU use needs. */
const FIRST_LOOK = "2 seconds";

type ProcessResource = "memory" | "cpu";

/** Which part of Cake uses most, of what the limits judge. */
function largestPart({ parts }: UseSample, resource: ProcessResource) {
  const field = resource === "memory" ? "bytes" : "percent";
  const [part, use] = [...parts]
    .filter(([name]) => name !== WIDGETS && name !== TOTAL)
    .reduce((most, entry) => (entry[1][field] > most[1][field] ? entry : most));
  return { part, value: use[field] };
}

const plainMinutes = (minutes: number) => `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;

function memoryWarning(samples: readonly UseSample[], { bytes, minutes }: MemoryReading["limits"]) {
  const last = samples.at(-1);
  if (!last || !sustained(samples, minutes, (use) => use.bytes >= bytes)) return null;
  const { part, value } = largestPart(last, "memory");
  return `Cake itself has used more than ${formatMemory(bytes)} of memory for ${plainMinutes(minutes)}. It now uses ${formatMemory(last.parts.get(TOTAL)!.bytes)}, most of it in ${part} (${formatMemory(value)}). That is far more than usual.`;
}

function cpuWarning(samples: readonly UseSample[], { idlePercent, minutes }: CpuReading["limits"]) {
  const quiet = samples.filter(({ idle }) => idle);
  const last = quiet.at(-1);
  if (!last || !sustained(quiet, minutes, (use) => use.percent >= idlePercent)) return null;
  const { part, value } = largestPart(last, "cpu");
  return `Cake itself kept the processor busy for ${plainMinutes(minutes)} in which no agent worked and nobody used Cake. It used ${formatCpu(last.parts.get(TOTAL)!.percent)} of a core, most of it in ${part} (${formatCpu(value)}). Idle, it normally uses a few percent.`;
}

export interface ProcessUseReading {
  readonly memory: MemoryReading;
  readonly cpu: CpuReading;
}
export interface ProcessUseCheck {
  readonly reading: ProcessUseReading;
  /** Limits exceeded that the user has not been told about. */
  readonly news: readonly ProcessResource[];
  /** How use rose, by part. */
  readonly trend: object;
}

export class ProcessUse extends Context.Service<
  ProcessUse,
  {
    readonly read: () => Effect.Effect<ProcessUseReading | undefined>;
    /**
     * The periodic pass: records one stretch of the history. Tells of each exceeded limit once.
     * `agentsWork` says whether Cake's CPU use is explained by work in progress.
     */
    readonly check: (state: {
      readonly agentsWork: boolean;
    }) => Effect.Effect<ProcessUseCheck | undefined>;
  }
>()("cake/services/diagnostics/ProcessUse") {}

export const makeProcessUseLive = (options: {
  readonly stateDirectory: string;
  readonly host: HostProcesses;
  readonly limits?: Partial<Pick<ResourceLimits, "memory" | "cpu">>;
  readonly now?: () => number;
}) =>
  Layer.effect(
    ProcessUse,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const meter = yield* ProcessMeter;
      const lock = yield* Semaphore.make(1);
      const now = options.now ?? Date.now;
      const { memory = memoryLimits, cpu = cpuLimits } = options.limits ?? {};
      const limits = { memory, cpu };
      const file = path.join(options.stateDirectory, "process-use.json");
      const history = makeProcessHistory(now);

      const saved = yield* Effect.gen(function* () {
        if (!(yield* fs.exists(file))) return undefined;
        return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SavedProcessUse))(
          yield* fs.readFileString(file),
        );
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Process use history is unreadable; starting a new one", cause).pipe(
            Effect.as(undefined),
          ),
        ),
      );
      history.restore(saved?.buckets ?? []);
      const warned = new Map(Object.entries(saved?.warned ?? {}));
      let savedAt = now();
      let checkedAt = now();
      let workedBefore = true;

      const save = Effect.fn("ProcessUse.save")(function* () {
        savedAt = now();
        const document: SavedProcessUse = {
          version: 1,
          buckets: history.save(),
          warned: Object.fromEntries(warned),
        };
        yield* atomicWriteFile(fs, path, file, JSON.stringify(document), (_, cause) => cause).pipe(
          Effect.catch((cause) => Effect.logWarning("Could not save process use history", cause)),
        );
      });
      yield* Effect.addFinalizer(() => lock.withPermit(save()));

      /** A page can open before the first periodic pass. */
      const look = Effect.fn("ProcessUse.look")(function* () {
        if (!history.started()) {
          const first = yield* meter.read();
          if (!first) return undefined;
          history.start(first.usage);
          yield* Effect.sleep(FIRST_LOOK);
        }
        return yield* meter.read();
      });

      const describe = ({ usage, processes }: MeterReading) => {
        const { countedSince, memory, cpu } = history.levels(usage, processes);
        const since = countedSince === null ? null : new Date(countedSince).toISOString();
        const samples = history.samples();
        const reading: ProcessUseReading = {
          memory: {
            measure: usage.measure,
            countedSince: since,
            ...memory,
            limits: limits.memory,
            warning: memoryWarning(samples, limits.memory),
          },
          cpu: {
            cores: cpus().length,
            countedSince: since,
            ...cpu,
            limits: limits.cpu,
            warning: cpuWarning(samples, limits.cpu),
          },
        };
        return reading;
      };

      return ProcessUse.of({
        read: Effect.fn("ProcessUse.read")(() =>
          lock.withPermit(look().pipe(Effect.map((current) => current && describe(current)))),
        ),
        check: Effect.fn("ProcessUse.check")(({ agentsWork }) =>
          lock.withPermit(
            Effect.gen(function* () {
              const current = yield* meter.read();
              const time = now();
              const idle = !agentsWork && !workedBefore && !options.host.inUse(checkedAt);
              checkedAt = time;
              workedBefore = agentsWork;
              if (!current) return undefined;
              history.record(current.usage, current.processes, {
                idle,
                shared: options.host.shared(),
              });
              const reading = describe(current);
              for (const [cause, at] of warned)
                if (time - at >= FORGET_WARNING_AFTER) warned.delete(cause);
              const exceeded = (["memory", "cpu"] as const).filter(
                (resource) => reading[resource].warning,
              );
              const news = exceeded.filter((resource) => !warned.has(resource));
              for (const resource of exceeded) warned.set(resource, time);
              if (news.length || time - savedAt >= SAVE_INTERVAL) yield* save();
              return { reading, news, trend: history.trend() };
            }),
          ),
        ),
      });
    }),
  );
