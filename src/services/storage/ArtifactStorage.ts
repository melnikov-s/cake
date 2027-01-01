import { Context, type Effect } from "effect";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import type {
  ArtifactCatalog,
  ArtifactDigest,
  ArtifactLineage,
  ArtifactLineageId,
  ArtifactLink,
  ArtifactLinkTarget,
  ArtifactRevision,
  ArtifactRevisionMetadata,
  ArtifactRevisionNumber,
} from "../../contracts/artifacts/artifact-lineage";
import type {
  ArtifactStorageError,
  ArtifactPublicationConflict,
} from "../../contracts/storage/artifact-storage-errors";

import type {
  ArtifactState,
  ArtifactStateReplacement,
  ArtifactStagedState,
  ArtifactStateChange,
  ArtifactStateConflict,
  ArtifactStateError,
  ArtifactStateSince,
  ArtifactStateViewUpdate,
} from "../../contracts/artifacts/artifact-state";

interface PublishArtifactRevision {
  /** Initial placement; later publication preserves the lineage's placement. */
  readonly global?: boolean;
  readonly stagedState?: ArtifactStagedState;
  readonly lineageId: ArtifactLineageId;
  readonly expectedLatestRevision: number;
  readonly snapshot: CakeArtifactV1;
  readonly workingDirectory: string;
  readonly restoredFromRevision?: ArtifactRevisionNumber;
  /** Cards that show the previous revision move to this one. */
  readonly inPlace?: boolean;
}

interface ArtifactCatalogSnapshot {
  readonly catalog: ArtifactCatalog;
  readonly token: string;
}

export interface ArtifactCollectionInput {
  readonly expectedCatalogToken: string;
  readonly survivingSessionIds: ReadonlyArray<string>;
  readonly survivingFamilyIds: ReadonlyArray<string>;
  readonly transcriptLineageIds: ReadonlyArray<ArtifactLineageId>;
}

interface ArtifactCollectionStats {
  readonly skipped: boolean;
  readonly lineagesRemoved: number;
  readonly revisionsRemoved: number;
  readonly linksRemoved: number;
  readonly blobsRemoved: number;
}

interface ResolvedArtifactLink {
  readonly revision: ArtifactRevision;
  readonly link: ArtifactLink;
  readonly latestRevision: ArtifactRevisionNumber;
}

type ArtifactLineageHead = Pick<
  ArtifactLineage,
  "id" | "global" | "createdAt" | "latestRevision"
> & {
  readonly latest: ArtifactRevisionMetadata;
};

export interface ArtifactStorageService {
  readonly readState: (
    lineageId: ArtifactLineageId,
  ) => Effect.Effect<ArtifactState, ArtifactStorageError>;
  readonly replaceState: (
    input: ArtifactStateReplacement,
  ) => Effect.Effect<ArtifactState, ArtifactStorageError | ArtifactStateConflict>;
  /**
   * Applies edits that were written for `expectedVersion` to the current state. They also go
   * through on a newer one, as long as nobody else changed the same places meanwhile.
   */
  readonly updateState: (input: ArtifactStateViewUpdate) => Effect.Effect<
    {
      readonly state: ArtifactState;
      readonly changes: readonly ArtifactStateChange[];
    },
    ArtifactStorageError | ArtifactStateConflict | ArtifactStateError
  >;
  /** The state for a reader that has `knownVersion`: only the edits since then, if possible. */
  readonly stateSince: (
    state: ArtifactState,
    knownVersion: number | undefined,
  ) => Effect.Effect<ArtifactStateSince>;
  readonly publish: (
    input: PublishArtifactRevision,
  ) => Effect.Effect<
    ArtifactRevision,
    ArtifactStorageError | ArtifactPublicationConflict | ArtifactStateConflict
  >;
  /** Publishes revision one and its initial reachability link in one catalog mutation. */
  readonly publishWithLink: (
    input: PublishArtifactRevision,
    link: ArtifactLink,
  ) => Effect.Effect<
    ArtifactRevision,
    ArtifactStorageError | ArtifactPublicationConflict | ArtifactStateConflict
  >;
  readonly read: (
    lineageId: ArtifactLineageId,
    revision?: ArtifactRevisionNumber,
  ) => Effect.Effect<ArtifactRevision | undefined, ArtifactStorageError>;
  readonly listRevisions: (
    lineageId: ArtifactLineageId,
  ) => Effect.Effect<ReadonlyArray<ArtifactRevision>, ArtifactStorageError>;
  readonly putLink: (link: ArtifactLink) => Effect.Effect<void, ArtifactStorageError>;
  readonly removeLink: (
    target: ArtifactLinkTarget,
    lineageId: ArtifactLineageId,
  ) => Effect.Effect<void, ArtifactStorageError>;
  /** Select links synchronously and resolve their blobs/metadata from one locked catalog snapshot. */
  readonly resolveLinks: (
    selectLinks: (links: ReadonlyArray<ArtifactLink>) => ReadonlyArray<ArtifactLink>,
  ) => Effect.Effect<ReadonlyArray<ResolvedArtifactLink>, ArtifactStorageError>;
  readonly removeTargetLinks: (
    target: ArtifactLinkTarget,
  ) => Effect.Effect<void, ArtifactStorageError>;
  readonly catalog: () => Effect.Effect<ArtifactCatalog, ArtifactStorageError>;
  /** Read-only list projection; not an authority for mutations or reachability. */
  readonly listLineageHeads: () => Effect.Effect<
    ReadonlyArray<ArtifactLineageHead>,
    ArtifactStorageError
  >;
  readonly setArtifactGlobal: (
    lineageId: ArtifactLineageId,
    global: boolean,
  ) => Effect.Effect<void, ArtifactStorageError>;
  /** Explicitly deletes all revisions, links and mutable state, regardless of reachability. */
  readonly deleteArtifact: (
    lineageId: ArtifactLineageId,
  ) => Effect.Effect<void, ArtifactStorageError>;
  readonly collectionSnapshot: () => Effect.Effect<ArtifactCatalogSnapshot, ArtifactStorageError>;
  /** Atomically drops metadata only when the catalog still matches the verified snapshot. */
  readonly collectUnreachable: (
    input: ArtifactCollectionInput,
  ) => Effect.Effect<ArtifactCollectionStats, ArtifactStorageError>;
  readonly deleteBlobIfOrphaned: (
    digest: ArtifactDigest,
  ) => Effect.Effect<boolean, ArtifactStorageError>;
}

export class ArtifactStorage extends Context.Service<ArtifactStorage, ArtifactStorageService>()(
  "cake/services/storage/ArtifactStorage",
) {}
