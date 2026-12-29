import { toSnapshot, type StoreSnapshot } from "r-state-tree";
import { expect, it } from "vitest";
import { createRendererStoreFixture } from "../renderer-store-fixture";

/** Window state as Cake saved it while Mod+Shift+6 was the default. */
const savedBefore = (shortcut: string): StoreSnapshot => ({
  state: {},
  children: {
    screenCaptureStore: { state: { shortcut, maxDimension: 1024, autoOpenNote: false } },
  },
});

function open(snapshot?: StoreSnapshot) {
  return createRendererStoreFixture({
    snapshot,
    client: { electron: { configureScreenCapture: async () => {} } },
  });
}

const save = (window: ReturnType<typeof open>): StoreSnapshot =>
  JSON.parse(JSON.stringify(toSnapshot(window.root)));

it("starts a new profile with Mod+Shift+8", () => {
  using window = open();
  expect(window.root.screenCaptureStore.shortcut).toBe("Mod+Shift+8");
});

it("moves a saved old default to Mod+Shift+8 and keeps the other capture settings", () => {
  using window = open(savedBefore("Mod+Shift+6"));
  expect(window.root.screenCaptureStore).toMatchObject({
    shortcut: "Mod+Shift+8",
    maxDimension: 1024,
    autoOpenNote: false,
  });
  using reopened = open(save(window));
  expect(reopened.root.screenCaptureStore.shortcut).toBe("Mod+Shift+8");
});

it.each(["Mod+Shift+9", ""])("keeps the saved custom shortcut %j", (shortcut) => {
  using window = open(savedBefore(shortcut));
  expect(window.root.screenCaptureStore.shortcut).toBe(shortcut);
});

it.each([
  ["a new profile", undefined],
  ["a moved profile", savedBefore("Mod+Shift+6")],
  ["a custom profile", savedBefore("Mod+Shift+9")],
])("keeps Mod+Shift+6 when someone chooses it again in %s", (_name, snapshot) => {
  using window = open(snapshot);
  window.root.screenCaptureStore.setShortcut("Mod+Shift+6");
  using reopened = open(save(window));
  expect(reopened.root.screenCaptureStore.shortcut).toBe("Mod+Shift+6");
});
