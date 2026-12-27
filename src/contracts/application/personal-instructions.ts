import type { ApplicationState } from "./application-data";

/** Permanent chats retain their shared guidance in cakeChatPreferences.instructions.
 * Automations have their own role and receive only universal guidance.
 * Private subagents are delegated work, never heirs to the parent’s user/chat scope. A read-only one
 * that starts fresh gets none of this: its task says all it needs.
 */
export function personalInstructions(
  state: ApplicationState,
  scope: "user" | "delegated" | "global",
): string {
  const scoped =
    scope === "user"
      ? state.userSessionInstructions
      : scope === "delegated"
        ? state.delegatedSessionInstructions
        : "";
  return [
    state.globalCustomInstructions.trim() &&
      `## Personal global instructions\n\n${state.globalCustomInstructions.trim()}`,
    scoped.trim() && `## Personal ${scope}-session instructions\n\n${scoped.trim()}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
