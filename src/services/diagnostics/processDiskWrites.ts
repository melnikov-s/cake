import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Node cannot call `proc_pid_rusage`, and Cake's slim builds have no native helper. macOS ships
 * a script host that can: it reads one public, versioned struct and needs no permission.
 */
const script = `
ObjC.import("Foundation");
ObjC.bindFunction("proc_pid_rusage", ["int", ["int", "int", "void *"]]);
function run([pid]) {
  const RUSAGE_INFO_V2 = 2;
  const info = $.NSMutableData.dataWithLength(160);
  if ($.proc_pid_rusage(Number(pid), RUSAGE_INFO_V2, info.mutableBytes) !== 0) return "";
  return ObjC.unwrap(info.base64EncodedStringWithOptions(0));
}`;
/** `ri_diskio_byteswritten` in `struct rusage_info_v2` (<sys/resource.h>): the last field. */
const BYTES_WRITTEN_OFFSET = 152;

/**
 * Bytes this process has had written to disk since it started, or undefined where macOS cannot
 * say. Commands Cake starts are separate processes, so builds and tests are not in this number.
 * Linux adds finished children to `/proc/self/io`, which would blame Cake for them.
 */
export const readProcessDiskWrites = Effect.fn("ProcessDiskWrites.read")(function* (
  pid: number = process.pid,
) {
  if (process.platform !== "darwin") return undefined;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(
      ChildProcess.make("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, String(pid)]),
    )
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.map((output) => {
        const info = Buffer.from(output.trim(), "base64");
        return info.length < BYTES_WRITTEN_OFFSET + 8
          ? undefined
          : Number(info.readBigUInt64LE(BYTES_WRITTEN_OFFSET));
      }),
      Effect.catch((cause) =>
        Effect.logDebug("macOS disk write count unavailable", cause).pipe(Effect.as(undefined)),
      ),
    );
});
