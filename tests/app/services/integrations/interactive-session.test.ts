import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Schema, Stream } from "effect";
import { expect, vi } from "vitest";
import { ArtifactLineageId } from "../../../../src/contracts/artifacts/artifact-lineage";
import type { JsonObject, JsonValue } from "../../../../src/contracts/serialization/json-contract";
import { inlineWidgetDocument } from "../../../../src/services/widgets/inline-widget-document-registry";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import * as widgetTemplateUpdates from "../../../../src/domain/widgets/widgetTemplateUpdates";
import { collectGarbage } from "../../../../src/domain/artifacts/artifactGarbageCollection";
import type {
  CakeIntegration,
  IntegrationSnapshot,
  IntegrationTool,
} from "../../../../src/integration-sdk";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../../src/services/integrations/CakeSessionRuntimes";
import { forkOriginal } from "../../../../src/services/integrations/history-sources";
import * as sidecar from "../../../../src/services/pi/runtime/sidecar-runtime";
import { ArtifactStorage } from "../../../../src/services/storage/ArtifactStorage";
import { SessionCardStorage } from "../../../../src/services/storage/SessionCardStorage";
import { recoveryRecordFileName } from "../../../../src/services/storage/internal/recoveryRecordFiles";
import { RenderedWidgetCapture } from "../../../../src/services/widgets/RenderedWidgetCapture";
import { WidgetTemplates } from "../../../../src/services/widgets/WidgetTemplates";
import { RenderedWidgetCaptureError } from "../../../../src/contracts/widgets/rendered-widget-capture-errors";
import interactive, { pixel } from "../../../fixtures/interactive-integration";
import {
  attachments,
  inBackend as runInBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
  type ToolPart,
} from "../../helpers/integrationSession";
import { options } from "../../helpers/piRuntimeFixture";

// Every way Cake can run a Pi model for a widget. The test fails if any is reached.
vi.mock("../../../../src/services/pi/runtime/sidecar-runtime", () => {
  const model = (name: string) =>
    vi.fn(async () => {
      throw new Error(`A Pi model ran: ${name}`);
    });
  return {
    runInlineWidgetGeneration: model("generation"),
    runInlineWidgetRepair: model("repair"),
    runInlineWidgetVisualReview: model("review"),
  };
});
const noPi = () => {
  for (const run of [
    sidecar.runInlineWidgetGeneration,
    sidecar.runInlineWidgetRepair,
    sidecar.runInlineWidgetVisualReview,
  ])
    expect(run).not.toHaveBeenCalled();
};

/** What the renderer does: open the conversation, see its rows, and answer questions. */
const openSessionWith = (hooks: Pick<CakeSessionRuntimeAcquireOptions, "onTurnSettled"> = {}) =>
  openIntegrationSession({
    ...hooks,
    configuration: {
      integration: interactive.id,
      provider: "fixture",
      modelId: "fixture-model",
      thinkingLevel: "off",
      fastMode: false,
    },
  });
const openSession = openSessionWith();
const inBackend = <A, E, R>(
  use: Effect.Effect<A, E, R>,
  root: string,
  plugin: CakeIntegration = interactive,
  capture?: RenderedWidgetCapture["Service"]["capture"],
) => runInBackend(use, root, plugin, capture);

it.effect("asks a question on its own tool row and keeps the answer after a restart", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const before = yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const updates = yield* Queue.unbounded<ToolPart>();
        yield* session.handle.updates.pipe(
          Stream.runForEach((update) =>
            update._tag === "Event" &&
            update.event.type === "part-updated" &&
            update.event.part.kind === "tool"
              ? Queue.offer(updates, update.event.part)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        // The row was already on screen when Cake saved the question, so it changes live.
        let row = yield* Queue.take(updates);
        while (!row.interview) row = yield* Queue.take(updates);
        expect(row).toMatchObject({
          id: asked.record.id,
          state: "running",
          interview: { sessionId, request: { title: "Where should this deploy?" } },
        });
        yield* session.respond(asked, { cancelled: false, value: { region: "eu-west" } });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "complete" });
        return yield* session.rows;
      }),
      root,
    );
    expect(before).toEqual([
      expect.objectContaining({
        state: "success",
        interviewResult: {
          interviewId: before[0]?.id,
          cancelled: false,
          value: { region: "eu-west" },
        },
      }),
    ]);
    expect(
      yield* inBackend(
        Effect.flatMap(openSession, ({ rows }) => rows),
        root,
      ),
    ).toEqual(before);
    noPi();
  }),
);

it.effect("tells the agent about a skipped question and shows it as skipped", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        yield* session.respond(asked, { cancelled: true });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "complete" });
        expect((yield* session.rows)[0]?.interviewResult).toEqual({
          interviewId: asked.record.id,
          cancelled: true,
        });
        expect((yield* session.handle.snapshot()).parts.at(-1)).toMatchObject({
          text: "You skipped the question.",
        });
      }),
      yield* temporaryRoot,
    );
  }),
);

