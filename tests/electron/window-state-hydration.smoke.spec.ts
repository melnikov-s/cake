import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { rpcRequestChannel } from "../../src/ipc/transport/ElectronRpcChannels";
import { WINDOW_STATE_DOCUMENT_VERSION } from "../../src/services/storage/WindowStateStorage";
import { store } from "../fixtures/window-state";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const originalInput = "Recover this unsent composer input";
const localDraft = "Recover this legacy localDraft too";

function snapshot() {
  return store(
    {},
    {
      cakeChatCollectionStore: store(
        {},
        {
          registry: store(
            { targets: [CAKE_CHAT_SESSION_ID] },
            {
              sessions: [
                {
                  key: CAKE_CHAT_SESSION_ID,
                  ...store(
                    {},
                    {
                      conversationSessionStore: store(
                        {},
                        {
                          chatStore: store({ localDraft }),
                          composerStore: store(
                            {},
                            {
                              draftStore: store({
                                text: originalInput,
                                attachments: [],
                                annotations: [],
                              }),
                            },
                          ),
                        },
                      ),
                    },
                  ),
                },
              ],
            },
          ),
        },
      ),
    },
  );
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "cake-window-hydration-"));
  const userData = join(directory, "user-data");
  const cakeHome = join(directory, "cake-home");
  const project = join(directory, "project");
  await Promise.all(
    [userData, project, join(cakeHome, "state")].map((path) => mkdir(path, { recursive: true })),
  );
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 7,
      data: {
        ...defaultApplicationState(),
        projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
      },
    }),
  );
  const document = join(userData, "window-state.json");
  const launch = () =>
    electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        // A Cake-hosted agent inherits the running dev server URL. Test this worktree's build.
        ELECTRON_RENDERER_URL: "",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  return { directory, document, cakeHome, launch };
}

