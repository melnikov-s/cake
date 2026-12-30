/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { noSourceUpdate } from "../../../src/contracts/application/source-update";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

const devices = {
  iPad: ["(hover: none)", "(pointer: coarse)", "(any-pointer: coarse)"],
  // Safari then reports the trackpad first, and the touch screen only as another pointer.
  "iPad with a trackpad": ["(hover: hover)", "(pointer: fine)", "(any-pointer: coarse)"],
  mouse: ["(hover: hover)", "(pointer: fine)", "(any-pointer: fine)"],
};

/** The browser app at iPad size: no width query of the phone or narrow layout matches. */
function use(device: keyof typeof devices) {
  document.documentElement.dataset.host = "browser";
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.split(", ").some((query) => devices[device].includes(query)),
    addEventListener() {},
    removeEventListener() {},
  }));
}

const saved = { autoHide: true, layout: "full", previousLayout: "dynamic" } as const;

function openApp() {
  const setLeftToolbarPreferences = vi.fn(async () => defaultApplicationState());
  const app = renderAppShellNavigation({ workspaces: { setLeftToolbarPreferences } });
  act(() =>
    app.root.settingsStore.applyApplicationState(1, {
      ...defaultApplicationState(),
      leftToolbar: saved,
    }),
  );
  return { ...app, setLeftToolbarPreferences, [Symbol.dispose]: () => app[Symbol.dispose]() };
}

const updateButton = (app: ReturnType<typeof openApp>) => {
  act(() =>
    app.root.sourceUpdateStore.apply({
      ...noSourceUpdate,
      update: { status: "available", commits: 1 },
    }),
  );
  return screen.getByRole("button", { name: "Update Cake, 1 new commit" });
};
const rail = () => screen.getByRole("navigation", { name: "Projects and global utilities" });
const edge = () => document.querySelector('[data-slot="project-rail-edge"]');
const messageBox = () => screen.findByRole("combobox", { name: "Message" });
const frames = () =>
  act(async () => {
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise((resolve) => requestAnimationFrame(resolve));
  });

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.host;
  vi.unstubAllGlobals();
});

describe.each(["iPad", "iPad with a trackpad"] as const)("%s", (device) => {
  beforeEach(() => use(device));

  it("opens and closes the sidebar with the menu button, whatever Auto-hide is saved", async () => {
    using app = openApp();
    expect(edge()).toBeNull();
    expect(rail().dataset.revealed).toBe("false");
    expect(rail().hasAttribute("inert")).toBe(true);

    await app.user.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(rail().dataset.revealed).toBe("true");
    expect(rail().hasAttribute("inert")).toBe(false);
    expect(within(rail()).getByRole("button", { name: "Settings" })).toBeTruthy();

    await app.user.click(screen.getByRole("button", { name: "Close navigation" }));
    expect(rail().dataset.revealed).toBe("false");

    await app.user.click(screen.getByRole("button", { name: "Open navigation" }));
    await app.user.click(document.querySelector('[data-slot="project-rail-scrim"]')!);
    expect(rail().dataset.revealed).toBe("false");
  });

  it("offers an update as an icon next to the menu button", () => {
    using app = openApp();
    const update = updateButton(app);
    expect(update.previousElementSibling).toBe(
      screen.getByRole("button", { name: "Open navigation" }),
    );
    expect(update.textContent).toBe("");
  });

  it("does not offer Auto-hide in Settings and keeps the saved choice", async () => {
    using app = openApp();
    await app.user.click(screen.getByRole("button", { name: "Open navigation" }));
    await app.user.click(within(rail()).getByRole("button", { name: "Settings" }));
    await app.user.click(await screen.findByRole("button", { name: "Appearance" }));
    const toolbar = within(await screen.findByRole("group", { name: "Left toolbar" }));
    expect(toolbar.getByLabelText("Recent conversations")).toBeTruthy();
    expect(toolbar.queryByRole("switch", { name: "Auto-hide" })).toBeNull();
    expect(app.root.settingsStore.appearance.leftToolbar.preferences).toEqual(saved);
    expect(app.setLeftToolbarPreferences).not.toHaveBeenCalled();
  });

  it("leaves the message box alone until it is tapped", async () => {
    using app = openApp();
    await frames();
    for (const session of ["alpha", "beta"]) {
      await app.selectSession(session);
      const input = await messageBox();
      await frames();
      expect(document.activeElement).not.toBe(input);
    }
    const draft = app.root.workspaceSession!.conversationSessionStore.composerStore.draftStore;
    // A closed panel asks for focus, and a draft moved here asks for it explicitly.
    for (const explicit of [false, true]) {
      act(() => draft.requestFocus({ explicit }));
      await frames();
      expect(document.activeElement).not.toBe(await messageBox());
    }
    await app.user.click(await messageBox());
    expect(document.activeElement).toBe(await messageBox());
    await app.selectSession("alpha");
    await frames();
    expect(document.activeElement).not.toBe(await messageBox());
  });
});

describe("a device with a mouse", () => {
  beforeEach(() => use("mouse"));

  it("offers an update in the title bar while the sidebar is hidden", () => {
    using app = openApp();
    const update = updateButton(app);
    expect(update.closest('[data-slot="shell-workspace-controls"]')).not.toBeNull();
    expect(update.textContent).toBe("Update");
  });

  it("still hides the sidebar, reveals it at the edge and offers the choice", async () => {
    using app = openApp();
    expect(screen.queryByRole("button", { name: "Open navigation" })).toBeNull();
    expect(rail().dataset.revealed).toBe("false");
    fireEvent.pointerEnter(edge()!);
    expect(rail().dataset.revealed).toBe("true");
    fireEvent.pointerLeave(rail());
    expect(rail().dataset.revealed).toBe("false");

    await app.user.click(within(rail()).getByRole("button", { name: "Settings" }));
    await app.user.click(await screen.findByRole("button", { name: "Appearance" }));
    expect(screen.getByRole("switch", { name: "Auto-hide" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("still focuses the message box when switching sessions", async () => {
    using app = openApp();
    for (const session of ["alpha", "beta"]) {
      await app.selectSession(session);
      const input = await messageBox();
      await waitFor(() => expect(document.activeElement).toBe(input));
    }
  });
});