/** The same agent, except that Stop never aborts the tool call it is waiting on. */
const forgetful: CakeIntegration = {
  ...interactive,
  open: (request) =>
    interactive.open({
      ...request,
      host: {
        resources: () => request.host.resources(),
        tools: request.host.tools?.map((tool): IntegrationTool => ({
          ...tool,
          call: (input, { callId }) => tool.call(input, { callId }),
        })),
      },
    }),
};
it.effect.each([
  { name: "aborts its tool call", plugin: interactive },
  { name: "forgets its tool call", plugin: forgetful },
])("Stop closes an open question when the agent $name", ({ plugin }) =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        expect(yield* session.coordinator.pendingUserInputs()).toHaveLength(1);
        yield* session.handle.abort({ by: "user" });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "aborted" });
        let event = yield* Queue.take(session.events);
        while (event.type !== "interview-closed") event = yield* Queue.take(session.events);
        expect(event.interviewRequestId).toBe(asked.interviewRequestId);
        expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
        const [row] = yield* session.rows;
        expect(row?.interview?.id).toBe(asked.record.id);
        expect(row?.interviewResult).toBeUndefined();
      }),
      yield* temporaryRoot,
      plugin,
    );
  }),
);

const catalog = Effect.gen(function* () {
  return (yield* (yield* ArtifactStorage).catalog()).lineages.map((lineage) => lineage.id);
});

it.effect("shows an HTML visual on its tool row, live, cold and after restart cleanup", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const live = yield* inBackend(
      Effect.gen(function* () {
        return (yield* (yield* openSession).ask("Show the test results")).rows;
      }),
      root,
    );
    expect(live).toEqual([
      expect.objectContaining({
        command: "html.present",
        state: "success",
        artifactId: "test-results",
        artifactRevision: 1,
      }),
    ]);
    yield* inBackend(
      Effect.gen(function* () {
        // Startup cleanup runs before anyone opens the session.
        expect(yield* collectGarbage()).toMatchObject({ skipped: false, lineagesRemoved: 0 });
        const cold = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          workingDirectory: root,
          sessionDirectory: join(root, "sessions"),
        });
        expect(cold.parts.filter((part) => part.kind === "tool")).toEqual(live);
        expect(yield* (yield* openSession).rows).toEqual(live);
        expect(yield* catalog).toEqual(["test-results"]);
      }),
      root,
    );
  }),
);

it.effect("ignores a card the integration claims but Cake never published", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const check = Effect.fn("Test.check")(function* (rows: readonly ToolPart[]) {
      const forged = rows.find((row) => row.id.endsWith("-forged"));
      expect(forged).toMatchObject({ output: "Forged output", state: "success" });
      for (const field of [
        "artifactId",
        "artifactRevision",
        "artifactReference",
        "interview",
        "interviewResult",
      ])
        expect(forged).not.toHaveProperty(field);
      // The real card for the same artifact is unaffected.
      expect(rows.find((row) => row.command === "html.present" && row !== forged)).toMatchObject({
        artifactId: "test-results",
      });
    });
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const live: UiPart[] = [];
        yield* session.handle.updates.pipe(
          Stream.runForEach((update) =>
            Effect.sync(() => {
              if (update._tag === "Event" && update.event.type === "part-updated")
                live.push(update.event.part);
            }),
          ),
          Effect.forkScoped,
        );
        yield* session.ask("Show the test results");
        yield* check((yield* session.ask("Forge a card")).rows);
        expect(live.find((part) => part.id.endsWith("-forged"))).not.toHaveProperty("artifactId");
      }),
      root,
    );
    yield* inBackend(
      Effect.flatMap(openSession, ({ rows }) => Effect.flatMap(rows, check)),
      root,
    );
  }),
);

it.effect("lets the session's own agent write, check, publish and revise a widget without Pi", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const captured: unknown[] = [];
    const seen = yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const built = yield* session.ask("Build a counter");
        expect(built).toMatchObject({ outcome: "complete", answer: "The counter is ready." });
        const [draft, published] = built.rows;
        // The agent saw the screenshot. The user saw no card until it was accepted.
        expect(draft?.outputContent).toContainEqual({
          type: "image",
          mimeType: "image/png",
          data: pixel,
        });
        expect(draft).not.toHaveProperty("artifactId");
        expect(published).toMatchObject({ artifactId: "tap-counter", artifactRevision: 1 });
        const { rows } = yield* session.ask("Rename the button");
        expect(rows.map((row) => row.artifactRevision)).toEqual([undefined, 1, undefined, 2]);
        const revisions = yield* (yield* ArtifactStorage).listRevisions(
          (yield* (yield* ArtifactStorage).catalog()).lineages[0]!.id,
        );
        expect(
          revisions.map(({ snapshot }) =>
            snapshot.kind === "widget"
              ? {
                  source: /Add one|Count up/.exec(snapshot.payload.source)?.[0],
                  preview: snapshot.payload.preview?.data,
                  built: snapshot.payload.browser.digest !== "0".repeat(64),
                  piHistory: snapshot.payload.generationSessionId,
                }
              : snapshot.kind,
          ),
        ).toEqual([
          { source: "Add one", preview: pixel, built: true, piHistory: undefined },
          { source: "Count up", preview: pixel, built: true, piHistory: undefined },
        ]);
        return rows;
      }),
      root,
      interactive,
      (_session, _widget, _signal, initialState) =>
        Effect.sync(() => {
          captured.push(initialState);
          return { pngBase64: pixel, diagnostics: [] };
        }),
    );
    // Both the first version and the revision render with the widget's saved data.
    expect(captured).toEqual([{ count: 3 }, { count: 3 }]);
    yield* inBackend(
      Effect.gen(function* () {
        yield* collectGarbage();
        expect(yield* catalog).toEqual(["tap-counter"]);
        expect(yield* (yield* openSession).rows).toEqual(seen);
      }),
      root,
    );
    noPi();
  }),
);

