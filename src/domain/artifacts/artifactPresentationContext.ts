import { Effect, Option, Schema } from "effect";
import {
  SessionChatError,
  type SessionChatPromptInput,
} from "../../contracts/conversations/conversation-data";
import { addArtifactPresentationReminder } from "../../contracts/artifacts/artifact-presentation-context";
import {
  addStandaloneArtifactsReminder,
  isStandaloneView,
} from "../../contracts/artifacts/standalone-artifacts-context";
import { ArtifactStableRef, formatArtifactRef } from "../../contracts/artifacts/artifact-lineage";
import { ArtifactViews } from "../../services/artifacts/ArtifactViews";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import * as artifactWorkflows from "./artifactWorkflows";

/** What the user has open outside the chat, as far as this chat may use it. */
const standaloneArtifacts = Effect.fn("ArtifactPresentationContext.standaloneArtifacts")(function* (
  sessionId: string,
) {
  const storage = yield* Effect.serviceOption(ArtifactStorage);
  const views = yield* Effect.serviceOption(ArtifactViews);
  if (Option.isNone(storage) || Option.isNone(views)) return undefined;
  const { windows } = yield* views.value.read();
  const open = new Map(
    windows
      .flatMap(({ visible }) => visible)
      .filter(isStandaloneView)
      .map((view) => [formatArtifactRef(view), view.surface] as const),
  );
  const linked = yield* Effect.forEach(open, ([exactRef, surface]) =>
    artifactWorkflows.resolveEffectiveReference(sessionId, exactRef).pipe(
      Effect.map(({ revision: { snapshot } }) => ({
        title: snapshot.title ?? null,
        type: snapshot.kind,
        exactRef,
        surface,
      })),
      // Not linked to this chat. artifacts.viewing still names it.
      Effect.option,
    ),
  ).pipe(Effect.provideService(ArtifactStorage, storage.value));
  return linked.flatMap(Option.toArray);
});

/** Validate the owning conversation and use normal linked-artifact access, never grant by ID. */
export const prepareInput = Effect.fn("ArtifactPresentationContext.prepareInput")(function* (
  input: SessionChatPromptInput,
  body: string,
) {
  if (input.crossSession || input.artifactPresentation === undefined || /^[!/]/.test(input.text))
    return body;
  const view = input.artifactPresentation;
  const standalone = yield* standaloneArtifacts(input.sessionId);
  // Each session leaves out what its agent already knows, which only the session can tell.
  const text = standalone ? addStandaloneArtifactsReminder(body, standalone) : body;
  if (view === null) return addArtifactPresentationReminder(text, null);
  if (view.sessionId !== input.sessionId)
    return yield* new SessionChatError({
      operation: "artifactPresentation",
      message: "Artifact presentation belongs to another conversation",
    });
  const storage = yield* Effect.serviceOption(ArtifactStorage);
  if (Option.isNone(storage))
    return yield* new SessionChatError({
      operation: "artifactPresentation",
      message: "Artifact access is unavailable",
    });
  const exactRef = yield* Schema.decodeUnknownEffect(ArtifactStableRef)(
    `cake://artifact/${view.artifactId}@r${view.revision}`,
  );
  const { revision } = yield* artifactWorkflows
    .resolveEffectiveReference(input.sessionId, exactRef)
    .pipe(Effect.provideService(ArtifactStorage, storage.value));
  const artifact = revision.snapshot;
  return addArtifactPresentationReminder(text, {
    mode: "presentation",
    sessionId: input.sessionId,
    artifactId: artifact.id,
    revision: artifact.revision,
    title: artifact.title ?? null,
    type: artifact.kind,
    exactRef,
  });
});
