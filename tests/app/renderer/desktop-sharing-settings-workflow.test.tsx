/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  defaultDesktopSharingPreferences,
  type DesktopSharingPreferences,
  type DesktopSharingState,
} from "../../../src/contracts/desktop/desktop-sharing-data";
import type { Passkeys } from "../../../src/contracts/desktop/passkeys";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsDesktopSharingSection } from "../../../src/renderer/components/settings-desktop-sharing-section";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const disabled = (preferences: DesktopSharingPreferences): DesktopSharingState => ({
  status: "disabled",
  ...preferences,
  preferences,
});
function setup(initial = defaultDesktopSharingPreferences(), saveFailure = false) {
  let persisted = initial;
  const save = vi.fn<Client["desktopSharing"]["updatePreferences"]>(
    async ({ ownerConfirmed: _, ...preferences }) => {
      if (saveFailure) throw new Error("Could not save browser sharing preferences");
      persisted = preferences;
      return disabled(persisted);
    },
  );
  const configure = vi.fn<Client["desktopSharing"]["configure"]>(
    async ({ enabled, ownerConfirmed: _, ...preferences }) => ({
      ...disabled(preferences),
      status: enabled ? "serving" : "disabled",
      port: enabled && preferences.port === 0 ? 54321 : preferences.port,
    }),
  );
  const fixture = createRendererStoreFixture({
    client: { desktopSharing: { updatePreferences: save, configure } },
  });
  const sharing = fixture.root.settingsStore.desktopSharing;
  sharing.apply(disabled(initial));
  const view = render(<SettingsDesktopSharingSection sharing={sharing} />);
  return {
    ...fixture,
    sharing,
    save,
    configure,
    user: userEvent.setup(),
    persisted: () => persisted,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("saves HTTPS origin, bind and port while off and hydrates a fresh window without writing defaults", async () => {
  let preferences: DesktopSharingPreferences;
  {
    using f = setup({ bind: "127.0.0.1", port: 4317, publicOrigin: "https://old.example" });
    const origin = screen.getByRole("textbox", { name: "Internet address" });
    expect(origin).toHaveProperty("value", "https://old.example");
    expect(f.save).not.toHaveBeenCalled();
    await f.user.clear(origin);
    await f.user.click(origin);
    await f.user.paste("https://laptop.tailnet.ts.net:8443");
    const port = screen.getByRole("textbox", { name: "Browser sharing port" });
    await f.user.clear(port);
    await f.user.paste("0");
    const bind = screen.getByRole("textbox", { name: "Browser sharing bind address" });
    await f.user.clear(bind);
    await f.user.paste("127.0.0.2");
    await waitFor(() =>
      expect(f.save).toHaveBeenLastCalledWith(
        {
          bind: "127.0.0.2",
          port: 0,
          publicOrigin: "https://laptop.tailnet.ts.net:8443",
        },
        expect.anything(),
      ),
    );
    expect(f.configure).not.toHaveBeenCalled();
    preferences = f.persisted();
  }
  using fresh = setup(preferences);
  expect(screen.getByRole("textbox", { name: "Internet address" })).toHaveProperty(
    "value",
    preferences.publicOrigin,
  );
  expect(screen.getByRole("textbox", { name: "Browser sharing port" })).toHaveProperty(
    "value",
    "0",
  );
  expect(screen.getByRole("textbox", { name: "Browser sharing bind address" })).toHaveProperty(
    "value",
    "127.0.0.2",
  );
  expect(
    screen.getByRole("switch", { name: "Enable browser sharing" }).getAttribute("aria-checked"),
  ).toBe("false");
  expect(fresh.save).not.toHaveBeenCalled();
});

it("does not replace port zero with the assigned listener port on enable/disable", async () => {
  using f = setup({ bind: "127.0.0.1", port: 0 });
  const toggle = screen.getByRole("switch", { name: "Enable browser sharing" });
  await f.user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByRole("textbox", { name: "Browser sharing port" })).toHaveProperty(
    "value",
    "0",
  );
  await f.user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(f.configure).toHaveBeenLastCalledWith(
    { enabled: false, bind: "127.0.0.1", port: 0 },
    expect.anything(),
  );
});

it("configures Google sign-in, saves account removals while serving, and displays the public URL QR code", async () => {
  using f = setup({ bind: "127.0.0.1", port: 4317, publicOrigin: "https://laptop.tailnet.ts.net" });
  await f.user.click(screen.getByRole("switch", { name: "Google sign-in" }));
  await f.user.type(
    screen.getByRole("textbox", { name: "Google web client ID" }),
    "personal.apps.googleusercontent.com",
  );
  const accounts = screen.getByRole("textbox", { name: "Allowed Google accounts" });
  await f.user.type(accounts, "owner@gmail.com{enter}guest@gmail.com");
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(screen.getByRole("button", { name: "Save allowed accounts" }));
  const approval = within(screen.getByRole("alertdialog"));
  expect(approval.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "owner@gmail.com",
    "guest@gmail.com",
  ]);
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(approval.getByRole("button", { name: "Give full access" }));
  await waitFor(() =>
    expect(f.persisted().google?.allowedEmails).toEqual(["owner@gmail.com", "guest@gmail.com"]),
  );
  await f.user.click(screen.getByRole("button", { name: "Google setup" }));
  expect(screen.getByText("https://laptop.tailnet.ts.net/auth/google/callback")).toBeDefined();
  f.configure.mockImplementation(async ({ enabled, ...preferences }) => ({
    ...disabled(preferences),
    status: enabled ? "serving" : "disabled",
    url: "https://laptop.tailnet.ts.net/",
  }));
  await f.user.click(screen.getByRole("switch", { name: "Enable browser sharing" }));
  const qr = await screen.findByRole("img", { name: "Scan to open Cake" });
  expect(qr.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
  expect(screen.getByRole("textbox", { name: "Remote access URL" })).toHaveProperty(
    "value",
    "https://laptop.tailnet.ts.net/",
  );
  f.save.mockImplementation(async (preferences) => ({
    ...disabled(preferences),
    status: "serving",
    url: "https://laptop.tailnet.ts.net/",
  }));
  await f.user.clear(accounts);
  await f.user.type(accounts, "owner@gmail.com");
  await f.user.click(screen.getByRole("button", { name: "Save allowed accounts" }));
  await waitFor(() =>
    expect(f.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        google: {
          clientId: "personal.apps.googleusercontent.com",
          allowedEmails: ["owner@gmail.com"],
        },
      }),
      expect.anything(),
    ),
  );
  expect(
    screen.getByRole("switch", { name: "Enable browser sharing" }).getAttribute("aria-checked"),
  ).toBe("true");
});