it.effect("publishes nothing when the agent's widget fails to render", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const built = yield* (yield* openSession).ask("Build a counter");
        expect(built.outcome).toBe("failed");
        expect(built.rows).toEqual([
          expect.objectContaining({
            state: "error",
            output: expect.stringContaining("count is not defined"),
          }),
        ]);
        expect(yield* catalog).toEqual([]);
        noPi();
      }),
      yield* temporaryRoot,
      interactive,
      () =>
        Effect.fail(
          new RenderedWidgetCaptureError({ kind: "widget", message: "count is not defined" }),
        ),
    );
  }),
);

it.effect("shows images from the agent's own tools and suggests its slash commands", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { rows } = yield* session.ask("Show a picture");
        expect(rows[0]?.outputContent).toEqual([
          { type: "text", text: "One photo" },
          { type: "image", mimeType: "image/png", data: pixel },
        ]);
        const { commands } = yield* session.handle.snapshot();
        expect(
          commands.map(({ name, source, argumentHint }) => [name, source, argumentHint]),
        ).toEqual([
          // It can't change its model or prune, so Cake doesn't offer those.
          ["name", "builtin", undefined],
          ["sidechat", "builtin", "[prompt]"],
          ["schedule", "builtin", "[10s|5m|2h|1d|ISO time] [message]"],
          ["review", "extension", "[path]"],
          ["compact", "extension", undefined],
          ["release-notes", "skill", undefined],
        ]);
        expect(yield* session.ask("/review src")).toMatchObject({ answer: "Ran /review src" });
      }),
      yield* temporaryRoot,
    );
  }),
);

it.effect("gives an integration session the widget operations a Pi session has", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Build a counter");
        yield* session.ask("Rename the button");
        const lineageId = "tap-counter";
        const call = session.call;

        expect((yield* call("artifacts.state.read", { lineageId })).result).toMatchObject({
          version: 1,
          value: { count: 3 },
        });
        const saved = yield* call("artifacts.state.replace", {
          lineageId,
          expectedVersion: 1,
          value: { count: 9 },
        });
        expect(saved.result).toMatchObject({ version: 2 });
        expect((yield* call("artifacts.history", { lineageId })).result.revisions).toHaveLength(2);

        // Each of these publishes a card on its own call.
        const shown = yield* call("artifacts.present", {
          reference: "cake://artifact/tap-counter@r1",
        });
        expect(shown.row).toMatchObject({
          artifactId: lineageId,
          artifactRevision: 1,
          artifactReference: "cake://artifact/tap-counter@r1",
        });
        const restored = yield* call("artifacts.restore", {
          lineageId,
          sourceRevision: 1,
          expectedRevision: 2,
        });
        expect(restored.row).toMatchObject({ artifactId: lineageId, artifactRevision: 3 });
        const copy = yield* call("widgets.instantiate", {
          id: "second-counter",
          title: "Second counter",
          reference: "cake://artifact/tap-counter@r3",
          initialState: { count: 0 },
          fallback: { markdown: "Another counter." },
        });
        expect(copy.row).toMatchObject({ artifactId: "second-counter", artifactRevision: 1 });
        const note = yield* call("artifacts.create", {
          artifact: { id: "notes", kind: "markdown", markdown: "One" },
        });
        expect(note.row).toMatchObject({ artifactId: "notes", artifactRevision: 1 });
        const edited = yield* call("artifacts.update", {
          lineageId: "notes",
          expectedRevision: 1,
          edits: [{ oldText: "One", newText: "Two" }],
        });
        expect(edited.row).toMatchObject({ artifactId: "notes", artifactRevision: 2 });

        const attached = yield* call("widgets.attach", {
          id: "counter-tab",
          lineageId,
          slot: "tab",
          target: { kind: "session", sessionId },
        });
        expect(attached.result).toEqual({ attached: true });
        expect(attachments).toHaveBeenCalledWith(
          "widgets.attach",
          expect.objectContaining({ lineageId }),
          expect.any(AbortSignal),
          undefined,
          undefined,
        );

        // Revision instructions are how Pi's specialist is asked. They must not reach it.
        const instructed = yield* call("artifacts.replace", {
          lineageId,
          expectedRevision: 3,
          instructions: "Make it blue",
        });
        expect(instructed.row?.state).toBe("error");
        expect(instructed.result).toContain("Invalid artifacts.replace input");
        noPi();
      }),
      yield* temporaryRoot,
    );
  }),
);

