import { Effect, FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Node cannot call `proc_pid_rusage`, and Cake's slim builds have no native helper. macOS ships
 * a script host that can: it reads one public, versioned struct and needs no permission. All
 * processes are read in one run, because starting the script host is nearly all of the cost.
 */
const script = `
ObjC.import("Foundation");
ObjC.bindFunction("proc_pid_rusage", ["int", ["int", "int", "void *"]]);
ObjC.bindFunction("mach_timebase_info", ["int", ["void *"]]);
const base64 = (data) => ObjC.unwrap(data.base64EncodedStringWithOptions(0));
function run(pids) {
  const RUSAGE_INFO_V2 = 2;
  const timebase = $.NSMutableData.dataWithLength(8);
  $.mach_timebase_info(timebase.mutableBytes);
  const lines = [$.NSProcessInfo.processInfo.systemUptime, base64(timebase)];
  for (const pid of pids) {
    const info = $.NSMutableData.dataWithLength(160);
    if ($.proc_pid_rusage(Number(pid), RUSAGE_INFO_V2, info.mutableBytes) === 0)
      lines.push(pid + " " + base64(info));
  }
  return lines.join("\\n");
}`;

/** Offsets in `struct rusage_info_v2` (<sys/resource.h>). CPU times are in Mach clock ticks. */
const USER_TIME = 16;
const SYSTEM_TIME = 24;
const FOOTPRINT = 72;
const START_TIME = 80;
const BYTES_WRITTEN = 152;
const INFO_LENGTH = 160;

interface ProcessUsage {
  readonly pid: number;
  /** Tells a process from a later one with the same number. In the system's own clock. */
  readonly startedAt: number;
  /** CPU time since the process started. */
  readonly cpuMs: number;
  readonly memoryBytes: number;
  /** Only macOS counts these without the finished children that Linux adds. */
  readonly bytesWritten?: number;
}

export interface UsageReading {
  readonly measure: "footprint" | "resident";
  /** How long the computer has been awake. Time asleep must not dilute an average. */
  readonly awakeMs: number;
  readonly processes: ReadonlyArray<ProcessUsage>;
}

function parseMacUsage(output: string): UsageReading | undefined {
  const [uptime = "", timebase = "", ...lines] = output.trim().split("\n");
  const ratio = Buffer.from(timebase, "base64");
  const awakeMs = Number(uptime) * 1_000;
  if (ratio.length !== 8 || !(awakeMs > 0)) return undefined;
  const msPerTick = ratio.readUInt32LE(0) / ratio.readUInt32LE(4) / 1e6;
  return {
    measure: "footprint",
    awakeMs,
    processes: lines.flatMap((line) => {
      const [pid = "", encoded = ""] = line.split(" ");
      const info = Buffer.from(encoded, "base64");
      if (info.length < INFO_LENGTH) return [];
      const field = (offset: number) => Number(info.readBigUInt64LE(offset));
      return [
        {
          pid: Number(pid),
          startedAt: field(START_TIME),
          cpuMs: (field(USER_TIME) + field(SYSTEM_TIME)) * msPerTick,
          memoryBytes: field(FOOTPRINT),
          bytesWritten: field(BYTES_WRITTEN),
        },
      ];
    }),
  };
}

const readMac = Effect.fn("ProcessUsage.readMac")(function* (pids: readonly number[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(
      ChildProcess.make("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        script,
        ...pids.map(String),
      ]),
    )
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.map(parseMacUsage),
      Effect.catch((cause) =>
        Effect.logDebug("macOS process use unavailable", cause).pipe(Effect.as(undefined)),
      ),
    );
});

/** Every Linux build that Node supports reports process times in hundredths of a second. */
const LINUX_TICK_MS = 10;

/** From `/proc/<pid>/stat` and `status`. A process name can contain spaces and parentheses. */
export function parseLinuxUsage(pid: number, stat: string, status: string) {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const resident = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
  const [userTime, systemTime, startedAt] = [fields[11], fields[12], fields[19]].map(Number);
  if (!resident || userTime === undefined || systemTime === undefined || !startedAt)
    return undefined;
  const usage: ProcessUsage = {
    pid,
    startedAt,
    cpuMs: (userTime + systemTime) * LINUX_TICK_MS,
    memoryBytes: Number(resident) * 1_024,
  };
  return usage;
}

const readLinux = Effect.fn("ProcessUsage.readLinux")(function* (pids: readonly number[]) {
  const fs = yield* FileSystem.FileSystem;
  const processes = yield* Effect.forEach(pids, (pid) =>
    Effect.all([
      fs.readFileString(`/proc/${pid}/stat`),
      fs.readFileString(`/proc/${pid}/status`),
    ]).pipe(
      Effect.map(([stat, status]) => parseLinuxUsage(pid, stat, status)),
      // It ended since it was listed.
      Effect.catch(() => Effect.succeed(undefined)),
    ),
  );
  const reading: UsageReading = {
    measure: "resident",
    // Linux's monotonic clock stops while the computer sleeps.
    awakeMs: Number(process.hrtime.bigint() / 1_000_000n),
    processes: processes.filter((usage) => usage !== undefined),
  };
  return reading;
});

/**
 * What the given processes use now, or undefined where the system cannot say. Only processes
 * that the caller names are read, so a command that Cake starts is never part of the result.
 */
export const readProcessUsage = Effect.fn("ProcessUsage.read")(function* (pids: readonly number[]) {
  const reading =
    process.platform === "darwin"
      ? yield* readMac(pids)
      : process.platform === "linux"
        ? yield* readLinux(pids)
        : undefined;
  return reading?.processes.length ? reading : undefined;
});
