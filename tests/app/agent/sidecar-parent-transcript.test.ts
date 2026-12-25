import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { describe, expect } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { ReviewThreadRecord } from "../../../src/contracts/reviews/review-contract";
import {
  renderProjectedParentTranscript,
  reviewSidecarSystemPrompt,
  writeDiscussionParentContext,
} from "../../../src/services/pi/runtime/sidecar-runtime";

const text = (id: string, role: "user" | "assistant", body: string, extra = {}): UiPart => ({
  id,
  kind: "text",
  role,
  text: body,
  status: "complete",
  ...extra,
});

describe("snapshot-projected parent transcript", () => {
  it("renders messages and rich parts in the Pi projection's section format", () => {
    const projection = renderProjectedParentTranscript({
      sessionId: "parent-1",
      integration: "acme-cloud",
      parts: [
        { id: "ctx", kind: "context", title: "Task", text: "Fix the login flow" },
        text("u1", "user", "Why does login fail?", { entryId: "entry-u1" }),
        { id: "r1", kind: "reasoning", text: "private reasoning", status: "complete" },
        {
          id: "t1",
          kind: "tool",
          name: "bash",
          input: '{"command":"npm test"}',
          output: "1 failing test",
          state: "success",
        },
        {
          id: "c1",
          kind: "command",
          command: "git status",
          output: "clean",
          excludeFromContext: false,
          state: "success",
        },
        {
          id: "c2",
          kind: "command",
          command: "secret",
          output: "hidden",
          excludeFromContext: true,
          state: "success",
        },
        {
          id: "a1",
          kind: "attachment",
          name: "notes.md",
          mediaType: "text/markdown",
          attachmentKind: "file",
          data: "BASE64-DATA",
        },
        { id: "n1", kind: "notice", tone: "error", title: "Provider error", detail: "Rate limit" },
        { id: "k1", kind: "compaction", summary: "Earlier work summarized", tokensBefore: 10 },
        text("a2", "assistant", "The token expired."),
        text("q1", "user", "Queued follow-up", { deliveryState: "queued" }),
        text("d1", "user", "Unsent draft", { draft: true }),
      ],
    });

    expect(projection).toContain("Session: parent-1\nIntegration: acme-cloud");
    expect(projection).toContain("## context · ctx\n\nTask\n\nFix the login flow");
    expect(projection).toContain("## user · entry-u1\n\nWhy does login fail?");
    expect(projection).toContain(
      '## tool · t1\n\nbash (success)\n\nInput:\n{"command":"npm test"}\n\nOutput:\n1 failing test',
    );
    expect(projection).toContain("## command · c1\n\n$ git status (success)\n\nclean");
    expect(projection).toContain("## attachment · a1\n\nnotes.md (text/markdown)");
    expect(projection).toContain("## notice (error) · n1\n\nProvider error\n\nRate limit");
    expect(projection).toContain("## compaction · k1\n\nEarlier work summarized");
    expect(projection).toContain("## assistant · a2\n\nThe token expired.");
    expect(projection.indexOf("entry-u1")).toBeLessThan(projection.indexOf("## assistant · a2"));
    for (const omitted of [
      "private reasoning",
      "hidden",
      "BASE64-DATA",
      "Queued follow-up",
      "Unsent draft",
    ])
      expect(projection).not.toContain(omitted);
  });

  it("clips oversized parts and keeps the newest sections within the budget", () => {
    const projection = renderProjectedParentTranscript({
      sessionId: "parent-1",
      integration: "acme-cloud",
      parts: [
        {
          id: "big-tool",
          kind: "tool",
          name: "read",
          input: "i".repeat(10_000),
          output: "o".repeat(20_000),
          state: "success",
        },
        ...Array.from({ length: 12 }, (_, index) =>
          text(`m${index}`, index % 2 ? "assistant" : "user", `${index}:${"x".repeat(60_000)}`),
        ),
        text("latest", "assistant", "y".repeat(200_000)),
      ],
    });

    expect(projection.length).toBeLessThanOrEqual(524_288);
    expect(projection).toContain("## assistant · latest");
    expect(projection).toContain(
      `${"y".repeat(65_536)}\n… [${200_000 - 65_536} characters omitted]`,
    );
    // Older sections fall out first; the newest dialogue survives.
    expect(projection).toContain("## assistant · m11");
    expect(projection).not.toContain("## tool · big-tool");
    expect(projection).not.toContain("## user · m0");

    const tool = renderProjectedParentTranscript({
      sessionId: "parent-1",
      integration: "acme-cloud",
      parts: [
        {
          id: "big-tool",
          kind: "tool",
          name: "read",
          input: "i".repeat(10_000),
          output: "o".repeat(20_000),
          state: "success",
        },
      ],
    });
    expect(tool).toContain(
      `Input:\n${"i".repeat(4_096)}\n… [${10_000 - 4_096} characters omitted]`,
    );
    expect(tool).toContain(
      `Output:\n${"o".repeat(8_192)}\n… [${20_000 - 8_192} characters omitted]`,
    );
  });

  it("states an empty parent cleanly", () => {
    expect(
      renderProjectedParentTranscript({ sessionId: "parent-1", integration: "acme", parts: [] }),
    ).toMatch(/Integration: acme\n\n[\s\S]*The parent conversation has no messages yet\.\n$/);
  });

  it.effect("rewrites the read-only context file as the parent gains turns", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cake-sidecar-" });
      const target = path.join(directory, "parent.md");
      const write = (parts: ReadonlyArray<UiPart>) =>
        writeDiscussionParentContext(fileSystem, path, {
          cwd: directory,
          parentSessionRoot: directory,
          parent: {
            _tag: "Projected",
            transcript: { sessionId: "parent-1", integration: "acme", parts },
          },
          target,
        });
      yield* write([text("u1", "user", "First turn")]);
      yield* write([
        text("u1", "user", "First turn"),
        text("a1", "assistant", "Second turn reply"),
      ]);
      const content = yield* fileSystem.readFileString(target);
      expect(content).toContain("## user · u1\n\nFirst turn");
      expect(content).toContain("## assistant · a1\n\nSecond turn reply");
      expect(((yield* fileSystem.stat(target)).mode ?? 0) & 0o777).toBe(0o400);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );
});