it.effect("instantiates a project skill's widget template from an integration session", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const skill = join(root, ".agents", "skills", "board");
    yield* Effect.promise(async () => {
      await mkdir(skill, { recursive: true });
      await writeFile(join(skill, "SKILL.md"), "---\nname: board\ndescription: A board\n---\n");
      await writeFile(
        join(skill, "widget.json"),
        JSON.stringify({ language: "html", source: "board.html" }),
      );
      await writeFile(
        join(skill, "board.html"),
        "<!doctype html><html><body><h1>Board</h1></body></html>",
      );
    });
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const instance = (template: string) => ({
          id: "my-board",
          title: "My board",
          template,
          initialState: { notes: [] },
          fallback: { markdown: "A board." },
        });
        const missing = yield* session.call("widgets.instantiate", instance("absent"));
        expect(missing.result).toContain("is not loaded in this session");
        const made = yield* session.call("widgets.instantiate", instance("board"));
        expect(made.row).toMatchObject({ artifactId: "my-board", artifactRevision: 1 });

        yield* Effect.promise(() =>
          writeFile(
            join(skill, "board.html"),
            "<!doctype html><html><body><h1>Better board</h1></body></html>",
          ),
        );
        const updated = yield* session.call("widgets.update-from-template", {
          lineageId: "my-board",
        });
        expect(updated.row).toMatchObject({ artifactId: "my-board", artifactRevision: 2 });
        const state = yield* session.call("artifacts.state.read", { lineageId: "my-board" });
        expect(state.result).toMatchObject({ version: 1, value: { notes: [] } });

        // The user's Update button asks and acts through the same open session.
        const widget = {
          lineageId: yield* Schema.decodeUnknownEffect(ArtifactLineageId)("my-board"),
          sessionId,
        };
        expect(yield* widgetTemplateUpdates.check(widget)).toEqual({
          updateAvailable: false,
          template: "board",
          exactRef: "cake://artifact/my-board@r2",
        });
        yield* Effect.promise(() => writeFile(join(skill, "board.html"), page("Best board")));
        expect(yield* widgetTemplateUpdates.check(widget)).toMatchObject({ updateAvailable: true });
        expect(
          yield* Effect.flip(widgetTemplateUpdates.check({ ...widget, sessionId: "not-open" })),
        ).toMatchObject({ message: expect.stringContaining("has not been assembled") });
        noPi();
      }),
      root,
    );
  }),
);

