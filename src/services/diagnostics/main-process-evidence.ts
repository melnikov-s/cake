import { Session } from "node:inspector/promises";
import { setTimeout as delay } from "node:timers/promises";
import { getHeapStatistics } from "node:v8";
import type { ResourceName } from "../../contracts/application/resource-use";
import { summarizeAllocations, summarizeCpuProfile } from "./profile-summary";

/** Long enough to see a loop that sleeps between rounds. */
export const CPU_PROFILE_MS = 10_000;
/** 5 ms between samples, five times V8's default, so that profiling adds almost nothing. */
export const CPU_SAMPLING_MICROSECONDS = 5_000;
/** A leak that crosses the limit within a day grows by megabytes a minute. */
export const ALLOCATION_PROFILE_MS = 60_000;
/** One allocation is recorded per this many bytes, a quarter of V8's default rate. */
export const ALLOCATION_SAMPLING_BYTES = 131_072;

const megabytes = (bytes: number) => Math.round(bytes / 1_048_576);

const heap = () => {
  const { heapUsed, external, arrayBuffers } = process.memoryUsage();
  const { heap_size_limit, number_of_native_contexts, number_of_detached_contexts } =
    getHeapStatistics();
  return {
    heapUsedMB: megabytes(heapUsed),
    heapLimitMB: megabytes(heap_size_limit),
    /** Buffers and other memory outside the JavaScript heap, which no allocation site names. */
    externalMB: megabytes(external),
    arrayBuffersMB: megabytes(arrayBuffers),
    contexts: number_of_native_contexts,
    detachedContexts: number_of_detached_contexts,
  };
};

/**
 * What this process's own code is doing while a limit is exceeded: function names, code
 * locations and sizes. Never a heap snapshot, which would freeze Cake and contain chats.
 */
export async function inspectMainProcess(resource: ResourceName, signal: AbortSignal) {
  if (resource !== "cpu" && resource !== "memory") return undefined;
  const session = new Session();
  session.connect();
  const before = heap();
  try {
    if (resource === "cpu") {
      await session.post("Profiler.enable");
      await session.post("Profiler.setSamplingInterval", { interval: CPU_SAMPLING_MICROSECONDS });
      await session.post("Profiler.start");
      await delay(CPU_PROFILE_MS, undefined, { signal });
      const { profile } = await session.post("Profiler.stop");
      return { heap: before, cpuProfile: summarizeCpuProfile(profile) };
    }
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: ALLOCATION_SAMPLING_BYTES,
    });
    await delay(ALLOCATION_PROFILE_MS, undefined, { signal });
    const { profile } = await session.post("HeapProfiler.stopSampling");
    return {
      heapBefore: before,
      heapAfter: heap(),
      seconds: ALLOCATION_PROFILE_MS / 1_000,
      allocations: summarizeAllocations(profile.head),
    };
  } finally {
    // Also ends a profile that was interrupted.
    session.disconnect();
  }
}
