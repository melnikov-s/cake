import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { screen, waitFor } from "@testing-library/react";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { ArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactRuntimeDescriptor } from "../../src/contracts/artifacts/artifact-runtime-descriptor";
import type { JsonObject } from "../../src/contracts/serialization/json-contract";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import * as ledger from "../../src/services/diagnostics/disk-write-ledger";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { readStateDocument } from "../helpers/state-document";
import { connectClient } from "../integration/fixtures/network-client";
import { composer, finish, inProjectChat, match, received, run, search } from "./harness/memory";
import { openCakeChat, openProjectChat, openSettings } from "./harness/navigation";
import { type CakeData, type RunningCake, startCake } from "./harness/start-cake";

type Folders = Parameters<NonNullable<CakeData["files"]>>[0];

const lineageId = Schema.decodeSync(ArtifactLineageId)("desk");

const ask = async (cake: RunningCake, chat: string, text: string) => {
  await cake.user.type(await composer(chat), `${text}{Enter}`);
  return cake.model.nextTurn();
};

/** Saves the widget as an earlier run of Cake left it. */
const withWidget =
  (runtime?: ArtifactRuntimeDescriptor) =>
  ({ artifacts }: Folders) =>
    Effect.runPromise(
      Effect.flatMap(ArtifactStorage, (storage) =>
        storage.publish({
          lineageId,
          global: true,
          expectedLatestRevision: 0,
          workingDirectory: "/creator",
          snapshot: {
            protocol: "cake.artifact/v1",
            id: lineageId,
            sessionId: "creator",
            revision: 1,
            kind: "widget",
            title: "Desk",
            payload: {
              language: "html",
              source: "<p>Desk</p>",
              brief: "A desk.",
              browser: { digest: "b".repeat(64) },
              ...(runtime ? { runtime } : null),
            },
            fallback: { markdown: "A desk." },
          },
        }),
      ).pipe(
        Effect.provide(
          makeArtifactStorageLive(artifacts).pipe(
            Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
          ),
        ),
        Effect.asVoid,
      ),
    );

/** Has Cake Chat attach the widget, and gives what a view of it can call that no chat shows. */
async function openWidget(cake: RunningCake) {
  await openCakeChat(cake);
  const turn = await run(
    cake,
    await ask(cake, "Message Cake Chat", "Attach the desk"),
    "widgets.attach",
    { id: "desk", lineageId, target: { kind: "global" }, slot: "tab" },
  );
  expect(received(turn)).toContain("desk");
  await finish(turn);

  await openSettings(cake);
  await cake.user.click(await screen.findByRole("button", { name: "Network & privacy" }));
  await cake.user.click(await screen.findByRole("switch", { name: "Enable browser sharing" }));
  const status = await screen.findByText(/Serving.*http:\/\/127\.0\.0\.1:\d+/);
  await cake.user.click(screen.getByRole("button", { name: "Back to chat" }));
  const url = /http:\/\/127\.0\.0\.1:\d+/.exec(status.textContent)![0];
  const scope = await Effect.runPromise(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const perform = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(Scope.Scope, scope)));
  const { client } = await perform(connectClient(`${url.replace("http", "ws")}/rpc`, url));
  return (command: string, input: JsonObject = {}, sessionId?: string) =>
    perform(
      client["artifacts.cakeCall"]({
        lineageId,
        command,
        input,
        ...(sessionId ? { sessionId } : null),
      }),
    );
}

/** Cake shows nobody the address of a side chat, so this takes it from where it is kept. */
function sideChatAddress(cake: RunningCake) {
  const database = new DatabaseSync(join(cake.folders.state, "chat-memory.sqlite"), {
    readOnly: true,
  });
  try {
    const row = database
      .prepare("SELECT side_chat_id FROM messages WHERE text='Marble in private.'")
      .get();
    return Schema.decodeUnknownSync(Schema.Struct({ side_chat_id: Schema.String }))(row)
      .side_chat_id;
  } finally {
    database.close();
  }
}

const Created = Schema.Struct({ sessionId: Schema.String });