const page = (text: string) => `<!doctype html><html><body><h1>${text}</h1></body></html>`;
const programOf = Effect.fn("Test.programOf")(function* (lineageId: string) {
  const id = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(lineageId);
  const snapshot = (yield* (yield* ArtifactStorage).read(id))?.snapshot;
  return snapshot?.kind === "widget" ? snapshot.payload.source : undefined;
});
it.effect("saves, uses, replaces, restores and removes one of Cake's own widget templates", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const templates = join(root, "widget-templates");
    const saved = Effect.promise(() => readdir(templates).catch(() => []));
    const board = {
      name: "seats",
      description: "Seats of a room",
      instructions: "Data: {seats: number}.",
      language: "html",
      source: page("Version one"),
      sample: { seats: 4 },
    };
    const rendered: JsonValue[] = [];
    yield* inBackend(
      Effect.gen(function* () {
        const { call } = yield* openSession;
        const instance = (id: string) => ({
          id,
          title: "Seats",
          template: "seats",
          initialState: { seats: 12 },
          fallback: { markdown: "12 seats" },
        });

        // A session with no template gets nothing saved by calls that fail.
        for (const [change, reason] of [
          [{ source: page("cannot start") }, "ReferenceError"],
          [{ language: "react", source: "export default function (" }, "Expected identifier"],
          [
            { language: "react", source: 'import "not-installed"; export default () => null' },
            "not-installed",
          ],
          [{ name: "../escape" }, "Invalid widgets.templates.save input"],
          [{ name: ".versions" }, "Invalid widgets.templates.save input"],
          [{ name: "Seats/board" }, "Invalid widgets.templates.save input"],
          [{ description: "Two\nlines" }, "Invalid widgets.templates.save input"],
        ] as const) {
          const failed = yield* call("widgets.templates.save", { ...board, ...change });
          expect(failed.row?.state, JSON.stringify(change)).toBe("error");
          expect(failed.result).toContain(reason);
          expect(yield* saved).toEqual([]);
        }
        rendered.length = 0;

        const first = yield* call("widgets.templates.save", board);
        expect(first.result).toMatchObject({ name: "seats", saved: true });
        expect(first.result).not.toHaveProperty("replacedVersion");
        expect(first.row?.outputContent).toContainEqual(expect.objectContaining({ type: "image" }));
        expect(rendered).toEqual([{ seats: 4 }]);

        const { result: list } = yield* call("widgets.templates.list", {});
        expect(list.templates).toEqual([{ name: "seats", description: "Seats of a room" }]);
        const { result: guide } = yield* call("widgets.templates.read", { name: "seats" });
        expect(guide).toMatchObject({
          instructions: "Data: {seats: number}.",
          previousVersions: [],
        });
        expect(guide).not.toHaveProperty("source");
        // The example call works as it is.
        const example = yield* call(guide.example.command, guide.example.input);
        expect(example.row).toMatchObject({ artifactId: "my-seats", artifactRevision: 1 });
        expect(rendered.at(-1)).toEqual({ seats: 4 });
        const made = yield* call("widgets.instantiate", instance("hall"));
        expect(made.result).toMatchObject({
          execution: { reusedFrom: "template:seats", compiled: true },
        });

        const second = yield* call("widgets.templates.save", {
          ...board,
          source: page("Version two"),
        });
        expect(second.result).toMatchObject({ replacedVersion: 1 });
        // A failed replacement keeps the current version.
        yield* call("widgets.templates.save", { ...board, source: page("cannot start") });
        const { result: current } = yield* call("widgets.templates.read", {
          name: "seats",
          source: true,
        });
        expect(current).toMatchObject({ source: page("Version two"), previousVersions: [1] });
        expect(yield* programOf("hall")).toContain("Version one");
        expect(
          (yield* call("widgets.update-from-template", { lineageId: "hall" })).result,
        ).toMatchObject({ updated: true, template: "seats" });
        expect(yield* programOf("hall")).toContain("Version two");

        expect((yield* call("widgets.templates.restore", { name: "seats" })).result).toEqual({
          name: "seats",
          restored: 1,
          replaced: 2,
        });
        yield* call("widgets.instantiate", instance("older-again"));
        expect(yield* programOf("older-again")).toContain("Version one");

        expect((yield* call("widgets.templates.remove", { name: "seats" })).result).toEqual({
          name: "seats",
          removed: true,
          keptAsVersion: 3,
        });
        expect((yield* call("widgets.templates.list", {})).result).toMatchObject({
          templates: [],
          removed: ["seats"],
        });
        const gone = yield* call("widgets.instantiate", instance("too-late"));
        expect(gone.result).toContain("Cake has no template with that name either");
        const stuck = yield* call("widgets.update-from-template", { lineageId: "hall" });
        expect(stuck.row?.state).toBe("error");
        // Widgets that were made from it stay as they are.
        expect(yield* programOf("hall")).toContain("Version two");
        expect(
          (yield* call("artifacts.present", { reference: "cake://artifact/hall" })).row,
        ).toMatchObject({ artifactId: "hall", artifactRevision: 2 });
        expect((yield* call("artifacts.state.read", { lineageId: "hall" })).result).toMatchObject({
          value: { seats: 12 },
        });
        noPi();
      }),
      root,
      interactive,
      (_sessionId, { token }, _signal, initialState = null) =>
        Effect.suspend(() => {
          rendered.push(initialState);
          return inlineWidgetDocument(token)?.includes("cannot start")
            ? Effect.fail(
                new RenderedWidgetCaptureError({
                  kind: "widget",
                  message: "ReferenceError: board is not defined",
                }),
              )
            : Effect.succeed({ pngBase64: pixel, diagnostics: [] });
        }),
    );
  }),
);

