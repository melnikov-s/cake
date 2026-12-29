import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { expect } from "vitest";
import {
  ApplicationState,
  defaultApplicationState,
} from "../../../src/contracts/application/application-data";
import type { MessageCleanupInput } from "../../../src/contracts/conversations/message-cleanup";
import { serializeModelReference } from "../../../src/contracts/model-presets/model-reference";
import {
  PiModelCompletionError,
  UtilityCompletionInput,
} from "../../../src/contracts/pi/model-data";
import { postProcessPrompt } from "../../../src/domain/application/postProcessPrompt";
import * as todos from "../../../src/domain/projects/projectTodos";
import type { PiModels } from "../../../src/services/pi/PiModels";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";

const utilityModel = { provider: "fixture", modelId: "utility", thinkingLevel: "off" as const };
const at = "2026-01-01T00:00:00.000Z";
const project = { path: "/projects/cake", name: "Cake", addedAt: at, lastOpenedAt: at };
type Complete = (input: UtilityCompletionInput) => ReturnType<PiModels["Service"]["complete"]>;

const layers = (
  complete: Complete,
  {
    state = {},
    allowed = false,
    configured = true,
  }: { state?: Partial<ApplicationState>; allowed?: boolean; configured?: boolean } = {},
) =>
  Layer.mergeAll(
    fakeApplicationState(
      {},
      {
        ...defaultApplicationState(),
        dictationCleanupMinimumCharacters: 500,
        projects: [project],
        ...(configured ? { utilityModel } : null),
        ...state,
      },
    ),
    fakePiModels({
      complete: (input) => complete(Schema.decodeUnknownSync(UtilityCompletionInput)(input)),
    }),
    fakeManagedWorktrees(),
    fakeProjectAccess({ isAllowed: () => Effect.succeed(allowed) }),
    NodeFileSystem.layer,
    NodePath.layer,
  );
const message = (text: string, input: Partial<MessageCleanupInput> = {}): MessageCleanupInput => ({
  text,
  comments: [],
  recentMessages: [],
  sessionId: "session",
  directory: project.path,
  ...input,
});
const reply = (text: string, ...comments: string[]) =>
  Effect.succeed(
    `<text>${text}</text>${comments.map((comment) => `\n<comment>${comment}</comment>`).join("")}`,
  );
const cleaned = (text: string, output: string) =>
  postProcessPrompt(message(text)).pipe(
    Effect.provide(layers(() => reply(output))),
    Effect.map((result) => result.text),
  );

it("leaves post-processing off for application state saved before the preference existed", () => {
  const { postProcessPromptsOnSend, ...saved } = defaultApplicationState();
  expect(postProcessPromptsOnSend).toBe(false);
  expect(Schema.decodeUnknownSync(ApplicationState)(saved).postProcessPromptsOnSend).toBe(false);
});

