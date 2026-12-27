/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { SignedInBrowsers } from "../../../src/contracts/desktop/signed-in-browsers";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsSignedInBrowsers } from "../../../src/renderer/components/settings-signed-in-browsers";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const state: SignedInBrowsers = {
  browsers: [
    {
      id: "phone",
      account: "owner@gmail.com",
      device: "Safari on iPhone",
      signedInAt: 1,
      lastActiveAt: 2,
      connected: true,
      current: false,
    },
  ],
  history: [],
  newSignInsStopped: false,
};
function setup(signOutFailure?: Error) {
  const signOut = vi.fn<Client["signedInBrowsers"]["signOut"]>(async () => {
    if (signOutFailure) throw signOutFailure;
  });
  const allowNewSignIns = vi.fn<Client["desktopSharing"]["allowNewSignIns"]>(async () => {});
  const fixture = createRendererStoreFixture({
    client: { signedInBrowsers: { signOut }, desktopSharing: { allowNewSignIns } },
  });
  const store = fixture.root.settingsStore.signedInBrowsers;
  store.apply(state);
  render(<SettingsSignedInBrowsers store={store} onHost required />);
  return { ...fixture, store, signOut, allowNewSignIns, user: userEvent.setup() };
}

it("signs nobody out until the question is answered, and asks about new sign-ins each time", async () => {
  using f = setup();
  const ask = () => f.user.click(screen.getByRole("button", { name: "Sign out Safari on iPhone" }));
  await ask();
  await f.user.click(screen.getByRole("checkbox", { name: "Also stop new sign-ins" }));
  await f.user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(f.signOut).not.toHaveBeenCalled();
  await ask();
  await f.user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(f.signOut).toHaveBeenCalledExactlyOnceWith({ browserId: "phone", stopNewSignIns: false });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("says when signing out failed", async () => {
  using f = setup(new Error("Cake couldn't save it."));
  await f.user.click(screen.getByRole("button", { name: "Sign out Safari on iPhone" }));
  await f.user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText("Cake couldn't save it.")).toBeTruthy();
});
