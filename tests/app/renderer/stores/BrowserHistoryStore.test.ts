/** @vitest-environment jsdom */
import { applySnapshot, createStore, mount } from "r-state-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationId } from "../../../../src/contracts/automations/automation-data";
import { CAKE_CHAT_SESSION_ID } from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { placeMemory, type Visit } from "../../../../src/renderer/persistence/place-memory";
import { applyAutomationCatalogUpdate } from "../../../../src/renderer/reducers/AutomationReducer";
import { BrowserHistoryStore } from "../../../../src/renderer/stores/BrowserHistoryStore";
import { ConnectionStore } from "../../../../src/renderer/stores/ConnectionStore";
import { automation, automationSession, automationSummary } from "../fixtures/automation-fixtures";
import { projectRecord, sessionSummary, fixtureTimestamp } from "../fixtures/catalog-fixtures";
import {
  createRendererStoreFixture,
  type RendererStoreFixtureOptions,
} from "../renderer-store-fixture";

const hash = "a".repeat(64);
const projectChat = `project-chat:${hash}`;
let phone = true;
beforeEach(() => {
  phone = true;
  document.documentElement.dataset.host = "browser";
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: phone && media.includes("width"),
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  delete document.documentElement.dataset.host;
  vi.unstubAllGlobals();
});

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key = () => null;
  clear = () => this.items.clear();
  getItem = (key: string) => this.items.get(key) ?? null;
  removeItem = (key: string) => void this.items.delete(key);
  setItem = (key: string, value: string) => void this.items.set(key, value);
}

/** One tab: its history and storage outlive the pages in it. */
class Tab {
  index = 0;
  entries: { address: string; state?: Visit }[];
  readonly storage = new MemoryStorage();
  popped = () => {};
  constructor(
    address: string,
    readonly browser: Storage = new MemoryStorage(),
  ) {
    this.entries = [{ address }];
  }
  get address() {
    return this.entries[this.index]!.address;
  }
  get addresses() {
    return this.entries.map((entry) => entry.address);
  }
  go(by: number) {
    queueMicrotask(() => {
      this.index += by;
      this.popped();
    });
  }
  readonly history = {
    address: () => this.address,
    visit: () => structuredClone(this.entries[this.index]!.state),
    push: (state: Visit, address: string) => {
      this.entries.splice(++this.index, Infinity, { address, state });
    },
    replace: (state: Visit, address: string) => {
      this.entries[this.index] = { address, state };
    },
    back: () => this.go(-1),
  };
}

