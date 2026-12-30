import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { screen, waitFor } from "@testing-library/react";
import { Effect, Exit, Queue, Scope, Stream } from "effect";
import { expect, it, onTestFinished } from "vitest";
import type { JsonValue } from "../../src/contracts/serialization/json-contract";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { connectClient } from "../integration/fixtures/network-client";
import { newSession, openProjectChat, openSettings } from "./harness/navigation";
import { startCake, type RunningCake } from "./harness/start-cake";

/** Turns on browser sharing as the user does, and gives the address that a phone opens. */
async function share({ user, ...cake }: RunningCake) {
  await openSettings({ user, ...cake });
  await user.click(await screen.findByRole("button", { name: "Network & privacy" }));
  await user.click(await screen.findByRole("switch", { name: "Enable browser sharing" }));
  const status = await screen.findByText(/Serving.*http:\/\/127\.0\.0\.1:\d+/);
  await user.click(screen.getByRole("button", { name: "Back to chat" }));
  return /http:\/\/127\.0\.0\.1:\d+/.exec(status.textContent)![0];
}

/** The network side of the browser app on a phone, which shows one chat. */
async function openPhone(url: string, sessionId: string) {
  const scope = await Effect.runPromise(Scope.make());
  const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(Scope.Scope, scope)));
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  onTestFinished(close);
  const { client } = await run(connectClient(`${url.replace("http", "ws")}/rpc`, url));
  const asked = await run(Queue.unbounded<{ readonly id: string; readonly command: string }>());
  const chat = sessionId.startsWith("project-chat:");
  if (chat)
    await run(
      client["cakeChats.observeControls"]({ sessionId }).pipe(
        Stream.runForEach(({ requests }) =>
          Effect.forEach(requests, ({ controlRequestId: id, invocation }) =>
            Queue.offer(asked, { id, command: invocation.name }),
          ),
        ),
        Effect.forkScoped,
      ),
    );
  const message = (text: string) => ({
    sessionId,
    clientId: crypto.randomUUID(),
    text,
    attachments: [],
    renderUserMessageAsMarkdown: false,
  });
  const ready = Promise.withResolvers<void>();
  await run(
    client["application.observeEvents"]().pipe(
      Stream.runForEach((event) => {
        if (event.type === "renderer-events-ready") ready.resolve();
        return event.type === "project-session-control-requested" &&
          event.invocation._tag === "InvokeAppControl"
          ? Queue.offer(asked, { id: event.controlRequestId, command: event.invocation.command })
          : Effect.void;
      }),
      Effect.forkScoped,
    ),
  );
  await ready.promise;
  return {
    close,
    send: (text: string) => run(client["sessionChats.prompt"](message(text))),
    /** Sends a message for after the current turn, and gives the ID to edit it by. */
    async queue(text: string) {
      const queued = message(text);
      await run(client["sessionChats.followUp"](queued));
      return queued.clientId;
    },
    edit: (partId: string, text: string) =>
      run(client["sessionChats.updateQueuedMessage"]({ sessionId, partId, text })),
    /** Carries out the next request of an agent, as the app on the phone does. */
    async answer(result: JsonValue) {
      const { id, command } = await run(Queue.take(asked));
      const response = { controlRequestId: id, result };
      if (chat) await run(client["cakeChats.respondControl"](response));
      else await run(client["projectSessions.respondControl"]({ sessionId, ...response }));
      return command;
    },
    waiting: () => Queue.sizeUnsafe(asked),
  };
}

