import { Effect, Layer } from "effect";
import { SavedImages } from "../../../src/services/filesystem/SavedImages";
import { MessageBoardStorage } from "../../../src/services/storage/MessageBoardStorage";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";

export const fakeSavedImages = () =>
  Layer.succeed(SavedImages, { copyOf: (path) => path, saveFrom: () => Effect.void });

/** Nothing links to an image: no Workboard entries, side chats or saved copies. */
export const noLinkedImages = () =>
  Layer.mergeAll(
    fakeSavedImages(),
    Layer.mock(MessageBoardStorage, { entries: () => Effect.succeed([]) }),
    Layer.mock(ReviewStorage, {
      listDiscussionRecords: () => Effect.succeed([]),
      agentSessionDirectory: () => "/reviews/agent",
      reviewContextPath: () => "/reviews/context.md",
      discussionParentContextPath: () => "/reviews/discussion.md",
    }),
  );
