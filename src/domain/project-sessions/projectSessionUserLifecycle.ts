import { Effect } from "effect";
import type { ProjectSessionTarget } from "../../contracts/project-sessions/project-session-data";
import * as lifecycle from "./projectSessionLifecycle";

/** User Resolve uses the same work, admission and worktree cleanup rules as every other caller. */
export const setResolved = Effect.fn("ProjectSessions.setResolvedFromUser")(
  (target: ProjectSessionTarget, resolved: boolean) =>
    resolved ? lifecycle.resolve(target) : lifecycle.restore(target),
);
