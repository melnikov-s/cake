import { Effect, Schema } from "effect";
import {
  BackendAgentInvocation,
  backendAgentCommands,
} from "../../contracts/application/backend-agent-control";
import { isBackendAgentSetting } from "../../contracts/application/agent-settings-tools";
import { windowControlDefinitions } from "../../contracts/application/window-control-definitions";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import * as sessionReferences from "../project-sessions/sessionReferences";
import { AgentControlError } from "./agentSettings";

const cliRequiresContext = (command: string, context: string) =>
  new AgentControlError({
    message: `${command} requires ${context}; the CLI has no such authority.`,
  });

/** A missing caller has different historical meanings in different handlers. Review
 * every backend control explicitly, rather than equating absence with human authority. */
const cliRestriction = (name: BackendAgentInvocation["name"]) => {
  switch (name) {
    case "sessions.cake":
      return "an authorized Session runtime (nested Cake calls run as that Session)";
    case "sessions.abort":
    case "sessions.set-purpose":
      return "an authenticated Cake caller (the no-caller handler would act as the human)";
    case "automations.list":
    case "automations.inspect":
    case "automations.read-task":
    case "automations.create":
    case "automations.update":
    case "automations.activate":
    case "automations.pause":
    case "automations.archive":
    case "automations.trigger":
    case "automations.history":
    case "automations.cancel-run":
    case "automations.cancel-queued":
    case "automations.memory":
    case "automations.zoom-memory":
    case "memory.read":
    case "memory.zoom":
    case "memory.write":
    case "projects.list":
    case "projects.info":
    case "project.settings.get":
    case "project.settings.update":
    case "projects.settings.get":
    case "projects.settings.update":
    case "session-labels.list":
    case "session-labels.add":
    case "session-labels.update":
    case "session-labels.remove":
    case "session-labels.reorder":
    case "sessions.list":
    case "sessions.info":
    case "sessions.set-labels":
    case "sessions.set-model":
    case "sessions.model-switch-status":
    case "sessions.history":
    case "sessions.compactions":
    case "sessions.tree":
    case "sessions.context":
    case "sessions.usage":
    case "sessions.commands":
    // These handlers already reject missing Session authority or derive their
    // authority solely from the explicit arguments and existing backend checks.
    case "sessions.list-family":
    case "sessions.compact":
    case "sessions.compact-batch":
    case "sessions.tool-prune":
    case "sessions.send":
    case "sessions.reply":
    case "sessions.thread":
    case "sessions.close-thread":
    case "sessions.reports":
    case "sessions.reports.read":
    case "sessions.reports.acknowledge":
    case "sessions.deliveries":
    case "sessions.deliveries.retry":
    case "sessions.completions":
    case "sessions.completions.update":
    case "sessions.schedule":
    case "sessions.scheduled":
    case "sessions.scheduled-info":
    case "sessions.cancel-scheduled":
      return undefined;
    default: {
      const unreviewed: never = name;
      return `a reviewed CLI authority contract for ${unreviewed}`;
    }
  }
};

export const requireCliAuthority = Effect.fn("CliTool.requireAuthority")(function* (
  command: string,
  args: JsonObject,
) {
  if (backendAgentCommands.has(command)) {
    const invocation = yield* Schema.decodeUnknownEffect(BackendAgentInvocation)(
      { name: command, arguments: args },
      { onExcessProperty: "error" },
    );
    const missing = cliRestriction(invocation.name);
    if (missing) return yield* cliRequiresContext(command, missing);
    if (invocation.name === "sessions.list" && invocation.arguments.launchedByCakeChat)
      return yield* cliRequiresContext(command, "a calling Cake Chat to scope launchedByCakeChat");

    // The coordinator checks this before forwarding. The CLI must not route
    // around that check just because it does not have an owning conversation.
    switch (invocation.name) {
      case "sessions.history":
      case "sessions.compactions":
      case "sessions.tree":
      case "sessions.context":
      case "sessions.usage":
      case "sessions.commands":
      case "sessions.set-model":
      case "sessions.model-switch-status": {
        const target = yield* sessionReferences.resolve(invocation.arguments.sessionId);
        if (yield* (yield* TaskInputStorage).isRecipient(target))
          return yield* cliRequiresContext(command, "the recipient Session's task-input access");
        break;
      }
    }
    return;
  }
  if (
    isBackendAgentSetting(command) ||
    command === "artifacts.commands" ||
    command === "artifacts.globals"
  )
    return;
  if (command === "projects.add")
    return yield* cliRequiresContext(command, "user-selected project access through Cake");
  if (command === "sessions.fork" || command === "sessions.create")
    return yield* cliRequiresContext(
      command,
      "a calling conversation for delegation and result delivery",
    );
  if (command.startsWith("worktrees."))
    return yield* cliRequiresContext(
      command,
      "Cake's worktree landing workflow and its approval context",
    );
  if (Object.hasOwn(windowControlDefinitions, command))
    return yield* cliRequiresContext(command, "an originating Cake window");
  return yield* cliRequiresContext(
    command,
    "an existing Cake control context or a reviewed unaffiliated backend handler",
  );
});
