import { expect, it } from "vitest";
import { TranscriptAttachmentImageCache } from "../../../../src/renderer/stores/TranscriptAttachmentImageCache";

it("limits ready URL count across owners and keeps an image pinned until all its viewers release", () => {
  const cache = new TranscriptAttachmentImageCache(10_000, 2);
  const src = "data:image/png;base64,AAAA";
  const releaseFirst = cache.pin("one/first");
  const releaseSecond = cache.pin("one/first");
  cache.remember("one/first", src);
  cache.remember("two/second", src);
  cache.remember("two/third", src);
  expect(cache.image("two/second")).toBeUndefined();
  expect(cache.image("two/third")?.src).toBe(src);
  releaseFirst();
  cache.remember("three/fourth", src);
  expect(cache.image("two/third")).toBeUndefined();
  expect(cache.image("one/first")?.src).toBe(src);
  releaseSecond();
  cache.remember("two/fifth", src);
  expect(cache.image("one/first")).toBeUndefined();
  expect(cache.image("three/fourth")?.src).toBe(src);
  expect(cache.image("two/fifth")?.src).toBe(src);
  cache.clearOwner("three/");
  expect(cache.image("three/fourth")).toBeUndefined();
  expect(cache.image("two/fifth")?.src).toBe(src);
});