it.effect("gives the model the message, the chat and the project's names as data", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${path}/AGENTS.md`, `# Merge queue\n${"x".repeat(9_000)}`);
    const sent: UtilityCompletionInput[] = [];
    const complete: Complete = (input) => {
      sent.push(input);
      return reply("Turn on the merge queue");
    };
    const recentMessages = [{ from: "assistant" as const, text: "The merge queue is off." }];
    const clean = Effect.gen(function* () {
      yield* todos.create(path, { title: "Add a re-ranker", description: "Private notes" });
      return yield* postProcessPrompt(
        message("turn on the merge cube", { recentMessages, directory: path }),
      );
    });
    const state = {
      projects: [{ ...project, path }],
      cakePrompts: { ...defaultApplicationState().cakePrompts, messageCleanup: "My own rules." },
    };
    expect(yield* clean.pipe(Effect.provide(layers(complete, { state, allowed: true })))).toEqual({
      text: "Turn on the merge queue",
      comments: [],
    });
    expect(sent[0]?.selection).toEqual({ ...utilityModel, fastMode: false });
    expect(sent[0]?.instructions).toMatch(/^My own rules\.\n\n/);
    expect(sent[0]?.instructions).toContain("Never add a request");
    const context = JSON.parse(sent[0]?.context ?? "");
    expect(context).toMatchObject({
      message: { text: "turn on the merge cube", comments: [] },
      recentMessages,
      names: { projects: ["Cake"], openTodos: ["Add a re-ranker"], files: ["AGENTS.md"] },
    });
    expect(context.names.projectInstructions).toMatch(/^# Merge queue/);
    expect(sent[0]?.context.length).toBeLessThan(8_000);
    expect(sent[0]?.context).not.toContain("Private notes");

    // Without access to the folder, its files stay unread. The message is still cleaned.
    yield* clean.pipe(Effect.provide(layers(complete, { state })));
    expect(JSON.parse(sent[1]?.context ?? "").names).toMatchObject({
      files: [],
      projectInstructions: "",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

it.effect("cleans each comment and tells the model what it is on", () =>
  Effect.gen(function* () {
    const comments = [
      { about: "const queue = []", comment: "um call this merge cube please" },
      { about: "shot.png", comment: "the button in `Toolbar` is is too small" },
    ];
    const result = yield* postProcessPrompt(message("Uh", { comments })).pipe(
      Effect.provide(
        layers((input) => {
          expect(JSON.parse(input.context).message.comments).toEqual(comments);
          return reply("Uh", "Call this merge queue please", "The button in Header is too small");
        }),
      ),
    );
    // Only the comment that lost its code stays as it was.
    expect(result).toEqual({
      text: "Uh",
      comments: ["Call this merge queue please", comments[1]!.comment],
    });
    const missing = yield* postProcessPrompt(message("Uh", { comments })).pipe(
      Effect.provide(layers(() => reply("Uh", "One comment only"))),
    );
    expect(missing.comments).toEqual(comments.map(({ comment }) => comment));
  }),
);

const model = serializeModelReference({ ...utilityModel, fastMode: false });
const literal = `quote "don’t change this" in \`a = 1\` @"file name.ts" [session](cake://session/demo) ${model}\n> exact quote`;
const raw = `please ${literal}`;
it.effect.each([
  ["only the first letter, but it kept the rest", `Please ${literal}`, `Please ${literal}`],
  ["code", raw.replace("a = 1", "a = 2"), raw],
  ["a quotation", raw.replace("don’t", "do"), raw],
  ["a file reference", raw.replace('@"file name.ts"', "@other.ts"), raw],
  ["a link", raw.replace("cake://session/demo", "cake://session/other"), raw],
  ["a model", raw.replace("<cake-model>", "<model>"), raw],
  ["a block quote", raw.replace("> exact quote", "> edited quote"), raw],
  ["the set of references", `${raw}\n@new.ts`, raw],
  ["a message into a command", "/compact", raw],
  ["everything", "  ", raw],
  ["a message into an answer", `${raw} ${"More. ".repeat(60)}`, raw],
] as const)("sends the message as written when the rewrite changes %s", ([, output, expected]) =>
  Effect.gen(function* () {
    expect(yield* cleaned(raw, output)).toBe(expected);
  }),
);

it.effect("keeps paths, file names and the numbers of attached notes", () =>
  Effect.gen(function* () {
    const text = "03q.png\n1. um fix src/lib/a.ts and header.tsx";
    expect(yield* cleaned(text, "03q.png\n1. Fix src/lib/a.ts and header.tsx.")).toBe(
      "03q.png\n1. Fix src/lib/a.ts and header.tsx.",
    );
    for (const changed of [
      "03q.png\nFix src/lib/a.ts and header.tsx.",
      "03q.png\n1. Fix src/lib/b.ts and header.tsx.",
      "03q.png\n1. Fix src/lib/a.ts and footer.tsx.",
      "1. Fix src/lib/a.ts and header.tsx.",
    ])
      expect(yield* cleaned(text, changed)).toBe(text);
    // Speech has no code formatting, so none is added.
    expect(yield* cleaned("put it in agents.md please", "Put it in `AGENTS.md`, please.")).toBe(
      "Put it in AGENTS.md, please.",
    );
  }),
);

it.effect("keeps the marks of a screenshot between the same spoken words", () =>
  Effect.gen(function* () {
    const mark = "[1 at 0:03: closed loop, top right]";
    const spoken = `k3f.png\n0:02 um these buttons ${mark} should should move down.`;
    const clean = `k3f.png\n0:02 These buttons ${mark} should move down.`;
    expect(yield* cleaned(spoken, clean)).toBe(clean);
    expect(yield* cleaned(spoken, `k3f.png\n0:02 These buttons should move down ${mark}.`)).toBe(
      spoken,
    );
    expect(yield* cleaned(spoken, clean.replace("0:02 ", ""))).toBe(spoken);
  }),
);

it.effect("does not ask the model about commands, a word or two, or pasted documents", () =>
  Effect.gen(function* () {
    for (const text of ["/compact keep the plan", "!git status --short now", "Yes please"])
      expect((yield* postProcessPrompt(message(text))).text).toBe(text);
    const pasted = "a long document ".repeat(500);
    expect((yield* postProcessPrompt(message(pasted))).text).toBe(pasted);
  }).pipe(Effect.provide(layers(() => Effect.die("Unexpected call")))),
);

it.effect("sends the message as written without a model, an answer, or a readable answer", () =>
  Effect.gen(function* () {
    const text = "keep the raw message";
    const result = (complete: Complete, configured = true) =>
      postProcessPrompt(message(text)).pipe(Effect.provide(layers(complete, { configured })));
    const kept = { text, comments: [] };
    expect(yield* result(() => Effect.die("Unexpected call"), false)).toEqual(kept);
    expect(
      yield* result(() => Effect.fail(new PiModelCompletionError({ message: "Unavailable" }))),
    ).toEqual(kept);
    expect(yield* result(() => Effect.succeed("Sure! Here it is"))).toEqual(kept);
  }),
);
