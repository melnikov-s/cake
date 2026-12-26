import { devices, expect as browserExpect, type Page } from "@playwright/test";
import { Effect, Schema } from "effect";
import { expect, it } from "vitest";
import { remoteBrowser } from "./fixtures/remote-browser";

const RpcMessage = Schema.Struct({
  _tag: Schema.String,
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  requestId: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  tag: Schema.optional(Schema.String),
});
const decodeMessages = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([RpcMessage, Schema.Array(RpcMessage)])),
);

/** The tab's own network: how late its socket opens, and what happens to one kind of request. */
function network() {
  const sent: string[] = [];
  const control: {
    openAfterMs: number;
    /** Never answers these requests. */
    hold?: string;
    /** Drops the connection once, instead of sending the next such request. */
    dropOn?: string;
    /** Refuses these requests. */
    refuse?: string;
  } = { openAfterMs: 1_000 };
  const route = (page: Page) =>
    page.routeWebSocket("**/rpc", async (socket) => {
      await new Promise((done) => setTimeout(done, control.openAfterMs));
      const server = socket.connectToServer();
      const held = new Set<string>();
      let dropped = false;
      socket.onMessage((message) => {
        if (dropped) return;
        for (const { _tag, tag, id } of [decodeMessages(String(message))].flat()) {
          if (_tag !== "Request" || !tag) continue;
          sent.push(tag);
          if (tag === control.dropOn) {
            control.dropOn = undefined;
            dropped = true;
            server.close();
            socket.close();
            return;
          }
          if (tag === control.hold) held.add(String(id));
          if (tag === control.refuse) {
            held.add(String(id));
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
          }
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const replies = [decodeMessages(String(message))].flat();
        if (replies.some(({ requestId }) => held.has(String(requestId)))) return;
        socket.send(message);
      });
    });
  return { control, route, sent };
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

const block = (page: Page) =>
  page.evaluate(() => sessionStorage.getItem("cake.browser.delivery-uncertain.v1"));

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
        const { control, route, sent } = network();
        yield* Effect.promise(async () => {
          const page = await open(device, async (page) => {
            await page.addInitScript(alerts.record);
            await route(page);
          });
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
          const cakeChat = () =>
            page.getByRole("button", { name: "Open Cake Chat", exact: true }).first().click();
          const projectChat = () =>
            page.getByRole("button", { name: "Open Project Chat for Project" }).first().click();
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
          expect(await block(page)).toBeNull();
          control.hold = undefined;

          // Cake sends this by itself when a Project Chat opens.
          control.dropOn = sentOnOpen;
          await projectChat();
          await browserExpect.poll(() => control.dropOn).toBeUndefined();
          // A message sent before the page notices the drop would rightly need review.
          const drop = sent.lastIndexOf(sentOnOpen);
          await browserExpect.poll(() => sent.length).toBeGreaterThan(drop + 1);
          await browserExpect(page.getByText("Earlier answer 299")).toBeVisible();
          model.hold();
          await send("streaming");
          await browserExpect(page.getByText("Answering streaming").last()).toBeVisible();
          expect(await block(page)).toBeNull();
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
          expect(await block(page)).toBeNull();
          expect(await alerts.read(page)).toEqual([]);
        });
      }).pipe(Effect.scoped),
    );
  },
  120_000,
);