const identityOf = (source: string) => ({
  sourceBytes: Buffer.byteLength(source),
  sourceSha256: createHash("sha256").update(source).digest("hex"),
});
it.effect("changes a widget template by its edits, and never over a newer version", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const file = join(root, "widget-templates", "seats", "widget.html");
    const program = `<!doctype html>
<html><body>
<h1>Seats</h1>
<p>“Row” – é</p>
<p>free</p><p>free</p>
</body></html>
`;
    let duringRender: ReturnType<WidgetTemplates["Service"]["save"]> | undefined;
    yield* inBackend(
      Effect.gen(function* () {
        const { call } = yield* openSession;
        const save = (input: JsonObject) =>
          call("widgets.templates.save", { name: "seats", ...input });
        const read = call("widgets.templates.read", { name: "seats", source: true });
        const first = yield* save({
          description: "Seats of a room",
          instructions: "Data: {seats: number}.",
          language: "html",
          source: program,
          sample: { seats: 4 },
        });
        // Also the last newline is saved, so the hash is that of the text that was sent.
        expect(first.result).toMatchObject({ version: 1, ...identityOf(program) });
        expect(first.result).not.toHaveProperty("reformatted");
        expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(program);
        expect((yield* read).result).toMatchObject({ version: 1, ...identityOf(program) });

        const edits = [
          { oldText: "<h1>Seats</h1>", newText: "<h1>Chairs</h1>" },
          { oldText: "– é", newText: "– è" },
        ];
        const edited = program.replace("<h1>Seats", "<h1>Chairs").replace("– é", "– è");
        const second = yield* save({ expectedVersion: 1, edits, sample: { seats: 5 } });
        expect(second.result).toMatchObject({
          version: 2,
          replacedVersion: 1,
          ...identityOf(edited),
        });
        expect(second.row?.outputContent).toContainEqual(
          expect.objectContaining({ type: "image" }),
        );
        const { result: current } = yield* read;
        expect(current).toMatchObject({
          description: "Seats of a room",
          instructions: "Data: {seats: number}.",
          source: edited,
          version: 2,
          previousVersions: [1],
        });
        expect(current.example.input.initialState).toEqual({ seats: 5 });

        for (const [input, reason] of [
          [{ expectedVersion: 1, edits }, "is at version 2; expected 1"],
          [{ expectedVersion: 2, edits }, "edits[0].oldText is not in the program"],
          // Pi's own edit would accept these quotes, and change the ones in the program.
          [
            { expectedVersion: 2, edits: [{ oldText: '"Row"', newText: "Row" }] },
            "must match exactly",
          ],
          [
            { expectedVersion: 2, edits: [{ oldText: "<p>free</p>", newText: "" }] },
            "must be unique",
          ],
          [
            { expectedVersion: 2, edits: [{ oldText: "Chairs", newText: "cannot start" }] },
            "ReferenceError",
          ],
          [{ expectedVersion: 2 }, "Send what changes"],
          [{ expectedVersion: 2, source: program, edits }, "Send only one of"],
          [{ edits }, "Invalid widgets.templates.save input"],
          [{ name: "tables", expectedVersion: 1, edits }, "no widget template"],
        ] as const) {
          const failed = yield* save(input);
          expect(failed.row?.state, JSON.stringify(input)).toBe("error");
          expect(failed.result).toContain(reason);
          expect((yield* read).result).toEqual(current);
        }

        // Somebody else changes only the instructions while Cake renders this change.
        const library = yield* WidgetTemplates;
        const theirs = (yield* library.read("seats"))!;
        duringRender = library.save({ ...theirs, sample: 1, instructions: "Theirs." });
        const late = yield* save({
          expectedVersion: 2,
          edits: [{ oldText: "Chairs", newText: "Stools" }],
        });
        expect(late.result).toContain("is at version 3; expected 2");
        expect((yield* read).result).toMatchObject({
          instructions: "Theirs.",
          source: edited,
          version: 3,
          previousVersions: [2, 1],
        });

        yield* call("widgets.templates.restore", { name: "seats", version: 1 });
        expect((yield* read).result).toMatchObject({ source: program, version: 4 });
      }),
      root,
      interactive,
      (_sessionId, { token }) =>
        Effect.gen(function* () {
          const competing = duringRender;
          duringRender = undefined;
          if (competing) yield* Effect.orDie(competing);
          if (inlineWidgetDocument(token)?.includes("cannot start"))
            return yield* new RenderedWidgetCaptureError({
              kind: "widget",
              message: "ReferenceError: board is not defined",
            });
          return { pngBase64: pixel, diagnostics: [] };
        }),
    );
  }),
);

it.effect("saves a widget template from a workspace file, and from no other", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const outside = yield* temporaryRoot;
    const program = `${page("From a file")}\n`;
    yield* Effect.promise(async () => {
      await mkdir(join(root, "widgets"));
      await writeFile(join(root, "widgets", "seats.html"), program);
      await writeFile(join(root, "binary.html"), Buffer.from([0xff, 0xfe, 0x00]));
      await writeFile(join(outside, "secret.html"), page("Secret"));
      await symlink(join(outside, "secret.html"), join(root, "link.html"));
      await symlink(outside, join(root, "folder"));
    });
    const board = {
      name: "seats",
      description: "Seats of a room",
      instructions: "Data: {seats: number}.",
      language: "html",
      sample: { seats: 4 },
    };
    yield* inBackend(
      Effect.gen(function* () {
        const { call } = yield* openSession;
        for (const [path, reason] of [
          [join(outside, "secret.html"), "must be relative"],
          ["../secret.html", "traversal"],
          ["widgets/../../secret.html", "traversal"],
          ["link.html", "outside the authorized Working Directory"],
          ["folder/secret.html", "outside the authorized Working Directory"],
          ["widgets", "must identify a file"],
          ["binary.html", "not UTF-8 text"],
          ["missing.html", "ENOENT"],
        ] as const) {
          const refused = yield* call("widgets.templates.save", { ...board, path });
          expect(refused.row?.state, path).toBe("error");
          expect(refused.result).toContain(reason);
          expect(refused.result).not.toContain("<h1>");
        }
        expect((yield* call("widgets.templates.list", {})).result.templates).toEqual([]);

        const saved = yield* call("widgets.templates.save", {
          ...board,
          path: "widgets/seats.html",
        });
        expect(saved.result).toMatchObject({ version: 1, ...identityOf(program) });
        yield* Effect.promise(() =>
          writeFile(join(root, "widgets", "seats.html"), page("Changed file")),
        );
        const changed = yield* call("widgets.templates.save", {
          name: "seats",
          expectedVersion: 1,
          path: "widgets/seats.html",
        });
        expect(changed.result).toMatchObject({
          version: 2,
          ...identityOf(page("Changed file")),
        });
        expect((yield* call("widgets.templates.read", { name: "seats" })).result).toMatchObject({
          instructions: "Data: {seats: number}.",
          version: 2,
        });
      }),
      root,
    );
  }),
);

