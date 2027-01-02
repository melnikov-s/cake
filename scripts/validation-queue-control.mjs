import process from "node:process";
import console from "node:console";
import {
  heavyState,
  mergeCheckState,
  sideQueueState,
  validationQueueState,
  setValidationQueueCapacity,
} from "./validation-queue.mjs";

const usage = "Usage: pnpm validation:queue status | capacity <positive-integer>";
const [command = "status", value, ...extra] = process.argv.slice(2);
if (command === "--help" || command === "help") {
  console.log(usage);
  console.log(
    "Eight shared Cake validation slots by default, at most three of them for whole suites, builds and Electron runs (`heavy`). Reductions never stop running work.",
  );
  console.log(
    "Separate, and not changed by capacity: two slots for typechecks, one for `tsc`, two light slots for format, lint and Knip, two focused slots for runs that name a few test files, and two for the builds of screenshots. Screenshots themselves never wait.",
  );
  console.log(
    "Cake's merge check starts at once too, except its typecheck, which goes first in line for its slot. While `mergeCheck.holdsPlace` is true, it counts as one running job of the main slots, and as a heavy one, so sessions have one less.",
  );
} else {
  if (
    extra.length ||
    (command === "status" && value !== undefined) ||
    (command !== "status" && command !== "capacity")
  )
    throw new Error(usage);
  if (command === "capacity" && !/^[1-9]\d*$/.test(value ?? ""))
    throw new Error("Capacity must be a positive integer.");
  console.log(
    JSON.stringify({
      ...(command === "status"
        ? validationQueueState()
        : setValidationQueueCapacity(Number(value))),
      heavy: heavyState(),
      typecheck: sideQueueState("typecheck"),
      tsc: sideQueueState("tsc"),
      light: sideQueueState("light"),
      focused: sideQueueState("focused"),
      captureBuild: sideQueueState("captureBuild"),
      mergeCheck: mergeCheckState(),
    }),
  );
}
