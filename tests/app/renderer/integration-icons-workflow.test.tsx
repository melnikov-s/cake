/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IntegrationPluginInfo } from "../../../src/contracts/integrations/plugins";
import type { Client } from "../../../src/renderer/client/Client";
import { ConversationNavigator } from "../../../src/renderer/components/conversation-navigator";
import { ProjectComposerHeader } from "../../../src/renderer/components/project-composer-header";
import { ProjectRail } from "../../../src/renderer/components/project-rail";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { IntegrationIcon } from "../../../src/renderer/components/ui/integration-icon";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

afterEach(cleanup);

const image = { mimeType: "image/png", data: "aWNvbg==" } as const;
const pi = { id: "pi", name: "Pi", builtin: true };
const aquifer: IntegrationPluginInfo = {
  id: "aquifer",
  name: "Aquifer",
  builtin: false,
  icon: "lake",
};
const claude: IntegrationPluginInfo = {
  id: "cake.claude",
  name: "Claude",
  builtin: true,
  enabled: true,
};
const project = projectRecord({ path: "/project", name: "Project" });
const iconIn = (element: Element | null | undefined) =>
  element?.querySelector('[data-slot="integration-icon"]') ?? undefined;
const kind = (element: Element | null | undefined) => iconIn(element)?.getAttribute("data-icon");

describe("IntegrationIcon", () => {
  it("draws Cake's own icon or decodes an image, and shows a plug for a missing or broken one", () => {
    const view = render(<IntegrationIcon integration={{ name: "Aquifer", icon: "lake" }} />);
    expect(screen.getByRole("img", { name: "Aquifer" }).getAttribute("data-icon")).toBe("lake");
    view.rerender(<IntegrationIcon integration={{ name: "Aquifer", icon: image }} />);
    const picture = view.container.querySelector("img");
    expect(picture?.getAttribute("src")).toBe("data:image/png;base64,aWNvbg==");
    fireEvent.error(picture!);
    expect(kind(view.container)).toBe("fallback");
    // Another image gets its own chance.
    view.rerender(<IntegrationIcon integration={{ name: "Aquifer", icon: { ...image } }} />);
    expect(kind(view.container)).toBe("image");
    view.rerender(<IntegrationIcon integration={{ name: "Aquifer" }} />);
    expect(kind(view.container)).toBe("fallback");
    expect(screen.getByRole("img", { name: "Aquifer" })).toBeTruthy();
  });
});