function open(tab: Tab, options: RendererStoreFixtureOptions = {}, account = "owner") {
  const connection = mount(createStore(ConnectionStore));
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/work" })],
    sessions: ["one", "two"].map((sessionId) =>
      sessionSummary({ sessionId, projectPath: "/work" }),
    ),
    ...options,
    connection,
    client: {
      ...options.client,
      projectSessions: { open: async () => {}, ...options.client?.projectSessions },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      [CAKE_CHAT_SESSION_ID, undefined],
      [projectChat, "/work"],
    ].map(([sessionId, projectPath]) => ({
      sessionId,
      ...(projectPath ? { projectPath } : null),
      title: "Chat",
      createdAt: fixtureTimestamp,
      modifiedAt: fixtureTimestamp,
      messageCount: 1,
      resolved: false,
      unread: false,
      running: false,
    })),
  });
  const history = mount(
    createStore(BrowserHistoryStore, {
      root: fixture.root,
      connection,
      browser: tab.history,
      memory: placeMemory(account, tab.storage, tab.browser),
    }),
  );
  tab.popped = () => history.popped();
  const active = () => fixture.root.appShellStore.activeConversation?.sessionId;
  return {
    ...fixture,
    history,
    connection,
    active,
    navigation: fixture.root.navigationStore,
    connect() {
      connection.connectionChanged(true);
      history.start();
    },
    toasts: () => fixture.root.toastStore.toasts.map(({ title, message }) => [title, message]),
    [Symbol.dispose]() {
      history[Symbol.dispose]();
      fixture[Symbol.dispose]();
      connection[Symbol.dispose]();
    },
  };
}
/** Everything an action started, including the browser's own delay. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("browser history", () => {
  it("opens the session its address names, before and after connecting", async () => {
    const tab = new Tab("/session/one");
    using page = open(tab);
    expect(page.active()).toBe("one");
    page.connect();
    await settled();
    expect(page.active()).toBe("one");
    expect(page.root.sessionRegistry.findSession("one")).toBeDefined();
    expect(tab.addresses).toEqual(["/session/one"]);
  });

  it("restores a live session with one lookup when the catalog is still empty", async () => {
    const tab = new Tab("/session/one");
    placeMemory("owner", new MemoryStorage(), tab.browser).write({
      address: tab.address,
      home: projectChat,
      live: true,
    });
    const lookup = vi.fn(async () => sessionSummary({ sessionId: "one", projectPath: "/work" }));
    using page = open(tab, { sessions: [], client: { projectSessions: { lookup } } });
    expect(page.active()).toBe("one");
    page.connect();
    await vi.waitFor(() => expect(page.root.sessionRegistry.findSession("one")).toBeDefined());
    expect(lookup).toHaveBeenCalledOnce();
    expect(page.active()).toBe("one");
    expect(page.toasts()).toEqual([]);
    expect(tab.addresses).toEqual(["/session/one"]);
  });

  it("opens every kind of page from its address", async () => {
    for (const [address, surface] of [
      ["/cake-chat", "cake-chat"],
      [`/project-chat/${hash}`, "cake-chat"],
      ["/settings/hotkeys", "settings"],
      ["/artifacts", "artifact-library"],
      ["/start", "workbench"],
    ] as const) {
      const tab = new Tab(address);
      using page = open(tab);
      expect([address, page.root.appShellStore.surface]).toEqual([address, surface]);
      page.connect();
      await settled();
      expect([address, page.root.appShellStore.surface]).toEqual([address, surface]);
      expect(tab.addresses).toEqual([address]);
    }
  });

  describe("automations", () => {
    const automationId = "10000000-0000-4000-8000-000000000001";
    const publish = (page: ReturnType<typeof open>, sessions = [automationSession()]) =>
      applyAutomationCatalogUpdate(page.models.automations, {
        _tag: "Snapshot",
        snapshot: {
          revision: 1,
          automations: [automationSummary()],
          unresolvedSessions: sessions,
        },
      });
    const shown = ({ root }: ReturnType<typeof open>) => [
      root.appShellStore.surface,
      root.workspaceNavigatorStore.automationsShown,
      root.automationsStore.opened?.automation.id,
    ];
    const chat = "/cake-chat?panel=automations";

    it.each([
      ["/automations", chat, ["cake-chat", true, undefined]],
      [
        `/automations/${automationId}`,
        `${chat}&automation=${automationId}`,
        ["cake-chat", true, automationId],
      ],
      [
        `${chat}&automation=${automationId}`,
        `${chat}&automation=${automationId}`,
        ["cake-chat", true, automationId],
      ],
      ["/automations/new", "/automations/new", ["automation-form", false, undefined]],
      [
        `/automations/${automationId}/edit`,
        `/automations/${automationId}/edit`,
        ["automation-form", false, undefined],
      ],
      [
        "/automation-run/automation-run-1",
        "/automation-run/automation-run-1",
        ["automation-session", false, undefined],
      ],
    ])("leads from %s to the tab, the form or the run", async (address, lands, expected) => {
      const tab = new Tab(address);
      using page = open(tab, {
        client: {
          automations: {
            inspect: async () => ({
              automation: automation(),
              activity: { runningSessions: 0, queuedOccurrences: 0 },
            }),
          },
        },
      });
      page.connect();
      await settled();
      publish(page);
      await settled();
      await vi.waitFor(() => expect(shown(page)).toEqual(expected));
      await settled();
      expect(tab.addresses).toEqual([lands]);
      expect(page.toasts()).toEqual([]);
    });

    it("shows the tab in place of a run or an automation that is gone", async () => {
      for (const [address, title] of [
        ["/automation-run/gone", "Run no longer available"],
        [`/automations/${automationId.replace(/1$/, "2")}`, "Automation no longer available"],
      ] as const) {
        const tab = new Tab(address);
        using page = open(tab);
        publish(page);
        page.connect();
        await settled();
        await vi.waitFor(() => expect(shown(page)).toEqual(["cake-chat", true, undefined]));
        await settled();
        expect(page.toasts()).toEqual([[title, "Showing your automations."]]);
        expect(tab.addresses).toEqual([chat]);
      }
    });

    it("goes back from an automation to the list, and from the form to both", async () => {
      const tab = new Tab("/cake-chat");
      using page = open(tab);
      publish(page);
      page.connect();
      await settled();
      page.navigation.showAutomations();
      await settled();
      page.root.automationsStore.select(AutomationId.make(automationId));
      await settled();
      page.navigation.createAutomation();
      await settled();
      expect(tab.address).toBe("/automations/new");
      page.navigation.cancelAutomationForm();
      await settled();
      expect([tab.address, tab.index]).toEqual([`${chat}&automation=${automationId}`, 2]);
      tab.go(-1);
      await settled();
      expect([tab.address, page.root.automationsStore.opened]).toEqual([chat, undefined]);
      tab.go(-1);
      await settled();
      expect([tab.address, page.root.workspaceNavigatorStore.visible]).toEqual([
        "/cake-chat",
        false,
      ]);
    });
  });

  it("writes one entry for each place, and goes back and forward through them", async () => {
    const tab = new Tab("/");
    using page = open(tab);
    page.connect();
    await settled();
    await page.navigation.openSession("one");
    await settled();
    await page.navigation.openProjectChat("/work");
    await settled();
    expect(tab.addresses).toEqual(["/cake-chat", "/session/one", `/project-chat/${hash}`]);
    tab.go(-1);
    await settled();
    expect(page.active()).toBe("one");
    tab.go(-1);
    await settled();
    expect(page.active()).toBe(CAKE_CHAT_SESSION_ID);
    tab.go(2);
    await settled();
    expect(page.active()).toBe(projectChat);
    expect(tab.addresses).toHaveLength(3);
  });

  it("closes a panel or page by going back to what it covered", async () => {
    const tab = new Tab("/session/one");
    using page = open(tab);
    page.connect();
    await settled();
    page.root.workspaceNavigatorStore.show("todos");
    await settled();
    expect(tab.address).toBe("/session/one?panel=to-dos");
    page.root.workspaceNavigatorStore.close();
    await settled();
    expect([tab.address, tab.index]).toEqual(["/session/one", 0]);
    page.root.settingsStore.selectPage("appearance");
    page.navigation.showSettings();
    await settled();
    page.root.settingsStore.selectPage("hotkeys");
    await settled();
    expect(tab.addresses).toEqual(["/session/one", "/settings/hotkeys"]);
    page.navigation.returnToWorkbench();
    await settled();
    expect([tab.address, tab.index, page.active()]).toEqual(["/session/one", 0, "one"]);
    // The panel closes for the conversation chosen in it.
    page.root.workspaceNavigatorStore.show("sessions");
    await settled();
    page.root.workspaceNavigatorStore.close();
    void page.navigation.openSession("two");
    await settled();
    expect(tab.addresses).toEqual(["/session/one", "/session/two"]);
    expect(page.active()).toBe("two");
  });

  describe("while the chat is still opening", () => {
    const slowly = () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      return { arrive: resolve, options: { client: { projectSessions: { open: () => promise } } } };
    };

    it.each(["before connecting", "after connecting"])(
      "goes back from a panel opened %s to the chat",
      async (when) => {
        const { arrive, options } = slowly();
        const tab = new Tab("/session/one");
        using page = open(tab, options);
        const panel = page.root.workspaceNavigatorStore;
        if (when === "after connecting") page.connect();
        await settled();
        panel.show("todos");
        await settled();
        page.connect();
        await settled();
        arrive();
        await settled();
        expect(panel.visible).toBe(true);
        expect(tab.addresses).toEqual(["/session/one", "/session/one?panel=to-dos"]);
        tab.go(-1);
        await settled();
        expect([page.active(), panel.visible, tab.address]).toEqual(["one", false, "/session/one"]);
        tab.go(1);
        await settled();
        expect([page.active(), panel.visible]).toEqual(["one", true]);
        expect(tab.addresses).toHaveLength(2);
      },
    );

    it.each(["Back", "its button"])(
      "closes the panel with %s and still opens the chat",
      async (by) => {
        const { arrive, options } = slowly();
        const tab = new Tab("/session/one");
        using page = open(tab, options);
        const panel = page.root.workspaceNavigatorStore;
        page.connect();
        await settled();
        panel.show("todos");
        await settled();
        panel.show("sessions");
        await settled();
        expect(tab.addresses).toEqual(["/session/one", "/session/one?panel=sessions"]);
        if (by === "Back") tab.go(-1);
        else panel.close();
        await settled();
        expect([page.active(), panel.visible, tab.index]).toEqual(["one", false, 0]);
        arrive();
        await settled();
        expect(page.root.sessionRegistry.findSession("one")).toBeDefined();
        expect([page.active(), panel.visible, tab.index]).toEqual(["one", false, 0]);
        await page.navigation.openSession("two");
        await settled();
        expect(tab.addresses).toEqual(["/session/one", "/session/two"]);
      },
    );

    it("adds no entry for a panel that the address already names", async () => {
      for (const overlays of [true, false]) {
        phone = overlays;
        const { arrive, options } = slowly();
        const tab = new Tab("/session/one?panel=to-dos");
        using page = open(tab, options);
        await settled();
        page.connect();
        await settled();
        arrive();
        await settled();
        expect(tab.addresses).toEqual(["/session/one" + (overlays ? "?panel=to-dos" : "")]);
      }
    });
  });

  it("keeps the panel out of the address where it is beside the chat", async () => {
    phone = false;
    const tab = new Tab("/session/one");
    using page = open(tab);
    page.connect();
    await settled();
    page.root.workspaceNavigatorStore.show("sessions");
    await settled();
    expect(tab.addresses).toEqual(["/session/one"]);
  });

  it("returns to the last place from the start address, in a new tab as well", async () => {
    const tab = new Tab("/session/one");
    {
      using page = open(tab);
      page.connect();
      await settled();
      const chat = page.root.sessionRegistry.findSession("one")!.conversationSessionStore.chatStore;
      chat.transcriptInteraction.setTranscriptScrollPosition({
        kind: "message",
        messageId: "m1",
        offset: 12,
      });
      page.history.remember();
    }
    const again = new Tab("/", tab.browser);
    using page = open(again);
    expect(page.active()).toBe("one");
    page.connect();
    await settled();
    expect(again.addresses).toEqual(["/session/one"]);
    const chat = page.root.sessionRegistry.findSession("one")!.conversationSessionStore.chatStore;
    expect(chat.transcriptInteraction.transcriptScrollPosition).toEqual({
      kind: "message",
      messageId: "m1",
      offset: 12,
    });
    // Somebody else on this browser starts at the beginning.
    using other = open(new Tab("/", tab.browser), {}, "guest");
    expect(other.active()).toBe(CAKE_CHAT_SESSION_ID);
  });

  it("shows the Project Chat and says so when a session is gone or was resolved", async () => {
    const browser = new MemoryStorage();
    {
      using page = open(new Tab("/session/one", browser));
      page.connect();
      await settled();
    }
    for (const [sessions, title] of [
      [[], "Session no longer available"],
      [
        [sessionSummary({ sessionId: "one", projectPath: "/work", resolved: true })],
        "Session was resolved",
      ],
    ] as const) {
      const tab = new Tab("/", browser);
      using page = open(tab, { sessions });
      page.connect();
      await settled();
      expect(page.active()).toBe(projectChat);
      expect(page.toasts()).toEqual([[title, "Showing its Project Chat."]]);
      await vi.waitFor(() => expect(tab.addresses).toEqual([`/project-chat/${hash}`]));
      browser.setItem(
        "cake.browser.place.v1",
        JSON.stringify({
          account: "owner",
          visit: { address: "/session/one", home: projectChat, live: true },
        }),
      );
    }
    const tab = new Tab("/session/unknown");
    using page = open(tab);
    page.connect();
    await settled();
    expect(page.active()).toBe(CAKE_CHAT_SESSION_ID);
    expect(page.toasts()).toEqual([["Session no longer available", "Showing Cake Chat."]]);
    await vi.waitFor(() => expect(tab.addresses).toEqual(["/cake-chat"]));
  });

  it("still shows a session that was already resolved when it was opened", async () => {
    using page = open(new Tab("/session/one"), {
      sessions: [sessionSummary({ sessionId: "one", projectPath: "/work", resolved: true })],
    });
    page.connect();
    await settled();
    expect([page.active(), page.toasts()]).toEqual(["one", []]);
  });

  it("does not go back to a session that was resolved while it was open", async () => {
    const tab = new Tab("/");
    using page = open(tab);
    page.connect();
    await settled();
    await page.navigation.openSession("one");
    await settled();
    applySnapshot(page.models.sessionCatalog, {
      sessions: [sessionSummary({ sessionId: "one", projectPath: "/work", resolved: true })],
      resolvedHasMoreByProject: {},
    });
    await settled();
    expect(page.active()).toBe(projectChat);
    expect(tab.addresses).toEqual(["/cake-chat", `/project-chat/${hash}`]);
  });

  it("follows the person, not the address, when they choose something else meanwhile", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    const tab = new Tab("/session/one");
    using page = open(tab, {
      client: {
        projectSessions: {
          open: ({ sessionId }) => (sessionId === "one" ? slow : Promise.resolve()),
        },
      },
    });
    page.connect();
    await settled();
    await page.navigation.openProjectChat("/work");
    await settled();
    release();
    await settled();
    expect(page.active()).toBe(projectChat);
    expect(tab.addresses).toEqual(["/session/one", `/project-chat/${hash}`]);
  });

  it("waits for the connection instead of calling a session gone", async () => {
    const tab = new Tab("/session/one");
    let connected = false;
    using page = open(tab, {
      client: {
        projectSessions: {
          open: async () => {},
          lookup: async () => {
            if (!connected) throw new Error("The connection was lost");
            return sessionSummary({ sessionId: "one", projectPath: "/work" });
          },
        },
      },
    });
    page.connect();
    page.connection.connectionChanged(false);
    await settled();
    expect([page.active(), page.toasts()]).toEqual(["one", []]);
    connected = true;
    page.connection.connectionChanged(true);
    await settled();
    expect(page.root.sessionRegistry.findSession("one")).toBeDefined();
    expect(page.toasts()).toEqual([]);
  });

  it("ignores an address and a saved place that it did not write", async () => {
    const browser = new MemoryStorage();
    browser.setItem(
      "cake.browser.place.v1",
      JSON.stringify({ account: "owner", visit: { address: "//evil.example" } }),
    );
    const tab = new Tab("/session/one?run=rm", browser);
    using page = open(tab);
    page.connect();
    await settled();
    expect(tab.addresses).toEqual(["/cake-chat"]);
  });
});
