import { Store, batch, observable } from "r-state-tree";
import type { AttachmentContent } from "../../contracts/conversations/attachment-reference-control";
import { ClientContext } from "./context/ClientContext";
import {
  TranscriptAttachmentImageCache,
  TranscriptAttachmentImageCacheContext,
} from "./TranscriptAttachmentImageCache";

type LoadState = { status: "loading" } | { status: "unavailable"; error: string };

export type TranscriptAttachmentImagesStoreProps =
  | { sessionId(): string | undefined }
  | { read(referenceId: string, signal: AbortSignal): Promise<AttachmentContent> };

/** Read pixels under the conversation's vault authority. The window cache only owns
 * reloadable URLs; inline and unsent images never go through it. */
export class TranscriptAttachmentImagesStore extends Store<TranscriptAttachmentImagesStoreProps> {
  private readonly loads = observable(new Map<string, LoadState>());
  private readonly owner = `${crypto.randomUUID()}/`;
  private imageCache: TranscriptAttachmentImageCache | undefined;

  private cacheForWrite() {
    if (this.imageCache) return this.imageCache;
    // Isolated Store trees (without a RootStore) still get a bounded cache.
    const cache =
      TranscriptAttachmentImageCacheContext.consume(this) ?? new TranscriptAttachmentImageCache();
    const owner = this.owner;
    this.signal.addEventListener("abort", () => cache.clearOwner(owner), { once: true });
    return (this.imageCache = cache);
  }

  image(referenceId: string) {
    return this.imageCache?.image(this.owner + referenceId) ?? this.loads.get(referenceId);
  }

  private remember(referenceId: string, mimeType: string, data: string) {
    batch(() => {
      this.loads.delete(referenceId);
      this.cacheForWrite().remember(this.owner + referenceId, `data:${mimeType};base64,${data}`);
    });
  }

  /** Retain for the lifetime of an expanded transcript row, loading only on a miss. `storedBy` is
   * the conversation that has the image, if it can be another one than this. */
  retain(referenceId: string, storedBy?: string) {
    const release = this.cacheForWrite().pin(this.owner + referenceId);
    void this.load(referenceId, storedBy);
    return release;
  }

  private async load(referenceId: string, storedBy?: string) {
    const props: TranscriptAttachmentImagesStoreProps = this.props;
    const sessionId = "sessionId" in props ? (storedBy ?? props.sessionId()) : undefined;
    if (("sessionId" in props && !sessionId) || this.image(referenceId)) return;
    this.loads.set(referenceId, { status: "loading" });
    try {
      const content =
        "read" in props
          ? await props.read(referenceId, this.signal)
          : await ClientContext.consume(this)!.sessionChats.readAttachment(
              { sessionId: sessionId!, reference: referenceId },
              { signal: this.signal },
            );
      if (this.signal.aborted || this.loads.get(referenceId)?.status !== "loading") return;
      if (content.kind !== "image") throw new Error("Attachment is not a supported image");
      this.remember(referenceId, content.mimeType, content.data);
    } catch (error) {
      if (this.signal.aborted || this.loads.get(referenceId)?.status !== "loading") return;
      this.loads.set(referenceId, {
        status: "unavailable",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
