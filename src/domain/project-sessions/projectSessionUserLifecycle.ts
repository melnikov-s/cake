import { Effect } from "effect";
import type { ProjectSessionTarget } from "../../contracts/project-sessions/project-session-data";
import * as lifecycle from "./projectSessionLifecycle";

/** User Resolve uses the same work/admission rules; it is not permission to retire unlanded work. */
export const setResolved = Effect.fn("ProjectSessions.setResolvedFromUser")(
  (target: ProjectSessionTarget, resolved: boolean) =>
    resolved
      ? lifecycle.resolve(target, { preserveUnlandedWork: true })
      : lifecycle.restore(target),
);
