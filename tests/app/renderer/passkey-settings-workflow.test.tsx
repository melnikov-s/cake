/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Passkeys } from "../../../src/contracts/desktop/passkeys";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsPasskeys } from "../../../src/renderer/components/settings-passkeys";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const origin = "https://laptop.tailnet.ts.net";
const phone = { id: "phone", name: "iPhone", origin, addedAt: 1, works: true };
const expires = Date.now() + 300_000;
const url = `${origin}/auth/passkey/setup#secret-code`;

function setup(
  list: Passkeys["passkeys"] = [],
  { serving = true, stopped = false, unreadable = false } = {},
) {
  const startPasskeySetup = vi.fn<Client["desktopSharing"]["startPasskeySetup"]>(async () => ({
    url,
    expires,
  }));
  const cancelPasskeySetup = vi.fn<Client["desktopSharing"]["cancelPasskeySetup"]>(async () => {});
  const renamePasskey = vi.fn<Client["desktopSharing"]["renamePasskey"]>(async () => {});
  const removePasskey = vi.fn<Client["desktopSharing"]["removePasskey"]>(async () => {});
  const fixture = createRendererStoreFixture({
    client: {
      desktopSharing: { startPasskeySetup, cancelPasskeySetup, renamePasskey, removePasskey },
    },
  });
  const sharing = fixture.root.settingsStore.desktopSharing;
  const preferences = { bind: "127.0.0.1", port: 4317, publicOrigin: origin };
  sharing.apply({ status: serving ? "serving" : "disabled", ...preferences, preferences });
  const apply = (change: Partial<Passkeys>) =>
    act(async () => sharing.passkeys.apply({ passkeys: list, unreadable, ...change }));
  sharing.passkeys.apply({ passkeys: list, unreadable });
  render(<SettingsPasskeys sharing={sharing} newSignInsStopped={stopped} />);
  return {
    ...fixture,
    apply,
    startPasskeySetup,
    cancelPasskeySetup,
    renamePasskey,
    removePasskey,
    user: userEvent.setup(),
  };
}
const addButton = () => screen.getByRole("button", { name: "Add a device" });
const code = () => screen.queryByRole("img", { name: "Code that adds one device" });

it("shows the code once, says which device it added and lets the owner name it", async () => {
  using f = setup();
  await f.user.click(addButton());
  const dialog = within(screen.getByRole("dialog", { name: "Add a device" }));
  await waitFor(() => expect(code()).not.toBeNull());
  await f.apply({ setupExpires: expires });
  expect(dialog.getByText(/It opens laptop\.tailnet\.ts\.net\./)).toBeDefined();
  // The secret is only in the picture.
  expect(document.body.textContent).not.toContain("secret-code");
  // The device used the code and has a passkey now.
  await f.apply({ passkeys: [phone] });
  expect(code()).toBeNull();
  const added = within(screen.getByRole("dialog", { name: "iPhone added" }));
  await f.user.click(added.getByRole("button", { name: "Rename" }));
  // A used code needs no cancelling.
  expect(f.cancelPasskeySetup).not.toHaveBeenCalled();
  const name = screen.getByRole("textbox", { name: "Passkey name" });
  await f.user.clear(name);
  await f.user.type(name, " My phone {enter}");
  expect(f.renamePasskey).toHaveBeenCalledExactlyOnceWith({ id: "phone", name: "My phone" });
  expect(dialog.queryByRole("textbox")).toBeNull();
});

it("cancels the code when the owner closes the dialog, even before the code arrived", async () => {
  using f = setup();
  await f.user.click(addButton());
  await waitFor(() => expect(code()).not.toBeNull());
  await f.user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(f.cancelPasskeySetup).toHaveBeenCalledTimes(1);

  let arrive!: (setup: { url: string; expires: number }) => void;
  f.startPasskeySetup.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
  await f.user.click(addButton());
  await f.user.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => arrive({ url, expires }));
  expect(f.cancelPasskeySetup).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("takes the code away when it stops working, and offers a new one", async () => {
  using f = setup([phone]);
  await f.user.click(addButton());
  await waitFor(() => expect(code()).not.toBeNull());
  await f.apply({ setupExpires: expires });
  await f.apply({});
  expect(screen.getByText("This code no longer works.")).toBeDefined();
  expect(code()).toBeNull();
  await f.user.click(screen.getByRole("button", { name: "Show a new code" }));
  await waitFor(() => expect(code()).not.toBeNull());
  expect(f.startPasskeySetup).toHaveBeenCalledTimes(2);
});

it("says why it can't show a code", async () => {
  using f = setup();
  f.startPasskeySetup.mockRejectedValueOnce(new Error("Turn on browser sharing first."));
  await f.user.click(addButton());
  expect(await screen.findByText("Turn on browser sharing first.")).toBeDefined();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("removes a passkey only after the owner confirms, and says when it was the last way in", async () => {
  using f = setup([phone]);
  const ask = async () => {
    await f.user.click(screen.getByRole("button", { name: "Remove iPhone" }));
    return within(screen.getByRole("alertdialog", { name: "Remove iPhone?" }));
  };
  const first = await ask();
  expect(first.getByText(/signs out every browser that signed in with it/)).toBeDefined();
  expect(first.getByText(/Nobody can sign in then/)).toBeDefined();
  await f.user.click(first.getByRole("button", { name: "Cancel" }));
  expect(f.removePasskey).not.toHaveBeenCalled();
  await f.apply({ passkeys: [phone, { ...phone, id: "ipad", name: "iPad" }] });
  const second = await ask();
  expect(second.queryByText(/Nobody can sign in then/)).toBeNull();
  await f.user.click(second.getByRole("button", { name: "Remove" }));
  expect(f.removePasskey).toHaveBeenCalledExactlyOnceWith({ id: "phone" });
});

it("shows which passkeys belong to an earlier address", () => {
  using _ = setup([{ ...phone, origin: "https://old.example", works: false }]);
  expect(screen.getByText("Doesn’t work")).toBeDefined();
  expect(screen.getByText("Made for https://old.example. Add this device again.")).toBeDefined();
});

it.each([
  [{ serving: false }, /turn on browser sharing/],
  [{ stopped: true }, /allow new sign-ins again/],
])("says what is missing before a device can be added: %o", (options, reason) => {
  using _ = setup([], options);
  expect(addButton()).toHaveProperty("disabled", true);
  expect(screen.getByText(reason)).toBeDefined();
});

it("says that no passkey works when the saved file can't be read", () => {
  using _ = setup([], { unreadable: true });
  expect(screen.getByText(/can’t read the saved passkeys/)).toBeDefined();
});