it("can switch off sharing despite an incomplete Google-account draft", async () => {
  using f = setup({
    bind: "127.0.0.1",
    port: 4317,
    publicOrigin: "https://laptop.tailnet.ts.net",
    google: {
      clientId: "personal.apps.googleusercontent.com",
      allowedEmails: ["owner@gmail.com"],
    },
  });
  const toggle = screen.getByRole("switch", { name: "Enable browser sharing" });
  await f.user.click(toggle);
  await f.user.clear(screen.getByRole("textbox", { name: "Allowed Google accounts" }));
  await f.user.type(
    screen.getByRole("textbox", { name: "Allowed Google accounts" }),
    "incomplete@",
  );
  await f.user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(f.configure).toHaveBeenLastCalledWith(
    expect.objectContaining({
      enabled: false,
      google: {
        clientId: "personal.apps.googleusercontent.com",
        allowedEmails: ["owner@gmail.com"],
      },
    }),
    expect.anything(),
  );
});

it("keeps newer incomplete drafts through older save replies and reports failed persistence", async () => {
  using f = setup();
  let complete: (state: DesktopSharingState) => void = () => {};
  f.save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const origin = screen.getByRole("textbox", { name: "Internet address" });
  await f.user.click(origin);
  await f.user.paste("https://first.example");
  await f.user.clear(origin);
  await f.user.paste("https://"); // Not a setting until valid.
  await act(async () => {
    complete(disabled({ bind: "127.0.0.1", port: 4317, publicOrigin: "https://first.example" }));
  });
  expect(origin).toHaveProperty("value", "https://");
  await act(async () => {
    f.sharing.apply(disabled({ bind: "127.0.0.1", port: 4317 }));
  });
  expect(origin).toHaveProperty("value", "https://");
  expect(f.sharing.saving).toBe(false);
  f.save.mockRejectedValueOnce(new Error("Disk unavailable"));
  await f.user.clear(origin);
  expect(await screen.findByText("Disk unavailable")).toBeDefined();
  expect(origin).toHaveProperty("value", "");
});

