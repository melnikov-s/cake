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
    handoff: Schema.optionalKey(Schema.Unknown),
    failure: Schema.optionalKey(Schema.Struct({ message: Schema.String, details: Schema.String })),
  }),
);
const SourceBuild = Schema.fromJsonString(
  Schema.Struct({ commit: Schema.String, mode: Schema.Literals(["full", "slim"]) }),
);

export type SourceLaunch = typeof SourceLaunch.Type & {
  readonly build: typeof SourceBuild.Type;
  /** False when the launcher is gone. */
  readonly send: (message: { readonly type: string }) => boolean;
};

let launch: SourceLaunch | undefined;
let trial = false;

/** `scripts/start-snapshot.mjs` started this Cake and can start its next build. Takes the variable
 * away, so that nothing Cake starts later believes the same. */
export function readSourceLaunch(process: NodeJS.Process, buildDirectory: string) {
  const value = process.env[variable];
  delete process.env[variable];
  launch = undefined;
  trial = false;
  if (value === undefined || !process.send) return;
  const decoded = Schema.decodeUnknownOption(SourceLaunch)(value);
  if (Option.isNone(decoded)) return;
  trial = decoded.value.trial;
  let build;
  try {
    build = Schema.decodeUnknownOption(SourceBuild)(
      readFileSync(join(buildDirectory, "source-build.json"), "utf8"),
    );
  } catch {
    return; // Built without Git, so nothing can be newer.
  }
  if (Option.isSome(build))
    launch = {
      ...decoded.value,
      build: build.value,
      send: (message) => {
        if (message.type === "cake:started") trial = false;
        if (!process.connected) return false;
        process.send?.(message);
        return true;
      },
    };
}

/** A packaged app is not built from a checkout, whatever started it. */
export const sourceLaunch = (packaged: boolean) => (packaged ? undefined : launch);

/** An update that has not started yet. Nobody may be at the computer, so an error must end the
 * process, which returns the user to the previous build, instead of waiting in a dialog. */
export const startsUpdate = () => trial;
