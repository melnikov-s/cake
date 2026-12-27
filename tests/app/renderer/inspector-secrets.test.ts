/** @vitest-environment jsdom */
import { createInspector } from "r-state-tree/devtools";
import { expect, it } from "vitest";
import { inspectorOptions } from "../../../src/renderer/dev/inspector-options";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const code = "made-up-setup-code";
const link = `https://laptop.tailnet.ts.net/auth/setup#${code}`;

it("keeps the link that adds a device from the inspector", async () => {
  using f = createRendererStoreFixture({
    client: {
      desktopSharing: {
        startPasskeySetup: async () => ({ url: link, expires: 1_900_000_000_000 }),
      },
    },
  });
  const { passkeys } = f.root.settingsStore.desktopSharing;
  passkeys.apply({ passkeys: [], unreadable: false });
  const inspector = createInspector(inspectorOptions);
  try {
    const { rootId } = inspector.registerRoot("RootStore", f.root);
    await passkeys.add();
    // The dialog itself has it.
    expect(passkeys.adding?.setup?.url).toBe(link);
    const store = ["settingsStore", "desktopSharing", "passkeys"];
    const read = (path: string[]) =>
      JSON.stringify(
        inspector.query({
          op: "inspect",
          rootId,
          path,
          depth: 5,
          maxEntries: 500,
          evaluateComputeds: true,
        }),
      );
    // The inspector does reach the dialog.
    expect(read(store)).toContain('"adding"');
    for (const path of [store, [...store, "adding"]]) expect(read(path)).not.toContain(code);
    for (const field of [["setup"], ["setup", "url"]])
      expect(() => read([...store, "adding", ...field])).toThrow("Redacted");
  } finally {
    inspector.dispose();
  }
});