const protectedPreferences: DesktopSharingPreferences = {
  bind: "127.0.0.1",
  port: 4317,
  publicOrigin: "https://laptop.tailnet.ts.net",
  google: { clientId: "personal.apps.googleusercontent.com", allowedEmails: ["owner@gmail.com"] },
};

const passkey = {
  id: "phone",
  name: "iPhone",
  origin: "https://laptop.tailnet.ts.net",
  addedAt: 1,
  works: true,
};
const passkeys = (...list: Passkeys["passkeys"]): Passkeys => ({
  passkeys: list,
  unreadable: false,
});

it("shares without the internet address, and so without sign-in, only after the owner confirms", async () => {
  using f = setup(protectedPreferences);
  const status = () => screen.getByRole("status").textContent;
  const toggle = screen.getByRole("switch", { name: "Enable browser sharing" });
  await f.user.click(screen.getByRole("switch", { name: "Google sign-in" }));
  await f.user.clear(screen.getByRole("textbox", { name: "Internet address" }));
  // Connection fields save as they are typed, which must not take the unconfirmed change along.
  await f.user.type(screen.getByRole("textbox", { name: "Browser sharing port" }), "0");
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(toggle);
  const dialog = within(screen.getByRole("alertdialog", { name: "Share without sign-in?" }));
  expect(
    dialog.getByText(/anyone on your network who reaches Cake can run commands/),
  ).toBeDefined();
  await f.user.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(f.configure).not.toHaveBeenCalled();
  expect(status()).toBe("Off");

  await f.user.click(toggle);
  await f.user.click(screen.getByRole("button", { name: "Share without sign-in" }));
  await waitFor(() => expect(status()).toContain("Serving without sign-in"));
  expect(f.configure).toHaveBeenCalledExactlyOnceWith(
    { enabled: true, bind: "127.0.0.1", port: 43170, ownerConfirmed: true },
    expect.anything(),
  );
  expect(screen.getByText(/Sharing runs without sign-in/)).toBeDefined();
});

it("names the passkeys that stop working and those that work again before it saves another address", async () => {
  using f = setup(protectedPreferences);
  const tablet = { id: "tablet", name: "iPad", origin: "https://new.example", works: false };
  await act(async () => f.sharing.passkeys.apply(passkeys(passkey, { ...passkey, ...tablet })));
  const address = screen.getByRole("textbox", { name: "Internet address" });
  await f.user.clear(address);
  await f.user.type(address, "https://new.example");
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(screen.getByRole("button", { name: "Save changes" }));
  const dialog = within(screen.getByRole("alertdialog", { name: "Change the internet address?" }));
  expect(dialog.getByText(/These stop working: iPhone\. .* work again .*: iPad\./)).toBeDefined();
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(dialog.getByRole("button", { name: "Change address" }));
  await waitFor(() => expect(f.persisted().publicOrigin).toBe("https://new.example"));
});

