import { Context, Effect, type FileSystem, Layer } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { MAIN_PROCESS, type OwnProcess } from "../../contracts/application/process-use";
import type { HostProcesses } from "./HostProcesses";
import { readProcessUsage, type UsageReading } from "./process-usage";

export interface MeterReading {
  /** The processes that were named as Cake's when this was read. */
  readonly processes: readonly OwnProcess[];
  readonly usage: UsageReading;
}

/** Reads what Cake's processes use now. Undefined where the operating system cannot say. */
export class ProcessMeter extends Context.Service<
  ProcessMeter,
  { readonly read: () => Effect.Effect<MeterReading | undefined> }
>()("cake/services/diagnostics/ProcessMeter") {}

export const makeProcessMeterLive = (host: HostProcesses) =>
  Layer.effect(
    ProcessMeter,
    Effect.gen(function* () {
      const context = yield* Effect.context<
        ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
      >();
      const read = Effect.fn("ProcessMeter.read")(function* () {
        const processes = [{ pid: process.pid, part: MAIN_PROCESS }, ...host.list()];
        const usage = yield* readProcessUsage(processes.map(({ pid }) => pid));
        return usage && { processes, usage };
      });
      // Memory, CPU and disk are read together, and one run of the script host serves them all.
      const shared = yield* Effect.cachedWithTTL(
        read().pipe(Effect.provideContext(context)),
        "1 second",
      );
      return ProcessMeter.of({ read: () => shared });
    }),
  );