it("reads another project's memory and uses a session from a view without a chat", async () => {
  const cake = await startCake({
    projects: ["north", "south"],
    files: withWidget(),
    state: () => ({
      memoryRecallModel: { provider: "fixture", modelId: "fixture-model", thinkingLevel: "off" },
    }),
  });
  await openProjectChat(cake, "south");
  await inProjectChat(cake, "Marble is for the south hall.", "Noted for the hall.");
  (await ask(cake, "Message Project Chat", "/sidechat Marble in private.")).say("Aside.").end();
  const aside = await search(
    cake,
    await ask(cake, "Reply to side chat", "Look at the aside"),
    { query: "marble" },
    "Marble in private.",
  );
  const messageId = match(aside.found, "Marble in private.").messageId!;
  const sideChat = sideChatAddress(cake);
  expect(sideChat).toContain(":side-chat:");
  await finish(aside.turn);
  await cake.user.click(await screen.findByRole("button", { name: "Close side chat" }));
  const call = await openWidget(cake);

  const found = JSON.stringify(await call("memory.search", { query: "marble", project: "south" }));
  expect(found).toContain("Marble is for the south hall.");
  expect(found).not.toContain("private");
  expect(
    JSON.stringify(await call("memory.search", { query: "desk", project: "cake-chat" })),
  ).toContain("Attach the desk");
  await expect(call("memory.read", { messageId, project: "south" })).rejects.toThrow(
    /unknown message/i,
  );
  await expect(call("sessions.read", { sessionId: sideChat })).rejects.toThrow();
  expect(JSON.stringify(await call("sessions.list"))).not.toContain(":side-chat:");

  const recalling = call("memory.recall", { question: "What is marble for?", project: "south" });
  const recall = await cake.model.nextTurn();
  expect(received(recall)).toContain("What is marble for?");
  recall.call("answer", { answer: "The south hall.", changed: "", unsure: "", quotes: [] }).end();
  expect(await recalling).toMatchObject({ answer: "The south hall." });

  const { sessionId } = Schema.decodeUnknownSync(Created)(
    await call("sessions.create", {
      workspacePath: cake.folders.project("north"),
      name: "Gate",
      initialPrompt: "Is the gate shut?",
    }),
  );
  const turn = await cake.model.nextTurn();
  expect(received(turn)).toMatch(/^\[Widget "Desk" cake:\/\/artifact\/desk[^\]]*\]\nIs the gate/);
  expect(await call("sessions.info", { sessionId })).toMatchObject({ status: "running" });
  turn.say("The gate is shut.").end();
  await waitFor(async () =>
    expect(await call("sessions.info", { sessionId })).toMatchObject({ status: "idle" }),
  );
  expect(await call("sessions.read", { sessionId, last: 1 })).toMatchObject({
    items: [{ kind: "assistant", text: "The gate is shut." }],
  });

  expect(await call("sessions.send", { sessionId, text: "Since when?" })).toMatchObject({
    resultDelivery: "ignore",
  });
  const next = await cake.model.nextTurn();
  expect(received(next)).toContain('[Widget "Desk"');
  next.say("Since noon.").end();
  // The session it made is remembered like any other.
  await waitFor(async () =>
    expect(
      JSON.stringify(await call("memory.search", { query: "noon", project: "north" })),
    ).toContain("Since noon."),
  );
  expect(
    await call("sessions.send", { sessionId, text: "Tell me", resultDelivery: "reply" }),
  ).toMatchObject({
    ok: false,
    error: expect.stringContaining("no chat that a result could wake"),
  });

  // In a view of that session, the widget keeps its own name and its reach beyond the project.
  const inSession = (command: string, input?: JsonObject) => call(command, input, sessionId);
  expect(await inSession("session.info")).toMatchObject({ sessionId });
  expect(
    JSON.stringify(await inSession("memory.search", { query: "marble", project: "south" })),
  ).toContain("Marble is for the south hall.");
  const southChat = projectChatSessionId(cake.folders.project("south"));
  expect(JSON.stringify(await inSession("sessions.read", { sessionId: southChat }))).toContain(
    "Noted for the hall.",
  );
  expect(
    await inSession("todos.list", { projectPath: cake.folders.project("south") }),
  ).toMatchObject({ total: 0 });
  const lock = Schema.decodeUnknownSync(Created)(
    await inSession("sessions.create", { name: "Lock", initialPrompt: "Is the lock stuck?" }),
  );
  const locked = await cake.model.nextTurn();
  expect(received(locked)).toContain('[Widget "Desk"');
  // The agent of a session can't borrow that reach by naming the widget.
  const refused = await run(cake, locked, "artifacts.command", {
    lineageId,
    command: "memory.search",
    input: { query: "marble", project: "south" },
  });
  expect(received(refused)).not.toContain("south hall");
  refused.say("It is not stuck.").end();
  expect(await call("sessions.info", lock)).toMatchObject({
    session: { projectPath: cake.folders.project("north") },
  });
});