describe("integration icons", () => {
  it("chooses, replaces and resets an icon in Settings, and keeps the old one when that fails", async () => {
    const user = userEvent.setup();
    const setIcon = vi
      .fn<Client["integrationPlugins"]["setIcon"]>()
      .mockRejectedValueOnce(new Error("Disk full"))
      .mockImplementation(async ({ icon }) => [
        pi,
        icon === null || "path" in Object(icon)
          ? aquifer
          : { ...aquifer, icon: icon === "waves" ? "waves" : image, iconChosen: true },
      ]);
    const chooseAttachments = vi
      .fn<Client["filesystem"]["chooseAttachments"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { kind: "image", name: "a.svg", mimeType: "image/svg+xml", data: "" },
      ])
      .mockResolvedValueOnce([{ kind: "image", name: "a.png", ...image }]);
    using f = createRendererStoreFixture({
      client: {
        integrationPlugins: { list: async () => [pi, aquifer], setIcon },
        filesystem: { chooseAttachments },
      },
    });
    const { root } = f;
    root.settingsStore.selectPage("integrations");
    await root.modelCatalogStore.integrations.load();
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    const trigger = screen.getByRole("button", { name: "Choose icon for Aquifer" });
    // Pi sessions carry no icon, so there is nothing to choose.
    expect(screen.queryByRole("button", { name: "Choose icon for Pi" })).toBeNull();
    expect(kind(trigger)).toBe("lake");
    await user.click(trigger);
    const picker = within(screen.getByRole("dialog", { name: "Icon for Aquifer" }));
    expect(picker.getByRole("button", { name: "Lake" }).getAttribute("aria-pressed")).toBe("true");
    expect(picker.queryByRole("button", { name: "Reset" })).toBeNull();

    await user.click(picker.getByRole("button", { name: "Waves" }));
    expect(await screen.findByText("Disk full")).toBeTruthy();
    expect(kind(trigger)).toBe("lake");
    await user.click(picker.getByRole("button", { name: "Waves" }));
    await waitFor(() => expect(kind(trigger)).toBe("waves"));
    expect(screen.queryByText("Disk full")).toBeNull();

    const chooseImage = picker.getByRole("button", { name: "Choose image…" });
    await user.click(chooseImage); // Canceled.
    await user.click(chooseImage);
    expect(await screen.findByText("Choose a PNG, JPEG, GIF, or WebP image")).toBeTruthy();
    expect(kind(trigger)).toBe("waves");
    await user.click(chooseImage);
    await waitFor(() => expect(kind(trigger)).toBe("image"));
    await user.click(picker.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(kind(trigger)).toBe("lake"));
    expect(setIcon.mock.calls.map(([input]) => input)).toEqual([
      { id: "aquifer", icon: "waves" },
      { id: "aquifer", icon: "waves" },
      { id: "aquifer", icon: image },
      { id: "aquifer", icon: null },
    ]);
  });

  it("marks integration sessions, and only those, in the session list, rail and composer bar", async () => {
    let entries: IntegrationPluginInfo[] = [pi, aquifer, claude];
    const list = vi.fn<Client["integrationPlugins"]["list"]>(async () => entries);
    const sessions = [
      {
        ...sessionSummary({ sessionId: "cloud", projectPath: "/project" }),
        integration: "aquifer",
      },
      {
        ...sessionSummary({ sessionId: "local", projectPath: "/project" }),
        integration: "cake.claude",
      },
      { ...sessionSummary({ sessionId: "gone", projectPath: "/project" }), integration: "removed" },
      sessionSummary({ sessionId: "plain", projectPath: "/project" }),
    ];
    using f = createRendererStoreFixture({
      projects: [project],
      sessions,
      client: { integrationPlugins: { list } },
      snapshot: {
        state: {},
        children: {
          appShellStore: {
            state: {
              navigationVersion: 4,
              recentVisits: sessions.map(({ sessionId }) => ({ sessionId, title: sessionId })),
            },
            children: {},
          },
        },
      },
    });
    const { root } = f;
    const opened = sessions.map(({ sessionId }) =>
      root.sessionRegistry.load(sessionId, "/project"),
    );
    const surfaces = (bars: typeof opened) => (
      <StoreProvider store={root}>
        <ProjectRail />
        <ConversationNavigator projectPath="/project" />
        {bars.map((session) => (
          <div key={session.sessionId} data-testid={`bar-${session.sessionId}`}>
            <ProjectComposerHeader session={session} />
          </div>
        ))}
      </StoreProvider>
    );
    const view = render(surfaces([]));
    using _view = unmountOnDispose(view);
    // Every row asks for the names; one request answers them all.
    await waitFor(() => expect(root.modelCatalogStore.integrations.loaded).toBe(true));
    expect(list).toHaveBeenCalledTimes(1);
    view.rerender(surfaces(opened));
    const places = (sessionId: string) => [
      kind(view.container.querySelector(`.session-item[data-session-id="${sessionId}"]`)),
      kind(screen.getByRole("button", { name: `Open ${sessionId} in Project` })),
      kind(screen.getByTestId(`bar-${sessionId}`)),
    ];
    expect(places("cloud")).toEqual(["lake", "lake", "lake"]);
    expect(places("local")).toEqual(["fallback", "fallback", "fallback"]);
    expect(places("gone")).toEqual(["fallback", "fallback", "fallback"]);
    expect(places("plain")).toEqual([undefined, undefined, undefined]);
    expect(screen.getByTestId("bar-local").textContent).toBe("Claude");

    // The screenshot destination menu runs in its own window, so it is told which icons to show.
    expect(root.screenCaptureStore.destinations.integrations).toEqual({
      aquifer: { name: "Aquifer", icon: "lake" },
      "cake.claude": { name: "Claude" },
      removed: { name: "removed" },
    });

    // Another window's change arrives as a new listing.
    entries = [pi, { ...aquifer, icon: image, iconChosen: true }, { ...claude, icon: "spark" }];
    await act(async () => root.modelCatalogStore.integrations.load());
    expect(places("cloud")).toEqual(["image", "image", "image"]);
    expect(places("local")).toEqual(["spark", "spark", "spark"]);
  });

  it("marks a recent session after a restart, before the session list has been opened", async () => {
    using f = createRendererStoreFixture({
      projects: [project],
      client: { integrationPlugins: { list: async () => [pi, aquifer] } },
      snapshot: {
        state: {},
        children: {
          appShellStore: {
            state: {
              navigationVersion: 4,
              recentVisits: [{ sessionId: "cloud", title: "Cloud work" }],
            },
            children: {},
          },
        },
      },
    });
    act(() =>
      applySessionSignalsUpdate(f.models.sessionCatalog, {
        _tag: "Snapshot",
        sessions: [
          {
            sessionId: "cloud",
            integration: "aquifer",
            purpose: "user",
            projectPath: "/project",
            workingDirectory: "/project",
            running: false,
            unread: false,
          },
        ],
      }),
    );
    using _view = unmountOnDispose(
      render(
        <StoreProvider store={f.root}>
          <ProjectRail />
        </StoreProvider>,
      ),
    );
    const recent = await screen.findByRole("button", {
      name: "Open Cloud work in Project",
    });
    await waitFor(() => expect(kind(recent)).toBe("lake"));
    expect(recent.getAttribute("aria-description")).toBe("Runs on Aquifer");
  });
});
