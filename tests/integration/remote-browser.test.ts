import { devices, expect as browserExpect, type Page } from "@playwright/test";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { browserRail } from "./fixtures/browser-navigation";
import { remoteBrowser } from "./fixtures/remote-browser";
import { rpcFrames } from "./fixtures/rpc-frames";

/** Hold the first handshake independently of the page, then control individual requests. */
function network() {
  const sent: string[] = [];
  const connecting = Promise.withResolvers<void>();
  const accept = Promise.withResolvers<void>();
  const control: {
    /** Never answers these requests. */
    hold?: string;
    /** Drops the connection once, instead of sending the next such request. */
    dropOn?: string;
    /** Refuses these requests. */
    refuse?: string;
  } = {};
  const frames = rpcFrames();
  const route = (page: Page) =>
    page.routeWebSocket("**/rpc", async (socket) => {
      connecting.resolve();
      await accept.promise;
      const server = socket.connectToServer();
      const { fromPage } = frames.connection();
      let dropped = false;
      socket.onMessage((message) => {
        if (dropped) return;
        for (const { _tag, tag, id } of fromPage(message)) {
          if (_tag !== "Request" || !tag) continue;
          sent.push(tag);
          if (tag === control.dropOn) {
            control.dropOn = undefined;
            dropped = true;
            server.close();
            socket.close();
            return;
          }
          if (tag === control.hold) return;
          if (tag === control.refuse) {
            socket.send(
              JSON.stringify([
                {
                  _tag: "Exit",
                  requestId: id,
                  exit: {
                    _tag: "Failure",
                    cause: [{ _tag: "Die", defect: "Section index is damaged" }],
                  },
                },
              ]),
            );
            return;
          }
        }
        server.send(message);
      });
      server.onMessage((message) => socket.send(message));
    });
  return { control, route, sent, connecting: connecting.promise, accept: accept.resolve };
}

/** Every alert the page ever showed, including one that another render replaced. */
const alerts = {
  record: () => {
    const seen = new Set<string>();
    Object.assign(window, { cakeAlerts: seen });
    new MutationObserver(() => {
      for (const alert of document.querySelectorAll('[role="alert"]'))
        if (alert.textContent) seen.add(alert.textContent);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  },
  read: (page: Page) =>
    page.evaluate(() => [...((window as { cakeAlerts?: Set<string> }).cakeAlerts ?? [])]),
};

it.each([
  ["desktop", { viewport: { width: 1280, height: 850 } }, "projectTodos.reconcile"],
  // The to-do list, which sends reconcile, starts closed on a phone.
  ["phone", { ...devices["Pixel 7"] }, "sessionChats.chatSections"],
] as const)(
  "loads chats and sends over a slow or dropping connection on a %s",
  async (_name, device, sentOnOpen) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { open, model } = yield* remoteBrowser();
        const { control, route, sent, connecting, accept } = network();
        yield* Effect.promise(async () => {
          const page = await open(device, async (page) => {
            await page.addInitScript(alerts.record);
            await route(page);
          });
          await connecting;
          expect(sent).toEqual([]);
          expect(await alerts.read(page)).toEqual([]);
          accept();
          const composer = page.locator('[data-slot="composer-dock"] textarea').first();
          const send = async (question: string) => {
            await composer.fill(`Question ${question}`);
            await page.getByRole("button", { name: "Send", exact: true }).click();
            await browserExpect(composer).toHaveValue("");
          };
          // The first answer also starts the chat's runtime, which is slow on a busy machine.
          const answered = (question: string) =>
            browserExpect(page.getByText(`Done ${question}.`).last()).toBeVisible({
              timeout: 20_000,
            });
          const cakeChat = async () =>
            (await browserRail(page))
              .getByRole("button", { name: "Open Cake Chat", exact: true })
              .first()
              .click();
          const projectChat = async () =>
            (await browserRail(page))
              .getByRole("button", { name: "Open Project Chat for Project" })
              .first()
              .click();
          const requested = async (tag: string, from: number) =>
            browserExpect.poll(() => sent.slice(from)).toContain(tag);

          await browserExpect(composer).toBeVisible();
          await send("first");
          await answered("first");
          expect(await alerts.read(page)).toEqual([]);

          control.dropOn = "cakeChats.lookup";
          await page.reload();
          await answered("first");
          await requested("cakeChats.open", 0);
          // The first page, the dropped request, and the one after reconnecting.
          expect(sent.filter((tag) => tag === "cakeChats.lookup")).toHaveLength(3);
          expect(await alerts.read(page)).toEqual([]);

          // Leaving a Project Chat cancels its section index request.
          control.hold = "sessionChats.chatSections";
          const from = sent.length;
          await projectChat();
          await requested("sessionChats.chatSections", from);
          await cakeChat();
          await send("switched");
          await answered("switched");
          control.hold = undefined;

          // Cake sends this by itself when a Project Chat opens.
          control.dropOn = sentOnOpen;
          await projectChat();
          await browserExpect.poll(() => control.dropOn).toBeUndefined();
          await browserExpect(page.getByText("Earlier answer 299")).toBeVisible();
          model.hold();
          await send("streaming");
          await browserExpect(page.getByText("Answering streaming").last()).toBeVisible();
          await send("queued");
          model.release();
          await answered("queued");

          control.refuse = "sessionChats.chatSections";
          await cakeChat();
          await projectChat();
          const retry = page.getByRole("button", { name: "Retry section index" });
          await browserExpect(retry).toBeVisible();
          await page.getByRole("button", { name: "Dismiss", exact: true }).click();
          await browserExpect(retry).toBeHidden();
          await cakeChat();
          await projectChat();
          control.refuse = undefined;

          const toggle = page.locator('[data-slot="shell-workspace-toggle"]');
          if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
          const todo = page.getByRole("button", { name: "To-do 39", exact: true }).first();
          await todo.hover();
          await page.getByRole("button", { name: "Mark done: To-do 39" }).first().click();
          await browserExpect(todo).toBeHidden();
          expect(sent).toContain("projectTodos.mutateUser");
          expect(await alerts.read(page)).toEqual([]);
        });
      }).pipe(Effect.scoped),
    );
  },
  120_000,
);