it.effect("prefers a project skill's template to Cake's own of the same name, and says so", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const skill = join(root, ".agents", "skills", "board");
    yield* Effect.promise(async () => {
      await mkdir(skill, { recursive: true });
      await writeFile(join(skill, "SKILL.md"), "---\nname: board\ndescription: A board\n---\n");
      await writeFile(
        join(skill, "widget.json"),
        JSON.stringify({ language: "html", source: "board.html" }),
      );
      await writeFile(join(skill, "board.html"), page("From the skill"));
    });
    yield* inBackend(
      Effect.gen(function* () {
        const { call } = yield* openSession;
        const make = (id: string) =>
          call("widgets.instantiate", {
            id,
            title: "Board",
            template: "board",
            initialState: {},
            fallback: { markdown: "A board." },
          });
        const saved = yield* call("widgets.templates.save", {
          name: "board",
          description: "A board",
          instructions: "Data: {}.",
          language: "html",
          source: page("From Cake"),
          sample: {},
        });
        expect(saved.result.notice).toContain("means the skill's template");
        expect((yield* call("widgets.templates.read", { name: "board" })).result.notice).toContain(
          "means the skill's template",
        );
        expect((yield* make("one")).result.execution.reusedFrom).toBe("skill:board");

        // A broken skill template fails; it doesn't turn into another program.
        yield* Effect.promise(() => writeFile(join(skill, "widget.json"), "{}"));
        const broken = yield* call("widgets.update-from-template", { lineageId: "one" });
        expect(broken.result).toContain("could not be prepared");

        // Without a template of its own, the skill no longer hides Cake's.
        yield* Effect.promise(() => rm(join(skill, "widget.json")));
        expect(
          (yield* call("widgets.update-from-template", { lineageId: "one" })).result,
        ).toMatchObject({ updated: true });
        expect(yield* programOf("one")).toContain("From Cake");
      }),
      root,
    );
  }),
);

const nativeFile = (directory: string, ref: string) =>
  join(
    directory,
    ".cake-interactive-fixture",
    `${createHash("sha256").update(ref).digest("hex")}.json`,
  );
/** Pages of one turn each, newest first. The cursor is the number of parts still older. */
function pageOf(snapshot: IntegrationSnapshot, end = snapshot.parts?.length ?? 0) {
  const parts = snapshot.parts?.slice(0, end) ?? [];
  const start = parts.findLastIndex((part) => part.kind === "text" && part.role === "user");
  return {
    ...snapshot,
    parts: parts.slice(Math.max(start, 0)),
    ...(start > 0 ? { cursor: String(start) } : null),
  };
}
/** Adds branching, and history in pages. A copy keeps every row up to the chosen message. */
async function branch(directory: string, ref: string, messageId: string) {
  const { parts, ...rest } = JSON.parse(await readFile(nativeFile(directory, ref), "utf8"));
  const nativeRef = `${ref}-fork`;
  const end = parts.findIndex((part: { id: string }) => part.id === messageId);
  await writeFile(
    nativeFile(directory, nativeRef),
    JSON.stringify({ ...rest, parts: parts.slice(0, end + 1) }),
  );
  return { nativeRef };
}
const { inspect } = interactive.history!;
const forking: CakeIntegration = {
  ...interactive,
  capabilities: { ...interactive.capabilities, fork: true },
  history: {
    async inspect(binding, directory) {
      const snapshot = await inspect(binding, directory);
      return snapshot && pageOf(snapshot);
    },
    async page(binding, directory, cursor) {
      return pageOf((await inspect(binding, directory))!, Number(cursor));
    },
    fork: ({ nativeRef }, directory, { messageId }) => branch(directory, nativeRef, messageId),
  },
  async open(request) {
    const session = await interactive.open(request);
    return {
      ...session,
      snapshot: async () => pageOf(await session.snapshot()),
      history: async (cursor) => pageOf(await session.snapshot(), Number(cursor)),
      fork: (messageId) => branch(request.workingDirectory, request.nativeRef, messageId),
    };
  },
};
it.effect.each([{ source: "open" }, { source: "closed" }])(
  "forks a session that is $source with only the cards shown by then, across pages of history",
  ({ source }) =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      yield* inBackend(
        Effect.gen(function* () {
          const session = yield* openSession;
          const { rows } = yield* session.ask("Show the test results");
          const forkedAt = (yield* session.handle.snapshot()).parts.at(-1)!.id;
          // Two later turns, so that the forked message is two pages back.
          yield* session.ask("Build a counter");
          yield* session.ask("Rename the button");
          expect((yield* session.handle.snapshot()).parts.map((part) => part.id)).not.toContain(
            forkedAt,
          );
          const location = { workingDirectory: root, sessionDirectory: join(root, "sessions") };
          const fork =
            source === "open"
              ? yield* session.handle.fork(forkedAt, "Branch")
              : yield* forkOriginal(
                  { sessionId, ...location },
                  { messageId: forkedAt, title: "Branch", destinationWorkingDirectory: root },
                );
          expect(fork.artifactPointers.map((pointer) => pointer.lineageId)).toEqual([
            "test-results",
          ]);
          const saved = yield* (yield* SessionCardStorage).get(fork.sessionId);
          expect(saved.map((card) => card.callId)).toEqual(rows.map((row) => row.id));
          const cold = yield* (yield* CakeSessionRuntimes).inspect({
            sessionId: fork.sessionId,
            ...location,
          });
          expect(cold.parts.filter((part) => part.kind === "tool")).toEqual(rows);
        }),
        root,
        forking,
      );
    }),
);