it.each(["Project Chat", "a session"])(
  "changes the device that the message came from, in %s that the Mac controls",
  async (place) => {
    const cake = await startCake();
    const url = await share(cake);
    const file = join(cake.folders.state, "appearance.json");
    const saved = async () =>
      existsSync(file) ? JSON.parse(await readFile(file, "utf8")).appearance.values : {};
    const theme = () => document.documentElement.dataset.theme;
    const before = { theme: theme(), saved: await saved() };

    let message = "Message Project Chat";
    if (place === "Project Chat") await openProjectChat(cake);
    else {
      await newSession(cake);
      message = "Message";
    }
    const type = async (text: string) =>
      cake.user.type(await screen.findByRole("combobox", { name: message }), `${text}{Enter}`);
    await type("Hello from the Mac");
    let turn = await cake.model.nextTurn();
    turn.say("Hello.").end();
    await screen.findByText("Hello.");

    const sessionId =
      place === "Project Chat"
        ? projectChatSessionId(cake.folders.project())
        : (await sessionIds(cake))[0]!;
    const phone = await openPhone(url, sessionId);
    const setTheme = async (value: string, meanwhile?: () => Promise<unknown>) => {
      const input = { section: "appearance", changes: { theme: value } };
      turn.call("cake", { command: "settings.window.update", input }).end();
      await meanwhile?.();
      turn = await cake.model.nextTurn();
      const result = turn.messages.findLast(({ role }) => role === "tool")?.content;
      return JSON.stringify(result).replaceAll('\\"', '"');
    };

    await phone.send("Make it dark");
    turn = await cake.model.nextTurn();
    const onPhone = { ok: true, scope: "device", device: "This iPhone", own: ["theme"] };
    const result = await setTheme("dark", async () =>
      expect(await phone.answer(onPhone)).toBe("settings.window.update"),
    );
    expect(result).toContain('"device":"This iPhone"');
    turn.say("It is dark on your phone.").end();
    await screen.findByText("It is dark on your phone.");
    expect({ theme: theme(), saved: await saved() }).toEqual(before);

    // The Mac is still where the Mac's own messages are carried out.
    await type("Make it dark here");
    turn = await cake.model.nextTurn();
    expect(await setTheme("dark")).toContain('"scope":"cake"');
    expect(phone.waiting()).toBe(0);
    expect(await saved()).toMatchObject({ theme: "dark" });
    await waitFor(() => expect(theme()).toBe("dark"));
    turn.say("It is dark on the Mac.").end();
    await screen.findByText("It is dark on the Mac.");

    // The phone is gone before the agent gets to it.
    await phone.send("Make it light");
    turn = await cake.model.nextTurn();
    await phone.close();
    await waitFor(async () => {
      expect(await setTheme("light")).toContain("no longer connected");
    });
    expect(await saved()).toMatchObject({ theme: "dark" });
    expect(theme()).toBe("dark");
    turn.say("Your phone is not connected.").end();
    await screen.findByText("Your phone is not connected.");
  },
);

it("changes the device that last edited a queued message", async () => {
  const cake = await startCake();
  const url = await share(cake);
  await openProjectChat(cake);
  const chat = projectChatSessionId(cake.folders.project());
  const phone = await openPhone(url, chat);
  const tablet = await openPhone(url, chat);

  await tablet.send("Hello from the tablet");
  let turn = await cake.model.nextTurn();
  const queued = await tablet.queue("Make it light");
  await phone.edit(queued, "Make it dark");
  turn.say("Hello.").end();

  turn = await cake.model.nextTurn();
  expect(JSON.stringify(turn.messages.at(-1))).toContain("Make it dark");
  const input = { section: "appearance", changes: { theme: "dark" } };
  turn.call("cake", { command: "settings.window.update", input }).end();
  await phone.answer({ ok: true, scope: "device", device: "This iPhone", own: ["theme"] });
  turn = await cake.model.nextTurn();
  expect(JSON.stringify(turn.messages.at(-1))).toContain("This iPhone");
  expect(tablet.waiting()).toBe(0);
  turn.say("It is dark on your phone.").end();
  await screen.findByText("It is dark on your phone.");
});

const sessionIds = async ({ folders }: RunningCake) => {
  const files = await readdir(folders.piSessions, { recursive: true });
  return files.flatMap((file) => /_([0-9a-f-]{36})\.jsonl$/.exec(file)?.[1] ?? []);
};
