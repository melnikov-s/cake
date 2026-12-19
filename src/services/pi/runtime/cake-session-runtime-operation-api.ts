import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { Schema } from "effect";
import type { RuntimeOperationApi } from "../../../contracts/agent/cake-operation-api";
import { sessionOperationControls } from "../../agent/runtime/session-operation-controls";
import { crossSessionContextSnapshot } from "../../../contracts/conversations/cross-session-message";
import { jsonValueSchema, type JsonObject } from "../../../contracts/serialization/json-contract";
import { stripPresentationModeReminder } from "../../../contracts/conversations/presentation-mode-reminders";
import { stripResponseModeReminder } from "../../../contracts/conversations/response-mode-reminders";
import type { CakeSessionRuntimeOptions } from "./cake-session-runtime";
import type { CakeSessionRuntimeConfiguration } from "./cake-session-runtime-configuration";
import type { CakeSessionRuntimeContinuations } from "./cake-session-runtime-continuations";
import type { CakeSessionRuntimeCapabilities } from "./cake-session-runtime-capabilities";
import type { CakeSessionRuntimeTurnController } from "./cake-session-runtime-turn-controller";
import { textFromContent } from "./tool-projection";

/** The current-session Cake controls apply policy hooks to the same live Pi session. */
export function createCakeSessionRuntimeOperationApi(input: {
  options: CakeSessionRuntimeOptions;
  session: AgentSession;
  configuration: CakeSessionRuntimeConfiguration;
  continuations: CakeSessionRuntimeContinuations;
  capabilities: CakeSessionRuntimeCapabilities;
  turnController: CakeSessionRuntimeTurnController;
}): RuntimeOperationApi {
  const { options, session, configuration, continuations, capabilities, turnController } = input;
  const cakeSessionId = session.sessionManager.getSessionId();
  const currentContextSnapshot = () =>
    crossSessionContextSnapshot(session.getSessionStats().contextUsage);

  return {
    ...sessionOperationControls(
      options,
      configuration.resolveModelSelection,
      currentContextSnapshot,
      (result) => capabilities.recordAppControlResult(result, session),
    ),
    async info() {
      const firstUserMessage = session.sessionManager
        .getBranch()
        .flatMap((entry) =>
          entry.type === "message" && entry.message.role === "user"
            ? [
                stripResponseModeReminder(
                  stripPresentationModeReminder(textFromContent(entry.message.content)),
                ).trim(),
              ]
            : [],
        )
        .find(Boolean);
      const info: JsonObject = {
        sessionId: cakeSessionId,
        title: continuations.activeSessionTitle(),
        sessionFile: session.sessionFile ?? "",
        ...(firstUserMessage ? { firstUserMessage } : null),
        workspacePath: options.cwd,
        resolved: options.currentSessionControl?.resolved() ?? false,
        model: {
          provider: session.model?.provider ?? "unknown",
          id: session.model?.id ?? "unknown",
          reasoning: session.thinkingLevel,
        },
      };
      const family = (await options.currentSessionControl?.readPolicy())?.family;
      return Schema.decodeUnknownSync(jsonValueSchema)(
        family === undefined ? info : { ...info, family },
      );
    },
    usage() {
      const stats = session.getSessionStats();
      return Schema.decodeUnknownSync(jsonValueSchema)({
        inputTokens: stats.tokens.input,
        outputTokens: stats.tokens.output,
        cacheReadTokens: stats.tokens.cacheRead,
        cacheWriteTokens: stats.tokens.cacheWrite,
        reportedCostUsd: stats.cost,
        pricingCoverage: options.partialPricingCoverage
          ? "partial"
          : session.model
            ? "complete"
            : "unknown",
      });
    },
    contextStatus() {
      const { usedTokens: tokens, windowTokens: limit } = currentContextSnapshot();
      return Schema.decodeUnknownSync(jsonValueSchema)({
        tokens,
        limit,
        remaining: tokens === null || limit === null ? null : Math.max(0, limit - tokens),
        utilization: tokens === null || limit === null ? null : tokens / limit,
        measurement: "estimated",
      });
    },
    async compact(instructions) {
      await turnController.compact(instructions);
      await capabilities.reportAgentAction("compact");
      return { status: "compacted" };
    },
    async rename(title) {
      const committedTitle = await continuations.rename(title, true);
      return { sessionId: cakeSessionId, title: committedTitle };
    },
    async forkSession(input) {
      return continuations.scheduleFork(input);
    },
    setResolved: continuations.setResolved,
    setModel: configuration.setOperationModel,
  };
}