it("recovers a widget launch without addressing a result to the widget", async () => {
  const cake = await startCake({ files: withWidget() });
  const call = await openWidget(cake);
  const input = {
    workspacePath: cake.folders.project(),
    name: "Gate",
    initialPrompt: "Is it shut?",
  };
  await expect(call("sessions.create", { ...input, resultDelivery: "reply" })).rejects.toThrow(
    /no chat that a result could wake/,
  );
  const writes = vi.spyOn(ledger, "countDiskWrite");
  onTestFinished(() => void writes.mockRestore());
  const { sessionId } = Schema.decodeUnknownSync(Created)(await call("sessions.create", input));
  const [file, content] = writes.mock.calls.find(([path]) =>
    dirname(path).endsWith("session-launches"),
  )!;
  expect(JSON.parse(String(content)).data).toMatchObject({ sessionId, resultDelivery: "ignore" });
  (await cake.model.nextTurn()).say("Yes.").end();
  await waitFor(async () =>
    expect(await call("sessions.info", { sessionId })).toMatchObject({ status: "idle" }),
  );
  // As if Cake closed after admission but before removing the launch record.
  await cake.restart(() => writeFile(file, content));
  await vi.waitFor(() => expect(existsSync(file)).toBe(false));
  const families = await readStateDocument(join(cake.folders.state, "session-families.json"));
  expect(families.data.passiveNotices ?? []).toEqual([]);
});

it("does the same in a scheduled handler, and still can't do what is kept from widgets", async () => {
  const files = withWidget({
    source: `
      const refused = async (command, input) => {
        try { await cake(command, input); return "allowed"; } catch (error) { return error.message; }
      };
      return { tools: { ask: async ({ workspacePath }) => {
        const memory = await cake("memory.search", { query: "marble", project: "south" });
        const { sessionId } = await cake("sessions.create", { workspacePath, name: "Gate", initialPrompt: "Is the gate shut?" });
        while ((await cake("sessions.info", { sessionId })).status !== "idle")
          await cake("shell.run", { command: "sleep 0.1", cwd: workspacePath });
        const answer = await cake("sessions.read", { sessionId, last: 1 });
        await data.write({
          memory,
          answer,
          attach: await refused("widgets.attach", { id: "more", lineageId: "desk", target: { kind: "global" }, slot: "tab" }),
          nested: await refused("sessions.cake", { sessionId, command: "settings.integrations.install", input: {} }),
          itself: await refused("artifacts.command", { lineageId: "other", command: "artifacts.call", input: { lineageId: "desk", name: "ask", input: { workspacePath } } }),
          chat: await refused("session.info", {}),
          look: await refused("settings.window.update", { section: "appearance", changes: { theme: "dark" } }),
          window: await cake("app.state", {}),
          unknown: await refused("nothing.here", {}),
        });
        return {};
      } } };`,
    tools: [
      {
        name: "ask",
        description: "Asks about the gate.",
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
      },
    ],
  });
  const cake = await startCake({ projects: ["north", "south"], files });
  await openProjectChat(cake, "south");
  await inProjectChat(cake, "Marble is for the south hall.", "Noted for the hall.");
  const call = await openWidget(cake);
  await call("artifacts.schedules.configure", {
    lineageId,
    name: "daily",
    handler: "ask",
    input: { workspacePath: cake.folders.project("north") },
    schedule: { _tag: "Once", at: new Date(Date.now() + 500).toISOString() },
  });
  const turn = await cake.model.nextTurn();
  expect(received(turn)).toContain('[Widget "Desk" cake://artifact/desk');
  turn.say("The gate is shut.").end();

  const state = await vi.waitFor(
    async () => {
      const schedules = await call("artifacts.schedules.list", { lineageId });
      expect(schedules).toMatchObject([{ lastOutcome: "completed" }]);
      return call("artifacts.state.read", { lineageId });
    },
    { timeout: 10_000 },
  );
  expect(JSON.stringify(state)).toContain("Marble is for the south hall.");
  expect(state).toMatchObject({
    value: {
      answer: { items: [{ kind: "assistant", text: "The gate is shut." }] },
      attach: expect.stringContaining("Widgets cannot invoke widgets.attach"),
      nested: expect.stringContaining("Widgets cannot invoke settings.integrations.install"),
      itself: expect.stringContaining("cannot synchronously execute or control its own runtime"),
      chat: expect.stringContaining("Use sessions.info with a sessionId"),
      look: expect.stringContaining("Call this from an open view"),
      window: { ok: true, command: "app.state" },
      unknown: expect.stringContaining("Unknown Cake command: nothing.here"),
    },
  });
});