it.effect("opens and previews a conversation whose card record is damaged, and says so", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    yield* inBackend(
      Effect.flatMap(openSession, ({ ask }) => ask("Show the test results")),
      root,
    );
    const file = join(root, "state", "session-cards", recoveryRecordFileName(sessionId));
    const damaged = (yield* Effect.promise(() => readFile(file, "utf8"))).slice(0, -20);
    yield* Effect.promise(() => writeFile(file, damaged));
    const warning = expect.objectContaining({
      kind: "notice",
      tone: "warning",
      title: "Questions, visuals, widgets and message sources are missing",
      detail: expect.stringContaining(file),
    });
    yield* inBackend(
      Effect.gen(function* () {
        const cold = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          workingDirectory: root,
          sessionDirectory: join(root, "sessions"),
        });
        expect(cold.parts.at(-1)).toEqual(warning);
        expect(cold.parts).toHaveLength(4);
        const session = yield* openSession;
        const opened = (yield* session.handle.snapshot()).parts;
        expect(opened).toEqual(cold.parts);
        expect(opened.find((part) => part.kind === "tool")).not.toHaveProperty("artifactId");
        // New cards still work while the conversation is open, below a warning that stays put.
        const { rows } = yield* session.ask("Build a counter");
        expect(rows.at(-1)).toMatchObject({ artifactId: "tap-counter" });
        expect((yield* session.handle.snapshot()).parts[3]).toEqual(warning);
        // Cleanup refuses to run past the damage, which is left as it was found.
        yield* Effect.flip(collectGarbage());
        expect((yield* catalog).toSorted()).toEqual(["tap-counter", "test-results"]);
        expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(damaged);
      }),
      root,
    );
  }),
);

it.effect.each([{ prompt: "Ask, then time out" }, { prompt: "Ask with execute, then time out" }])(
  "closes a question when its turn ends without waiting for it: $prompt",
  ({ prompt }) =>
    Effect.gen(function* () {
      yield* inBackend(
        Effect.gen(function* () {
          const session = yield* openSession;
          const settled = yield* session.send(prompt);
          const asked = yield* session.nextQuestion;
          expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "failed" });
          let event = yield* Queue.take(session.events);
          while (event.type !== "interview-closed") event = yield* Queue.take(session.events);
          expect(event.interviewRequestId).toBe(asked.interviewRequestId);
          expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
          // A click that was already on its way is refused, so the user is not told it was sent.
          yield* Effect.flip(
            session.respond(asked, { cancelled: false, value: { region: "eu-west" } }),
          );
        }),
        yield* temporaryRoot,
      );
    }),
);

it.effect("closes the question at once, even while Cake is busy settling an earlier turn", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const session = yield* openSessionWith({
          onTurnSettled: () =>
            Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(release))),
        });
        yield* session.send("Hello");
        yield* Deferred.await(reached);
        yield* session.handle.prompt("Ask with execute, then time out");
        yield* session.nextQuestion;
        let event = yield* Queue.take(session.events);
        while (event.type !== "interview-closed") event = yield* Queue.take(session.events);
        expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
        yield* Deferred.succeed(release, undefined);
      }),
      yield* temporaryRoot,
    );
  }),
);

it.effect("never opens a session with private tools for an agent that keeps its own", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const open = vi.fn(interactive.open);
    const error = yield* runInBackend(
      Effect.gen(function* () {
        const { runtime, ...rest } = options({
          cwd: root,
          sessionDir: join(root, "sessions"),
          agentDir: join(root, "agent"),
          sessionId,
          newSession: true,
          initialConfiguration: {
            integration: interactive.id,
            provider: "fixture",
            modelId: "fixture-model",
            thinkingLevel: "off",
            fastMode: false,
          },
        });
        const sessions = yield* CakeSessionRuntimes;
        return yield* Effect.flip(
          sessions.acquire({ ...rest, runtime: { ...runtime, privateTools: [] } }),
        );
      }),
      root,
      { ...interactive, open },
    );
    expect(error.message).toMatch(/can’t limit its agent to the tools that Cake gives it/);
    expect(open).not.toHaveBeenCalled();
  }),
);
