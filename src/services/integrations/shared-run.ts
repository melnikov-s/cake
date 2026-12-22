import { createHash } from "node:crypto";
import {
  type MessageSender,
  readMessageSender,
} from "../../contracts/conversations/message-sender";
import { describeSharedRun, type SharedRun } from "../../contracts/conversations/shared-run";
import type {
  IntegrationObservation,
  IntegrationRun,
  IntegrationSender,
  IntegrationSnapshot,
} from "../../integration-sdk";
import { SessionRuntimeError } from "./CakeSessionRuntimes";

const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 12);
const identity = ({ id, name }: MessageSender) => JSON.stringify([id ?? null, id ? null : name]);

/** Here a person counts as someone else unless the integration says otherwise. */
const someoneElse = (sender: IntegrationSender | undefined) =>
  sender && sender.isCurrentUser !== true
    ? readMessageSender({ ...sender, isCurrentUser: false })
    : undefined;

function sharedRun(run: IntegrationRun): SharedRun | undefined {
  const startedBy = someoneElse(run.startedBy);
  const people = new Map<string, MessageSender>();
  for (const person of [startedBy, ...(run.participants ?? []).map(someoneElse)])
    if (person && !people.has(identity(person))) people.set(identity(person), person);
  if (!people.size) return undefined;
  const who = digest([...people.keys()].sort().join("\n"));
  return {
    confirmation: `${digest(String(run.id))}-${who}`,
    ...(startedBy ? { startedBy } : null),
    joinedBy: [...people.values()].filter((person) => person !== startedBy),
  };
}
const sameRun = (left: string, right: string) => left.split("-")[0] === right.split("-")[0];

/**
 * Whose work Stop would end, followed at the moment the integration reports it, like
 * trackRunningTurns. Cake handles the same events later, when someone may already have joined.
 */
export function trackSharedRun() {
  let current: IntegrationRun | undefined;
  let known = false;
  const report = ({ run, streaming, activeTurnIds }: IntegrationSnapshot) => {
    known = true;
    current = streaming || activeTurnIds?.length ? run : undefined;
  };
  return {
    /** False until the integration has described the session once. */
    known: () => known,
    report,
    observe(event: IntegrationObservation) {
      if (event.type === "snapshot" || event.type === "snapshot-updated") report(event.snapshot);
      else if (event.type === "streaming" && !event.streaming) current = undefined;
    },
    /**
     * Returns the run that may be ended now, or refuses. Other people's work needs the
     * confirmation of exactly this run with exactly these people. A confirmation of a run that
     * is over never ends the one that followed it, not even the user's own.
     */
    admit(confirmation: string | undefined): Pick<IntegrationRun, "id"> | undefined {
      const shared = current && sharedRun(current);
      if (confirmation !== shared?.confirmation) {
        if (confirmation !== undefined && !(shared && sameRun(confirmation, shared.confirmation)))
          throw new SessionRuntimeError({
            operation: "stop",
            message: "The run you confirmed has already ended, so nothing was stopped.",
          });
        if (shared)
          throw new SessionRuntimeError({
            operation: "stop",
            message: `Nothing was stopped, because other people are using this run. ${describeSharedRun(shared, JSON.stringify)} Stopping it ends their work too. To stop it anyway, repeat the command with confirmSharedRun: "${shared.confirmation}".`,
            sharedRun: shared,
          });
      }
      return current && { id: current.id };
    },
  };
}
