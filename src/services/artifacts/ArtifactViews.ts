import { Context, Effect, Layer } from "effect";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import type {
  ArtifactOpenView,
  ArtifactViewing,
  ArtifactViewingReport,
} from "../../contracts/artifacts/artifact-viewing";
import { ClientConnections } from "../clients/ClientConnections";

/** Disposable window projections. Artifact identities and execution live elsewhere. */
export class ArtifactViews extends Context.Service<
  ArtifactViews,
  {
    readonly report: (connectionId: number, report: ArtifactViewingReport) => Effect.Effect<void>;
    readonly read: (callingWindow?: number) => Effect.Effect<ArtifactViewing>;
    /** The open views of one artifact that offer tools. */
    readonly withTools: (
      lineageId: ArtifactLineageId,
    ) => Effect.Effect<ReadonlyArray<ArtifactOpenView>>;
  }
>()("cake/services/artifacts/ArtifactViews") {}

export const ArtifactViewsLive = Layer.effect(
  ArtifactViews,
  Effect.gen(function* () {
    const connections = yield* ClientConnections;
    const views = new Map<number, ArtifactViewingReport>();
    yield* Effect.addFinalizer(() => Effect.sync(() => views.clear()));
    const connected = () => {
      for (const connectionId of views.keys())
        if (connections.kind(connectionId) === undefined) views.delete(connectionId);
      return [...views].sort(([left], [right]) => left - right);
    };
    return ArtifactViews.of({
      report: Effect.fn("ArtifactViews.report")((connectionId, report) =>
        Effect.sync(() => {
          if (connections.kind(connectionId) === undefined) return;
          views.set(connectionId, report);
        }),
      ),
      read: Effect.fn("ArtifactViews.read")((callingWindow) =>
        Effect.sync(() => ({
          windows: connected().map(([connectionId, { navigation, visible, active }]) => ({
            connectionId,
            navigation,
            visible,
            ...(active && { active }),
          })),
          ...(callingWindow === undefined ? null : { callingWindow }),
        })),
      ),
      withTools: Effect.fn("ArtifactViews.withTools")((lineageId) =>
        Effect.sync(() =>
          connected().flatMap(([connectionId, report]) =>
            (report.views ?? [])
              .filter((view) => view.lineageId === lineageId)
              .map((view) => ({ connectionId, ...view })),
          ),
        ),
      ),
    });
  }),
);
