import type { ExtensionFactory, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentTools } from "@earendil-works/pi-ai";

/** The tools that the copied conversation declares. A fork offers exactly these: a provider's
 * cached prefix begins with the tool list. */
export const recordedTools = (manager: SessionManager) =>
  getCurrentTools(
    manager
      .getBranch()
      .flatMap((entry) =>
        entry.type === "message" && entry.message.role === "system" ? [entry.message] : [],
      ),
  ).map(({ name }) => name);

const writingTools = new Set(["edit", "write"]);

/** The tools stay on offer, because the parent's prompt lists them. */
export const readOnlyForkExtension: ExtensionFactory = (pi) => {
  pi.on("tool_call", ({ toolName }) =>
    writingTools.has(toolName)
      ? {
          block: true,
          reason: `This session is read-only, so ${toolName} is refused. Report the change you would make instead.`,
        }
      : undefined,
  );
};
