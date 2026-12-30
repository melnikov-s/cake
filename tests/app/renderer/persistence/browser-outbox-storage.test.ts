/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { browserOutboxStorage } from "../../../../src/renderer/persistence/outbox-storage";

it("reacquires ownership after bfcache, then releases the Web Lock and listeners on disposal", async () => {
  // File storage can be unavailable independently of text storage.
  vi.stubGlobal("indexedDB", {
    open() {
      const result = { error: new Error("disabled"), onerror: () => {} };
      queueMicrotask(() => result.onerror());
      return result;
    },
  });
  const locks: Promise<void>[] = [];
  const request = vi.fn((_name: string, _options: LockOptions, run: () => Promise<void>) => {
    const held = run();
    locks.push(held);
    return held;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  try {
    const owner = new AbortController();
    const drop = vi.fn();
    const storage = browserOutboxStorage({ get: vi.fn(), restore: vi.fn() }, "fixture");
    storage.connect({ signal: owner.signal, take: vi.fn(), drop });
    expect(request).toHaveBeenCalledOnce();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    await locks[0];
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(request).toHaveBeenCalledTimes(2);
    const remove = () =>
      window.dispatchEvent(
        new StorageEvent("storage", { key: "cake.browser.message.test", newValue: null }),
      );
    remove();
    expect(drop).toHaveBeenCalledOnce();
    owner.abort();
    await locks[1];
    remove();
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(drop).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
