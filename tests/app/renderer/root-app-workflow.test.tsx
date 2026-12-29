/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { Client } from "../../../src/renderer/client/Client";
import { isMacPlatform } from "../../../src/renderer/lib/platform";
import { createSessionInProject } from "./workspace-navigation-actions";
import {
  renderRootAppWorkflow,
  rootAppProjects,
  rootAppSession,
} from "./root-app-workflow-fixture";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
const input = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });

beforeEach(() => {
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    media: query,
    matches: query === "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  vi.unstubAllGlobals();
});

// These are the remaining product journeys from RootStore's navigation suite.
// Existing shell/browser/editor/workbench suites own their surface transitions;
// agent-originated application-control transport contracts remain in RootStore.
describe("Root App workflow", () => {
  it("opens an agent's child session in the pane only when the agent asks for it", async () => {
    const respondControl = vi.fn<Client["projectSessions"]["respondControl"]>(
      async () => undefined,
    );
    using fixture = renderRootAppWorkflow({
      projectSessions: { open: async () => undefined, respondControl },
    });
    const shown = () =>
      [...document.querySelectorAll<HTMLElement>('[data-slot="session-pane"]')].map(
        (pane) => pane.dataset.sessionId,
      );
    const createChild = (childSessionId: string, familyChildOrder: number, open: boolean) =>
      act(() =>
        fixture.root.applicationControlStore.handleProjectSessionRequest({
          sessionId: rootAppSession.sessionId,
          controlRequestId: `00000000-0000-4000-8000-00000000000${familyChildOrder}`,
          invocation: {
            _tag: "ProjectChildSession",
            childSessionId,
            title: `Child ${familyChildOrder}`,
            workingDirectory: "/alpha",
            familyId: "family",
            familyChildOrder,
            familyDepth: 1,
            open,
          },
        }),
      );
    expect(shown()).toEqual([rootAppSession.sessionId]);
    await createChild("background-child", 0, false);
    expect(shown()).toEqual([rootAppSession.sessionId]);
    await createChild("opened-child", 1, true);
    expect(shown()).toEqual(["opened-child"]);
    expect(respondControl.mock.calls.map(([, , response]) => response)).toMatchObject([
      { ok: true, childSessionId: "background-child", opened: false },
      { ok: true, childSessionId: "opened-child", opened: true },
    ]);
  });

  it("keeps the current chat during preparation, then restores each project's staged draft on repeated creation", async () => {
    type Inspection = Awaited<ReturnType<Client["workspaces"]["inspect"]>>;
    const preparing = deferred<Inspection>();
    const inspect = vi.fn<Client["workspaces"]["inspect"]>((request) =>
      request.path === "/beta" ? preparing.promise : Promise.resolve({ ...request }),
    );
    const registerProject = vi.fn<Client["workspaces"]["registerProject"]>(async () => ({
      ...defaultApplicationState(),
      projects: rootAppProjects,
    }));
    using fixture = renderRootAppWorkflow({ workspaces: { inspect, registerProject } });
    await fixture.user.type(input(), "Current draft");
    await createSessionInProject(fixture.user, /^Beta/);
    await waitFor(() => expect(inspect).toHaveBeenCalledOnce());
    expect(input().value).toBe("Current draft");
    expect(screen.getByRole("navigation", { name: "Conversation identity" }).textContent).toContain(
      "Current conversation",
    );
    const request = inspect.mock.calls[0]?.[0];
    if (!request) throw new Error("Expected preparation request");
    await act(async () => preparing.resolve({ ...request }));
    await waitFor(() => expect(input().placeholder).toBe("Ask Cake to work in Beta…"));
    expect(input().value).toBe("");
    await fixture.user.type(input(), "Beta staged draft");
    await createSessionInProject(fixture.user, /^Alpha/);
    await waitFor(() => expect(input().placeholder).toBe("Ask Cake to work in Alpha…"));
    await fixture.user.type(input(), "Alpha staged draft");
    await createSessionInProject(fixture.user, /^Alpha/);
    expect(input().value).toBe("Alpha staged draft");
    await createSessionInProject(fixture.user, /^Beta/);
    await waitFor(() => expect(input().value).toBe("Beta staged draft"));
    await createSessionInProject(fixture.user, /^Alpha/);
    await waitFor(() => expect(input().value).toBe("Alpha staged draft"));
    expect(inspect.mock.calls.map(([request]) => request.path)).toEqual(["/beta", "/alpha"]);
  });

  it("focuses each new chat and keeps its own draft through Project Chat, Cake Chat, Settings and the artifact library", async () => {
    using fixture = renderRootAppWorkflow({
      workspaces: {
        inspect: async (request) => ({ ...request }),
        registerProject: async () => ({ ...defaultApplicationState(), projects: rootAppProjects }),
      },
    });
    const { user } = fixture;
    const composer = (name: string) => screen.findByRole<HTMLTextAreaElement>("combobox", { name });
    const expectFocused = async (name: string, value: string) => {
      const element = await composer(name);
      await waitFor(() => expect(document.activeElement).toBe(element));
      expect(element.value).toBe(value);
    };
    await createSessionInProject(user, /^Alpha/);
    await waitFor(() => expect(input().placeholder).toBe("Ask Cake to work in Alpha…"));
    await expectFocused("Message", "");
    await user.keyboard("Alpha staged draft");
    await createSessionInProject(user, /^Beta/);
    await waitFor(() => expect(input().placeholder).toBe("Ask Cake to work in Beta…"));
    await expectFocused("Message", "");
    await user.keyboard("Beta staged draft");

    await user.click(screen.getByRole("button", { name: "Open Project Chat for Alpha" }));
    await expectFocused("Message Project Chat", "");
    await user.keyboard("Project Chat draft");
    await user.click(screen.getByRole("button", { name: "Open Cake Chat" }));
    await expectFocused("Message Cake Chat", "");
    await user.keyboard("Cake Chat draft");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(await screen.findByRole("button", { name: "Back to chat" }));
    expect((await composer("Message Cake Chat")).value).toBe("Cake Chat draft");

    await user.click(screen.getByRole("button", { name: "Open Project Chat for Alpha" }));
    await expectFocused("Message Project Chat", "Project Chat draft");
    expect(screen.queryByRole("button", { name: /^\d+ artifacts$/ })).toBeNull();
    await user.click(
      within(screen.getByRole("navigation", { name: "Projects and global utilities" })).getByRole(
        "button",
        { name: "Artifacts" },
      ),
    );
    expect(await screen.findByRole("searchbox", { name: "Search artifact library" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Close all artifacts" }));
    expect((await composer("Message Project Chat")).value).toBe("Project Chat draft");
    await createSessionInProject(user, /^Beta/);
    await waitFor(() => expect(input().placeholder).toBe("Ask Cake to work in Beta…"));
    await expectFocused("Message", "Beta staged draft");
  });

  it("opens the new session chooser from the keyboard with Workspace hidden and returns focus on Escape", async () => {
    using fixture = renderRootAppWorkflow({});
    act(() => fixture.root.workspaceNavigatorStore.close());
    await fixture.user.click(input());
    await fixture.user.keyboard(isMacPlatform ? "{Meta>}n{/Meta}" : "{Control>}n{/Control}");
    const filter = await screen.findByRole("combobox", { name: "Filter projects" });
    expect(document.activeElement).toBe(filter);
    await fixture.user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "New session" })).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it("retires the last resolved session and returns to its Project Chat", async () => {
    const resolve = vi.fn<Client["projectSessions"]["resolve"]>(async () => undefined);
    using fixture = renderRootAppWorkflow({ projectSessions: { resolve } });
    await fixture.user.type(input(), "Old draft");
    await fixture.user.click(screen.getByRole("button", { name: "Resolve Current conversation" }));
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(
        { sessionId: rootAppSession.sessionId, workingDirectory: "/alpha", userInitiated: true },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    const home = await screen.findByRole<HTMLTextAreaElement>("combobox", {
      name: "Message Project Chat",
    });
    expect(home.value).toBe("");
    expect(fixture.root.appShellStore.activeConversation).toEqual({
      kind: "cake-chat",
      sessionId: `project-chat:${"a".repeat(64)}`,
    });
    expect(fixture.root.sessionRegistry.findSession(rootAppSession.sessionId)).toBeUndefined();
    fixture.publishSessions([{ ...rootAppSession, resolved: true }]);
    expect(screen.queryByRole("button", { name: "Resolve Current conversation" })).toBeNull();
  });

  it.each([false, true])(
    "removes the active project only after success and returns to the empty workbench (deleteSessions: %s)",
    async (deleteSessions) => {
      const removed = deferred<ReturnType<typeof defaultApplicationState>>();
      const removeProject = vi.fn<Client["workspaces"]["removeProject"]>(() => removed.promise);
      const showProjectContextMenu = vi.fn<Client["electron"]["showProjectContextMenu"]>(
        async () => "remove-project",
      );
      using fixture = renderRootAppWorkflow({
        electron: { showProjectContextMenu },
        workspaces: { removeProject },
      });
      await fixture.user.pointer({
        target: screen.getByRole("button", { name: /Open Project Chat for Alpha/i }),
        keys: "[MouseRight]",
      });
      const dialog = await screen.findByRole("alertdialog", { name: "Remove Alpha?" });
      await fixture.user.click(
        within(dialog).getByRole("button", {
          name: deleteSessions ? "Remove and delete sessions" : "Remove only",
        }),
      );
      await waitFor(() =>
        expect(removeProject).toHaveBeenCalledWith(
          "/alpha",
          deleteSessions,
          "user",
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        ),
      );
      expect(input()).toBeDefined();
      const authority = {
        ...defaultApplicationState(),
        projects: rootAppProjects.filter((project) => project.path !== "/alpha"),
      };
      await act(async () => {
        removed.resolve(authority);
        await removed.promise;
      });
      fixture.publishProjects(authority.projects);
      fixture.publishSessions([]);
      expect(await screen.findByRole("heading", { name: "What should we build?" })).toBeDefined();
      expect(screen.queryByRole("combobox", { name: "Message" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Open Project Chat for Alpha/i })).toBeNull();
      expect(fixture.root.sessionRegistry.findSession(rootAppSession.sessionId)).toBeUndefined();
      expect(fixture.root.sessionLayoutStore.focusedSessionHistory).not.toContain(
        rootAppSession.sessionId,
      );
    },
  );
});