describe("side chat system prompt", () => {
  const thread = {
    sessionId: "parent-1",
    anchor: {
      view: "message",
      path: "session:parent-1/message/m1",
      start: { diffLine: 0 },
      end: { diffLine: 0 },
      selectedText: "The token expired.",
      contextBefore: "",
      contextAfter: "",
      diff: "",
      messageId: "m1",
      entryId: "entry-m1",
    },
  } as unknown as ReviewThreadRecord;

  it("keeps the Pi parent prompt unchanged", () => {
    const prompt = reviewSidecarSystemPrompt(thread, "/context/parent.md");
    expect(prompt).toContain("You have the originating conversation's applicable permissions");
    expect(prompt).toContain("Anchored Pi entry: entry-m1");
    expect(prompt).not.toContain("integration");
    expect(reviewSidecarSystemPrompt(thread, "/context/parent.md", "pi")).toBe(prompt);
  });

  it("describes a non-Pi parent accurately and keeps Cake parent routing", () => {
    const prompt = reviewSidecarSystemPrompt(thread, "/context/parent.md", "acme-cloud");
    expect(prompt).toContain("The parent conversation runs on the acme-cloud integration");
    expect(prompt).toContain("this side chat runs locally on Pi");
    expect(prompt).toContain('sessions.send with input { sessionId: "parent"');
    expect(prompt).toContain("You have this project's applicable local permissions and tools");
    expect(prompt).toContain("Anchored parent entry: entry-m1");
    expect(prompt).not.toContain("Pi entry");
    expect(prompt).not.toContain("originating conversation's applicable permissions");
  });
});
