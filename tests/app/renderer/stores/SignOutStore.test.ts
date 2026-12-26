/** @vitest-environment jsdom */
import { createStore, mount } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import { MessageOutboxStore } from "../../../../src/renderer/stores/MessageOutboxStore";
import { SignOutStore } from "../../../../src/renderer/stores/SignOutStore";
import { createRendererStoreFixture } from "../renderer-store-fixture";
import { browserStorage } from "../../../helpers/browserStorage";
import { hostConnection } from "../../../helpers/hostConnection";

afterEach(() => vi.unstubAllGlobals());

it("stays signed in and keeps waiting messages when Cake cannot be reached", async () => {
  const browser = browserStorage();
  const never = () => new Promise<never>(() => undefined);
  const outbox = mount(
    createStore(MessageOutboxStore, {
      connection: hostConnection(false),
      storage: browser.storage,
      send: never,
      check: never,
      withdraw: never,
      connectionLost: () => true,
    }),
  );
  void outbox.deliver({
    operation: "sessionChats.prompt",
    sessionId: "chat",
    input: { text: "Hello" },
  });
  using fixture = createRendererStoreFixture({ client: { outbox } });
  const store: SignOutStore = fixture.root.settingsStore.signOut;
  const request = vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });
  vi.stubGlobal("fetch", request);
  await store.request();
  expect(store.unsent).toBe(1);
  expect(request).not.toHaveBeenCalled();
  await store.confirm();
  expect(store.error).toBe("Can't reach Cake, so you are still signed in.");
  expect(browser.saved()).toHaveLength(1);
});