it("says who can still sign in before it turns Google off", async () => {
  using f = setup(protectedPreferences);
  const off = async () => {
    await f.user.click(screen.getByRole("button", { name: "Save changes" }));
    return within(screen.getByRole("alertdialog", { name: "Turn off Google sign-in?" }));
  };
  await f.user.click(screen.getByRole("switch", { name: "Google sign-in" }));
  const nobody = await off();
  expect(nobody.getByText(/nobody can sign in until you add a device/)).toBeDefined();
  await f.user.click(nobody.getByRole("button", { name: "Cancel" }));
  await act(async () => f.sharing.passkeys.apply(passkeys(passkey)));
  const dialog = await off();
  expect(dialog.getByText(/Only these passkeys can: iPhone\./)).toBeDefined();
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(dialog.getByRole("button", { name: "Turn off Google" }));
  await waitFor(() => expect(f.persisted().google).toBeUndefined());
  expect(f.persisted().publicOrigin).toBe("https://laptop.tailnet.ts.net");
});

it("counts only passkeys of the new address when Google goes off with the old one", async () => {
  using f = setup(protectedPreferences);
  const tablet = { id: "tablet", name: "iPad", origin: "https://new.example", works: false };
  await act(async () => f.sharing.passkeys.apply(passkeys(passkey)));
  const address = screen.getByRole("textbox", { name: "Internet address" });
  await f.user.clear(address);
  await f.user.type(address, "https://new.example");
  await f.user.click(screen.getByRole("switch", { name: "Google sign-in" }));
  const ask = async () => {
    await f.user.click(screen.getByRole("button", { name: "Save changes" }));
    return within(screen.getByRole("alertdialog", { name: "Change who can sign in?" }));
  };
  const nobody = await ask();
  expect(nobody.getByText(/These stop working: iPhone\./)).toBeDefined();
  expect(nobody.getByText(/nobody can sign in until you add a device/)).toBeDefined();
  // Only as one that stops working.
  expect(nobody.getAllByText(/iPhone/)).toHaveLength(1);
  await f.user.click(nobody.getByRole("button", { name: "Cancel" }));

  await act(async () => f.sharing.passkeys.apply(passkeys(passkey, { ...passkey, ...tablet })));
  const dialog = await ask();
  expect(dialog.getByText(/These stop working: iPhone\. .* work again .*: iPad\./)).toBeDefined();
  expect(
    dialog.getByText(/Google accounts can no longer sign in\. Only these passkeys can: iPad\./),
  ).toBeDefined();
  expect(dialog.getAllByText(/iPhone/)).toHaveLength(1);
  expect(f.save).not.toHaveBeenCalled();
  await f.user.click(dialog.getByRole("button", { name: "Change all" }));
  await waitFor(() => expect(f.persisted().publicOrigin).toBe("https://new.example"));
  expect(f.persisted().google).toBeUndefined();
});

it("says that nobody can sign in while neither Google nor a passkey is set up", async () => {
  using f = setup({ bind: "127.0.0.1", port: 4317, publicOrigin: "https://laptop.tailnet.ts.net" });
  await f.user.click(screen.getByRole("switch", { name: "Enable browser sharing" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^Serving — /));
  await act(async () => f.sharing.passkeys.apply(passkeys({ ...passkey, works: false })));
  expect(screen.getByText(/Nobody can sign in yet/)).toBeDefined();
  await act(async () => f.sharing.passkeys.apply(passkeys(passkey)));
  expect(screen.queryByText(/Nobody can sign in yet/)).toBeNull();
});

it("shares with saved sign-in settings without asking or warning", async () => {
  using f = setup(protectedPreferences);
  await f.user.click(screen.getByRole("switch", { name: "Enable browser sharing" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/^Serving — /));
  expect(screen.queryByText(/Sharing runs without sign-in/)).toBeNull();
  expect(f.configure).toHaveBeenCalledExactlyOnceWith(
    { ...protectedPreferences, enabled: true },
    expect.anything(),
  );
});
