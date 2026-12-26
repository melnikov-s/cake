import { Effect, Stream } from "effect";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import * as discussionSessions from "../../domain/discussion-sessions/discussionSessions";
import * as discussionSessionReferences from "../../domain/discussion-sessions/discussionSessionReferences";
import * as messageDelivery from "../../domain/conversations/messageDelivery";
import {
  DiscussionSessionAcceptedTurn,
  DiscussionSessionError,
} from "../../contracts/discussion-sessions/discussion-session-data";
import { DiscussionRpc } from "../protocol/DiscussionRpc";

export const discussionHandlers = DiscussionRpc.of({
  "discussionSessions.lookup": ({ sessionId }) =>
    Effect.map(discussionSessionReferences.lookup(sessionId), ({ reference }) => reference),
  "discussionSessions.observeMetadata": (input) =>
    Stream.unwrap(discussionSessions.observeMetadata(input)),
  "discussionSessions.observeCatalog": (input) =>
    Stream.unwrap(discussionSessions.observeCatalog(input)),
  "discussionSessions.list": (input) => discussionSessions.list(input),
  "discussionSessions.observeLifecycle": (target) =>
    Stream.unwrap(
      Effect.flatMap(RendererConnection, ({ connectionId }) =>
        discussionSessions.observeLifecycle(target, connectionId),
      ),
    ),
  "discussionSessions.observe": (target) =>
    Stream.unwrap(
      Effect.flatMap(RendererConnection, ({ connectionId }) =>
        discussionSessions.observe(target, connectionId),
      ),
    ),
  "discussionSessions.start": (input) =>
    Effect.flatMap(RendererConnection, ({ connectionId }) =>
      messageDelivery.deliverOnce(
        {
          operation: "discussionSessions.start",
          sessionId: input.parentSessionId,
          clientId: input.clientId,
        },
        {
          result: DiscussionSessionAcceptedTurn,
          withdrawn: (message) => new DiscussionSessionError({ operation: "start", message }),
        },
        discussionSessions.start(input, connectionId),
      ),
    ),
  "discussionSessions.sendReviewFeedback": ({ text, ...target }) =>
    Effect.flatMap(RendererConnection, () => discussionSessions.sendReviewFeedback(target, text)),
  "discussionSessions.merge": (target) => discussionSessions.merge(target),
  "discussionSessions.setResolved": ({ resolved, ...target }) =>
    discussionSessions.setResolved(target, resolved),
});