test("late Cake Chat catalog hydration preserves the mounted draft, focus and caret", async () => {
  const f = await fixture();
  const application = await f.launch();
  try {
    const page = await application.firstWindow();
    const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    // Delay only the real catalog request on the next document. The exact lookup and the
    // transcript stream are free to initialize; don't substitute a catalog or a fake view.
    const catalog = await application.evaluateHandle(({ ipcMain }, channel) => {
      type Listener = (event: Electron.IpcMainEvent, message: { tag?: string }) => void;
      const listeners = ipcMain.listeners(channel) as Listener[];
      if (listeners.length !== 1) throw new Error("Expected the desktop RPC listener");
      const listener = listeners[0]!;
      const held: Array<Parameters<Listener>> = [];
      const intercept: Listener = (event, message) => {
        if (message.tag === "cakeChats.observeCatalog") held.push([event, message]);
        else listener(event, message);
      };
      ipcMain.off(channel, listener);
      ipcMain.on(channel, intercept);
      return {
        pending: () => held.length > 0,
        release() {
          ipcMain.off(channel, intercept);
          ipcMain.on(channel, listener);
          for (const args of held) listener(...args);
        },
      };
    }, rpcRequestChannel);
    await page.reload();
    await expect.poll(() => catalog.evaluate((gate) => gate.pending())).toBe(true);
    const catalogHydrated = () =>
      page.evaluate(
        () =>
          performance.getEntriesByName("cake.startup.cake-chat-catalog-initial-received").length,
      );
    expect(await catalogHydrated()).toBe(0);
    await composer.click();
    await page.keyboard.type("Before after");
    await expect(composer).toHaveValue("Before after");
    await composer.evaluate((element) => (element as HTMLTextAreaElement).setSelectionRange(7, 7));
    const original = await composer.elementHandle();

    await catalog.evaluate((gate) => gate.release());
    await expect.poll(catalogHydrated).toBe(1);
    // Observe the commit as well as the synchronous projection update.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(await composer.evaluate((element, prior) => element === prior, original)).toBe(true);
    await expect(composer).toHaveValue("Before after");
    await expect(composer).toBeFocused();
    expect(
      await composer.evaluate((element) => {
        const input = element as HTMLTextAreaElement;
        return [input.selectionStart, input.selectionEnd];
      }),
    ).toEqual([7, 7]);
    await page.keyboard.type("still ");
    await expect(composer).toHaveValue("Before still after");
  } finally {
    await application.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

for (const failure of ["malformed JSON", "unsupported version", "invalid snapshot"] as const) {
  test(`preserves the original unsent input after ${failure}, UI edits, and shutdown flush`, async () => {
    const f = await fixture();
    const data = snapshot();
    const original =
      failure === "malformed JSON"
        ? JSON.stringify({ version: WINDOW_STATE_DOCUMENT_VERSION, data }).slice(0, -1)
        : JSON.stringify({
            version: failure === "unsupported version" ? -1 : WINDOW_STATE_DOCUMENT_VERSION,
            data:
              failure === "invalid snapshot"
                ? { ...data, children: { ...data.children, invalidChild: 42 } }
                : data,
          });
    await writeFile(f.document, original);
    const application = await f.launch();
    let closed = false;
    try {
      const page = await application.firstWindow();
      await expect(
        page.getByText("Window state could not be restored", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(/Window-state saving is disabled for this window/)).toBeVisible();
      const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      // The background dialog driver defaults to "Keep open". Exercise the real failed
      // flush and choose "Quit without saving" only for this disposable window.
      const warning = join(f.directory, "shutdown-warning.txt");
      const saves = await application.evaluateHandle(
        ({ ipcMain, dialog }, { channel, warning }) => {
          dialog.showMessageBox = async (
            first: Electron.BaseWindow | Electron.MessageBoxOptions,
            second?: Electron.MessageBoxOptions,
          ) => {
            const options = second ?? ("message" in first ? first : undefined);
            const response = options?.buttons?.indexOf("Quit without saving") ?? -1;
            if (response >= 0)
              process.getBuiltinModule("node:fs").writeFileSync(warning, options?.detail ?? "");
            return { response: response < 0 ? 0 : response, checkboxChecked: false };
          };
          const writes: unknown[] = [];
          ipcMain.on(channel, (_event, message) => {
            if (message?.tag === "windowState.save") writes.push(message);
          });
          return writes;
        },
        { channel: rpcRequestChannel, warning },
      );
      await page.clock.install();
      await composer.fill("New input after failed hydration");
      await expect(composer).toHaveValue("New input after failed hydration");
      // Exercise the ordinary debounced save, then the native shutdown flush separately.
      await page.clock.runFor(2_500);
      expect(await saves.evaluate((writes) => writes.length)).toBe(0);
      expect(await readFile(f.document, "utf8")).toBe(original);
      await application.close();
      closed = true;
      expect(await readFile(warning, "utf8")).toContain("Window-state saving is disabled");
      expect(await readFile(f.document, "utf8")).toBe(original);
      expect(original).toContain(originalInput);
      expect(original).toContain(localDraft);
    } finally {
      if (!closed) await application.close();
      await rm(f.directory, { recursive: true, force: true });
    }
  });
}

for (const existing of [false, true]) {
  test(`${existing ? "successfully hydrated" : "missing"} window document persists unsent input and restores it on restart`, async () => {
    test.setTimeout(60_000);
    const f = await fixture();
    // Older versions kept saved drafts here. Cake no longer reads the file, and leaves it alone.
    const oldDrafts = join(f.cakeHome, "state", "saved-drafts.json");
    await writeFile(oldDrafts, "not even JSON");
    if (existing)
      await writeFile(
        f.document,
        JSON.stringify({
          version: WINDOW_STATE_DOCUMENT_VERSION,
          data: snapshot(),
        }),
      );
    let application = await f.launch();
    try {
      let page = await application.firstWindow();
      let composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await expect(composer).toHaveValue(existing ? originalInput : "", { timeout: 20_000 });
      await expect(
        page.getByRole("status").filter({ hasText: "Window state could not be restored" }),
      ).toHaveCount(0);
      await composer.fill("Persist this new unsent input");
      await expect
        .poll(async () =>
          readFile(f.document, "utf8").catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return "";
            throw error;
          }),
        )
        .toContain("Persist this new unsent input");
      await application.close();
      application = await f.launch();
      page = await application.firstWindow();
      composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await expect(composer).toHaveValue("Persist this new unsent input", { timeout: 20_000 });
      await expect(
        page.getByText("Window state could not be restored", { exact: true }),
      ).toHaveCount(0);
      expect(await readFile(oldDrafts, "utf8")).toBe("not even JSON");
    } finally {
      await application.close();
      await rm(f.directory, { recursive: true, force: true });
    }
  });
}
