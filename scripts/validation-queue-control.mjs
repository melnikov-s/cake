import process from "node:process";
import console from "node:console";
import {
  mergeCheckState,
  sideQueueState,
  validationQueueState,
  setValidationQueueCapacity,
} from "./validation-queue.mjs";

const usage = "Usage: pnpm validation:queue status | capacity <positive-integer>";
const [command = "status", value, ...extra] = process.argv.slice(2);
if (command === "--help" || command === "help") {
  console.log(usage);
  console.log("Three shared Cake validation slots by default. Reductions never stop running work.");
  console.log(
    "Separate, and not changed by capacity: one slot for typechecks, two light slots for format, lint and Knip, two focused slots for runs that name a few test files, and two for the builds of screenshots. Screenshots themselves never wait.",
  );
  console.log(
    "Cake's merge check starts at once too, except its typecheck, which goes first in line for its slot. While `mergeCheck.holdsPlace` is true, it counts as one running job of the main slots, so sessions have one less.",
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
      typecheck: sideQueueState("typecheck"),
      light: sideQueueState("light"),
      focused: sideQueueState("focused"),
      captureBuild: sideQueueState("captureBuild"),
      mergeCheck: mergeCheckState(),
    }),
  );
}
