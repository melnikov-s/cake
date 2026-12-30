import { recoverTodoDeletions } from "../domain/projects/projectTodos";
import { recoverOwnership } from "../domain/project-sessions/handoffOwnership";
import { Effect } from "effect";
import * as autoMergeReadiness from "../domain/worktrees/autoMergeReadiness";
import { VsCodeServer } from "../services/vscode/VsCodeServer";
import { initialize } from "../domain/application/application";
import { initializeAppearance } from "../domain/application/appearance";
import { initializeRegisteredProjectAccess } from "../domain/projects/projects";
import { startupDiagnostics } from "../services/diagnostics/startup-diagnostics";

/** Runs once before workers or host endpoints can use the acquired backend. */
export const initializeBackend = Effect.fn("Backend.initialize")(function* () {
  yield* startupDiagnostics.measure("application-initialize", initialize());
  yield* initializeAppearance();
  yield* recoverTodoDeletions();
  yield* startupDiagnostics.measure("handoff-recovery", recoverOwnership());
  yield* startupDiagnostics.measure("auto-merge-initialize", autoMergeReadiness.initialize());
  yield* startupDiagnostics.measure(
    "project-access-initialize",
    initializeRegisteredProjectAccess(),
  );
  // Draft claims are reconciled on list/observe, not by reading native history at boot.
  yield* startupDiagnostics.measure("vscode-status-refresh", (yield* VsCodeServer).refreshStatus());
});
