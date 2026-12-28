import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";

const variable = "CAKE_SOURCE_LAUNCH";

const SourceLaunch = Schema.fromJsonString(
  Schema.Struct({
    /** The checkout that Cake was started from. */
    root: Schema.String,
    /** Where the builds of its updates go. */
    builds: Schema.String,
    /** The build that runs. */
    directory: Schema.String,
    trial: Schema.Boolean,
    acknowledges: Schema.optionalKey(Schema.Boolean),
    handoff: Schema.optionalKey(Schema.Unknown),
    failure: Schema.optionalKey(Schema.Struct({ message: Schema.String, details: Schema.String })),
  }),
);
const SourceBuild = Schema.fromJsonString(
  Schema.Struct({ commit: Schema.String, mode: Schema.Literals(["full", "slim"]) }),
);

const isAccepted = Schema.is(Schema.Struct({ type: Schema.Literal("cake:accepted") }));

export type SourceLaunch = typeof SourceLaunch.Type & {
  readonly build: typeof SourceBuild.Type;
  /** False when the launcher is gone. */
  readonly send: (message: { readonly type: string }) => boolean;
  /** Tells the launcher that this build works. True once it can no longer return to the previous
   * build. False if it is gone or, as launchers did before, does not answer. */
  readonly started: () => Promise<boolean>;
  /** The launcher can't return to another build, and the next start uses this one too. */
  readonly settled: () => void;
};

let launch: SourceLaunch | undefined;
let trial = false;
let unsettled = false;

/** `scripts/start-snapshot.mjs` started this Cake and can start its next build. Takes the variable
 * away, so that nothing Cake starts later believes the same. */
export function readSourceLaunch(process: NodeJS.Process, buildDirectory: string) {
  const value = process.env[variable];
  delete process.env[variable];
  launch = undefined;
  trial = false;
  unsettled = false;
  if (value === undefined || !process.send) return;
  const decoded = Schema.decodeUnknownOption(SourceLaunch)(value);
  if (Option.isNone(decoded)) return;
  trial = decoded.value.trial;
  unsettled = trial;
  let build;
  try {
    build = Schema.decodeUnknownOption(SourceBuild)(
      readFileSync(join(buildDirectory, "source-build.json"), "utf8"),
    );
  } catch {
    return; // Built without Git, so nothing can be newer.
  }
  if (Option.isNone(build)) return;
  const send = (message: { readonly type: string }) => {
    if (!process.connected) return false;
    process.send?.(message);
    return true;
  };
  unsettled = true;
  launch = {
    ...decoded.value,
    build: build.value,
    send,
    started: async () => {
      const first = trial;
      trial = false;
      if (!first || !decoded.value.acknowledges) {
        send({ type: "cake:started" });
        return !first;
      }
      return new Promise((resolve) => {
        const finish = (accepted: boolean) => {
          process.off("message", receive);
          process.off("disconnect", gone);
          resolve(accepted);
        };
        const receive: NodeJS.MessageListener = (message) => {
          if (isAccepted(message)) finish(true);
        };
        const gone = () => finish(false);
        process.on("message", receive);
        process.on("disconnect", gone);
        if (!send({ type: "cake:started" })) gone();
      });
    },
    settled: () => {
      unsettled = false;
    },
  };
}

/** A packaged app is not built from a checkout, whatever started it. */
export const sourceLaunch = (packaged: boolean) => (packaged ? undefined : launch);

/** An update that has not started yet. Nobody may be at the computer, so an error must end the
 * process, which returns the user to the previous build, instead of waiting in a dialog. */
export const startsUpdate = () => trial;

/** An earlier build may run after this one: the launcher can still return to it, or the next start
 * could choose it. Until then saved data must stay readable for that build. */
export const previousBuildMayReturn = () => unsettled;
