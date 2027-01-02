import { Effect, Layer, Stream } from "effect";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import { unstubbed } from "./unstubbed";

type Service = ManagedWorktrees["Service"];

/** No managed checkouts: queries find nothing; operations that need a checkout are unstubbed. */
const neutralManagedWorktrees = (): Service => ({
  records: () => Effect.succeed([]),
  observeLandingQueue: () => Stream.never,
  observe: () => Stream.never,
  createCheckout: () => unstubbed("ManagedWorktrees.createCheckout"),
  awaitSetup: () => Effect.void,
  status: () => Effect.succeed(undefined),
  headState: () => Effect.succeed(undefined),
  prepareLanding: () => unstubbed("ManagedWorktrees.prepareLanding"),
  releaseLanding: () => Effect.void,
  setResolveAfterLanding: () => unstubbed("ManagedWorktrees.setResolveAfterLanding"),
  land: () => unstubbed("ManagedWorktrees.land"),
  cancelLanding: () => Effect.void,
  rebase: () => unstubbed("ManagedWorktrees.rebase"),
  undoCreation: () => unstubbed("ManagedWorktrees.undoCreation"),
  discard: () => unstubbed("ManagedWorktrees.discard"),
  cleanupResolved: () => Effect.succeed(false),
  inspectResolvedCleanup: () => Effect.succeed(false),
  restoreResolved: () => Effect.succeed(undefined),
  proposeSquashMessage: () => Effect.void,
  repositoryIdentity: (projectPath) => Effect.succeed(projectPath),
  batchTarget: () => unstubbed("ManagedWorktrees.batchTarget"),
  replayInBatch: () => unstubbed("ManagedWorktrees.replayInBatch"),
  repairBatch: () => unstubbed("ManagedWorktrees.repairBatch"),
  recordCombinedCommit: () => unstubbed("ManagedWorktrees.recordCombinedCommit"),
  batchChanges: () => unstubbed("ManagedWorktrees.batchChanges"),
  checkOutBatch: () => unstubbed("ManagedWorktrees.checkOutBatch"),
  checkBatch: () => unstubbed("ManagedWorktrees.checkBatch"),
  resumeCheck: () => unstubbed("ManagedWorktrees.resumeCheck"),
  stopCheck: () => Effect.void,
  isComputerAwake: Effect.succeed(true),
  keepCheckLogs: () => Effect.void,
  runInBatch: () => unstubbed("ManagedWorktrees.runInBatch"),
  runAfterMerge: () => unstubbed("ManagedWorktrees.runAfterMerge"),
  publishBatch: () => unstubbed("ManagedWorktrees.publishBatch"),
  recoverBatch: () => unstubbed("ManagedWorktrees.recoverBatch"),
  discardBatch: () => unstubbed("ManagedWorktrees.discardBatch"),
});

export const fakeManagedWorktrees = (overrides: Partial<Service> = {}) =>
  Layer.succeed(
    ManagedWorktrees,
    ManagedWorktrees.of({ ...neutralManagedWorktrees(), ...overrides }),
  );
