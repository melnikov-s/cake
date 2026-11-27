import { batch, createContext, observable } from "r-state-tree";

const MAX_URL_BYTES = 8 * 1024 * 1024;
const MAX_URLS = 128;

type ReadyImage = { status: "ready"; src: string };

/** Window-owned cache of reloadable data URLs. Mounted expanded rows pin their pixels.
 * A pin can exceed either budget; releasing it immediately makes those pixels evictable. */
export class TranscriptAttachmentImageCache {
  private readonly ready = observable(new Map<string, ReadyImage>());
  private readonly pins = new Map<string, number>();
  private bytes = 0;

  constructor(
    private readonly maxBytes = MAX_URL_BYTES,
    private readonly maxEntries = MAX_URLS,
  ) {}

  image(key: string) {
    return this.ready.get(key);
  }

  remember(key: string, src: string) {
    batch(() => {
      this.remove(key);
      this.ready.set(key, { status: "ready", src });
      this.bytes += src.length; // data URL prefix and base64 are ASCII; no decoded pixels counted.
      this.trim();
    });
  }

  pin(key: string) {
    this.pins.set(key, (this.pins.get(key) ?? 0) + 1);
    return () => {
      const count = this.pins.get(key);
      if (count === undefined) return; // owner disposed before the view's cleanup
      if (count > 1) this.pins.set(key, count - 1);
      else {
        this.pins.delete(key);
        batch(() => this.trim());
      }
    };
  }

  clearOwner(prefix: string) {
    batch(() => {
      for (const key of this.pins.keys()) if (key.startsWith(prefix)) this.pins.delete(key);
      for (const key of this.ready.keys()) if (key.startsWith(prefix)) this.remove(key);
    });
  }

  private remove(key: string) {
    const image = this.ready.get(key);
    if (!image) return;
    this.bytes -= image.src.length;
    this.ready.delete(key);
  }

  private trim() {
    for (const key of this.ready.keys()) {
      if (this.bytes <= this.maxBytes && this.ready.size <= this.maxEntries) break;
      if (!this.pins.has(key)) this.remove(key);
    }
  }
}

export const TranscriptAttachmentImageCacheContext =
  createContext<TranscriptAttachmentImageCache>();
