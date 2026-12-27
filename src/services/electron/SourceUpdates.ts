import { Context, type Effect, type Stream } from "effect";
import type { SourceUpdateStatus } from "../../contracts/application/source-update";
import type { DesktopSharing } from "./DesktopSharing";

/** Updates a Cake that runs from a source checkout. Absent in every other Cake. Only the user starts
 * an update: this is offered to Cake's own windows and never as a tool. */
export class SourceUpdates extends Context.Service<
  SourceUpdates,
  {
    readonly observe: (connectionId: number) => Stream.Stream<SourceUpdateStatus>;
    /** Returns at once. Does nothing while an update runs or when nothing is newer. */
    readonly start: () => Effect.Effect<void>;
    /** Ends the start of this build: turns sharing on again if the build before it did, and tells
     * the launcher that Cake runs. Sharing serves this service to browsers, so it can't be a
     * dependency of it. Updates wait for this. */
    readonly settle: (sharing: DesktopSharing["Service"]) => Effect.Effect<void>;
    /** Cake restarts by itself, so nobody may be there to answer a question. */
    readonly restarting: () => boolean;
  }
>()("cake/services/electron/SourceUpdates") {}
