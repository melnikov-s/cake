import { Clock, Effect, Option, Schema } from "effect";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { SESSION_TITLE_MAX_LENGTH } from "../../contracts/conversations/session-contract";
import { withoutWidgetNote } from "../../contracts/widgets/widget-message";
import { readSessionWebUrl } from "../../contracts/integrations/session-web-url";
import type { IntegrationSnapshot } from "../../integration-sdk";
import type { SessionBindingStorage } from "../storage/SessionBindingStorage";
import type { CakeSessionRuntimes } from "./CakeSessionRuntimes";
import { run, runtimeError } from "./commands";
import type { IntegrationRegistry } from "./IntegrationRegistry";
import { integrationMessages } from "./projection";

type Attach = NonNullable<CakeSessionRuntimes["Service"]["attach"]>;

const title = (value: string | undefined) => {
  const line = value?.trim().split("\n", 1)[0]?.trim();
  return line ? line.slice(0, SESSION_TITLE_MAX_LENGTH) : undefined;
};

/** What to call a session nobody has named: its own title, or the first thing the user said. */
export function snapshotTitle(value: IntegrationSnapshot) {
  const first = integrationMessages(value).find((message) => message.role === "user")?.text;
  return (
    title(value.title) ??
    title(first && withoutWidgetNote(parseCrossSessionMessage(first)?.text ?? first))
  );
}

/** Sidebar metadata seeded from one cold snapshot. The live session keeps it current. */
function attachedMetadata(integration: string, nativeRef: string, value: IntegrationSnapshot) {
  const messages = integrationMessages(value);
  const times = [
    ...messages.map((message) => message.timestamp),
    ...(value.parts ?? []).map((part) => (part.kind === "text" ? part.requestedAt : undefined)),
  ]
    .filter((time): time is number => time !== undefined && Number.isFinite(time) && time > 0)
    .map(Math.floor);
  const model = value.model;
  const webUrl = readSessionWebUrl(value.webUrl);
  // A named integration's model is recorded only when the snapshot names one exactly.
  const configuration =
    model?.provider && model.modelId
      ? Schema.decodeUnknownOption(SessionChatConfiguration)({
          integration,
          provider: model.provider,
          modelId: model.modelId,
          thinkingLevel: "off",
          fastMode: false,
          ...(model.options ? { options: model.options } : null),
        })
      : Option.none();
  return {
    name: snapshotTitle(value) ?? title(nativeRef) ?? nativeRef,
    messageCount: messages.length,
    ...(webUrl ? { webUrl } : null),
    ...(times.length ? { createdAt: Math.min(...times), modifiedAt: Math.max(...times) } : null),
    ...(Option.isSome(configuration) ? { configuration: configuration.value } : null),
  };
}

/** Validate an existing external reference with `history.inspect` only: no live client,
 * no `submit`. A second attach of the same reference returns the first Cake session. */
export const makeAttach = (
  registry: IntegrationRegistry["Service"],
  storage: SessionBindingStorage["Service"],
): Attach =>
  Effect.fn("Integrations.attach")(
    function* ({ integration: id, nativeRef, workingDirectory, sessionDirectory }) {
      const integration = yield* registry.get(id);
      if (integration === (yield* registry.get()))
        return yield* runtimeError("attach", "Attach requires an installed custom integration");
      const key = { integration: id, nativeRef, workingDirectory };
      const existing = yield* storage.findAttached(key);
      if (existing) return { sessionId: existing.sessionId, attached: false };
      const history = integration.history;
      if (!history)
        return yield* runtimeError(
          "attach",
          `${integration.name} cannot attach existing sessions: it does not implement history.inspect`,
        );
      const sessionId = crypto.randomUUID();
      const snapshot = yield* run("attach", () =>
        history.inspect({ sessionId, integrationId: id, nativeRef }, workingDirectory),
      );
      if (!snapshot)
        return yield* runtimeError(
          "attach",
          `${integration.name} has no session ${nativeRef} in this project`,
        );
      const { createdAt, ...metadata } = attachedMetadata(id, nativeRef, snapshot);
      const bound = yield* storage.bindUnique({
        ...key,
        ...metadata,
        sessionId,
        sessionDirectory,
        createdAt: createdAt ?? (yield* Clock.currentTimeMillis),
      });
      return { sessionId: bound.sessionId, attached: bound.sessionId === sessionId };
    },
    Effect.mapError((error) => runtimeError("attach", error)),
  );
