/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { renderTranscriptContent as render } from "./render-transcript-content";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { App } from "../../../src/renderer/components/app";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const sessionId = "10000000-0000-4000-8000-000000000001";

function renderRemainingStoreCatalog(start: Client["projectSessions"]["start"]) {
  const fixture = createRendererStoreFixture({
    projects: [
      projectRecord({ path: "/project", name: "Project" }),
      projectRecord({ path: "/other", name: "Other" }),
    ],
    client: {
      projectSessions: { start },
      workspaces: {
        loadStagedSlashCommands: async () => [],
        generateSessionTitle: async () => undefined,
      },
    },
  });
  fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", sessionId);
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.sessionLayoutStore.ensureSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  fixture.root.workspaceNavigatorStore.show("sessions");
  const view = render(
    <StoreProvider store={fixture.root}>
      <App />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    async publish(sessions: ReturnType<typeof sessionSummary>[]) {
      await act(async () =>
        applySnapshot(fixture.models.sessionCatalog, { sessions, resolvedHasMoreByProject: {} }),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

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

const sessions = () => within(screen.getByRole("region", { name: /^(?:Project|All) Sessions$/ }));

const current = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-current");

describe("Remaining Store catalog workflow", () => {
  it("moves a submitted row to its authoritative Project while start is pending, without duplicating or resurrecting it", async () => {
    let accept!: (turnId: TurnId) => void;
    const receipt = new Promise<TurnId>((resolve) => (accept = resolve));
    const start = vi.fn<Client["projectSessions"]["start"]>(() => receipt);
    using fixture = renderRemainingStoreCatalog(start);

    await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Pending title");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(sessions().getByRole("button", { name: /^Pending title / })).toBeDefined();
    // A visited session is current in Recents, so its project isn't also marked current.
    expect(current("Open Pending title in Project")).toBe("page");
    expect(current("Open Project Chat for Project")).toBeNull();

    // Catalog membership may be corrected independently of the runtime Working Directory.
    await fixture.publish([
      sessionSummary({
        sessionId,
        projectPath: "/other",
        workingDirectory: "/project",
        title: "Authoritative title",
      }),
    ]);
    expect(sessions().queryByRole("button", { name: /^Pending title / })).toBeNull();
    expect(sessions().getAllByRole("button", { name: /^Authoritative title / })).toHaveLength(1);
    expect(current("Open Authoritative title in Other")).toBe("page");
    expect(screen.queryByRole("button", { name: /^Open Pending title in / })).toBeNull();
    expect(current("Open Project Chat for Other")).toBeNull();
    expect(document.querySelectorAll(`.session-item[data-session-id="${sessionId}"]`)).toHaveLength(
      1,
    );

    await act(async () => {
      accept(TurnId.make("20000000-0000-4000-8000-000000000001"));
      await receipt;
    });
    expect(sessions().getAllByRole("button", { name: /^Authoritative title / })).toHaveLength(1);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, workingDirectory: "/project", text: "Pending title" }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await fixture.publish([]);
    expect(screen.queryByRole("button", { name: /^Authoritative title / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pending title / })).toBeNull();
  });
});
