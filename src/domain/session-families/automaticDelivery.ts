import type { ConversationSnapshot } from "../../contracts/conversations/session-contract";

/** Existing sessions predate declarations. For a named integration the absence of a
 * capability is not permission to synthesize a queue or interrupt a running turn. */
export function supportsDelivery(
  snapshot: Pick<ConversationSnapshot, "integration" | "integrationCapabilities">,
  mode: "queue" | "steer",
) {
  return (
    snapshot.integrationCapabilities?.[mode] ??
    (!snapshot.integration || snapshot.integration === "pi")
  );
}
