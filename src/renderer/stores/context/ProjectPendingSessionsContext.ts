import { createContext } from "r-state-tree";
import type { ProjectPendingSessionsStore } from "../ProjectPendingSessionsStore";

/** Unsent Project Session state and commands, without its child collection or props. */
export const ProjectPendingSessionsContext =
  createContext<
    Pick<
      ProjectPendingSessionsStore,
      | "isTemporary"
      | "conversation"
      | "setLabels"
      | "setConfiguration"
      | "prepare"
      | "projectSubmission"
      | "materialize"
      | "cancelSubmission"
      | "relocate"
    >
  >();
