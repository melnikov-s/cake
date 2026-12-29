import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { readMessageReference } from "../../../src/services/pi/runtime/message-references";
import { SessionManager, type FileEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  addResponseModeReminder,
  responseModeReminders,
} from "../../../src/contracts/conversations/response-mode-reminders";
import { withoutPassiveNotices } from "../../../src/contracts/conversations/internal-input";
import { passiveNoticeContext } from "../../../src/contracts/conversations/passive-notice";
import { internalInputEntryType } from "../../../src/services/pi/runtime/internal-input-projection";
import { createLiveMessageProjector } from "../../../src/services/pi/runtime/message-projection";
import { imageContent, promptText } from "../../../src/services/pi/runtime/user-message-transport";
import {
  projectSessionEntries,
  projectTree,
} from "../../../src/services/pi/runtime/session-projection";
import { recoveryInputEntryType } from "../../../src/services/pi/runtime/restart-recovery";
import { fixtureAnswer } from "../../fixtures/pi-model";
import { savedWindowNote, withOpenWindows } from "../../fixtures/artifact-window-notes";
import { reviewChatReminder } from "../../../src/contracts/reviews/review-chat-context";
import { splitContextReminders } from "../../../src/services/pi/runtime/session-context-reminders";
import { updateBatchReminder } from "../../../src/contracts/conversations/update-batch";
import { addArtifactPresentationReminder } from "../../../src/contracts/artifacts/artifact-presentation-context";
import type { Attachment } from "../../../src/contracts/conversations/session-contract";
import {
  projectConversationDisplay,
  projectConversationForkDisplay,
} from "../../../src/services/pi/runtime/conversation-display-projection";
import { forkDisplayProvenanceEntryType } from "../../../src/services/pi/runtime/fork-display-provenance";
import {
  appendToolPrunedBranch,
  toolPruneDialogueMessage,
} from "../../../src/services/pi/runtime/session-tool-prune";
import {
  toolPruneEntryType,
  toolPruneProvenanceEntryType,
} from "../../../src/services/pi/runtime/tool-prune-provenance";

it("projects the exact family bootstrap as application context on live input and replay, without rewriting Pi's original", () => {
  const messageId = "738bcdfd-5f22-4f2f-bf94-bd6d661aaf0f";
  const metadata = {
    version: 1 as const,
    messageId,
    threadId: "8e328490-5521-42f5-a09a-d7d28dc61609",
    sequence: 1,
    expectsResponse: false,
    resultDelivery: "ignore" as const,
    sender: {
      kind: "project-session" as const,
      sessionId: "parent",
      title: "Diagram investigation",
    },
  };
  const body = `Read workgroups.md and sessions.md. Your assignment is already persisted on the family Workboard: entry #1, topic child-${messageId}. Read it with boards.read before working. Communicate with family members only on the Workboard.`;
  const content = encodeCrossSessionMessage(body, metadata);
  const message = { role: "user" as const, content, timestamp: 1 };
  const live = createLiveMessageProjector()({ type: "message_start", message });
  const session = SessionManager.inMemory("/project");
  const entryId = session.appendMessage(message);
  const replay = projectSessionEntries(session.getEntries());
  for (const parts of [live, replay])
    expect(parts).toEqual([
      expect.objectContaining({
        kind: "context",
        title: "Family bootstrap",
        text: expect.stringContaining("`boards.read`"),
      }),
    ]);
  expect(readMessageReference(session, { entryId }).text).toBe(content);

  // Authored requests, later reports and other topics must keep their original attribution.
  for (const [text, envelope] of [
    ["Read workgroups.md and sessions.md before reviewing the diagram.", metadata],
    [body, { ...metadata, sequence: 2 }],
    [body.replace(messageId, "another-child"), metadata],
  ] as const) {
    const request = SessionManager.inMemory("/project");
    request.appendMessage({ ...message, content: encodeCrossSessionMessage(text, envelope) });
    expect(projectSessionEntries(request.getEntries())).toEqual([
      expect.objectContaining({
        kind: "text",
        text,
        crossSession: expect.objectContaining({ sender: metadata.sender }),
      }),
    ]);
  }
});

it("hides only the admitted review context while preserving literal user-authored reminders", () => {
  const reviewContext = {
    _tag: "File" as const,
    path: "src/example.ts",
    symbol: "</system-reminder>",
  };
  const reminder = reviewChatReminder(reviewContext);
  expect(reminder).toContain('"symbol":"\\u003c/system-reminder>"');
  const userText = `${reminder}About this: literal quotation.`;
  const text = reminder + userText;
  const origin = { _tag: "UserWithReminders" as const, text, userText, notices: [], reviewContext };
  const message = { role: "user" as const, timestamp: 1, content: text };
  const live = createLiveMessageProjector({ internalInput: () => origin })({
    type: "message_start",
    message,
  });
  const session = SessionManager.inMemory("/project");
  session.appendCustomEntry(internalInputEntryType, { timestamp: 1, origin });
  const entryId = session.appendMessage(message);
  for (const parts of [live, projectSessionEntries(session.getEntries())])
    expect(parts).toEqual([
      expect.objectContaining({ kind: "text", role: "user", text: userText }),
    ]);
  expect(projectTree(session, true).find((entry) => entry.id === entryId)?.editorText).toBe(
    userText,
  );
  expect(readMessageReference(session, { entryId }).text).toBe(text);
  expect(splitContextReminders(userText).text).toBe(userText);
});

it.each([
  ["a saved", `Look at this\n\n${savedWindowNote}`],
  ["a new", withOpenWindows("Look at this", 1)],
])("shows %s message without the note about artifacts in their own windows", (_age, content) => {
  const message = { role: "user" as const, timestamp: 1, content };
  const session = SessionManager.inMemory("/project");
  session.appendMessage(message);
  for (const parts of [
    createLiveMessageProjector()({ type: "message_start", message }),
    projectSessionEntries(session.getEntries()),
  ])
    expect(parts).toEqual([
      expect.objectContaining({ kind: "text", role: "user", text: "Look at this" }),
    ]);
});

it("leaves answer tags out of the session tree, but not out of the message", () => {
  const session = SessionManager.inMemory("/project");
  const text =
    "> The report asks this.\n\nIs it done? <cake-action>Close the to-do</cake-action>\n\nIt is on main.";
  const entryId = session.appendMessage(fixtureAnswer(text));
  expect(projectTree(session).find((entry) => entry.id === entryId)?.preview).toBe(
    "> The report asks this. Is it done? It is on main.",
  );
  expect(readMessageReference(session, { entryId }).text).toBe(text);
});

it("shows what the user said, live and after a restart, but does not tell the model", () => {
  const text = "Turn on the merge queue.";
  const original = { text: "turn on the merge cube" };
  const origin = { _tag: "UserWithReminders" as const, text, notices: [], original };
  const message = { role: "user" as const, timestamp: 1, content: text };
  const live = createLiveMessageProjector({ internalInput: () => origin })({
    type: "message_start",
    message,
  });
  const session = SessionManager.inMemory("/project");
  session.appendCustomEntry(internalInputEntryType, { timestamp: 1, origin });
  session.appendMessage(message);
  for (const parts of [live, projectSessionEntries(session.getEntries())])
    expect(parts).toEqual([
      expect.objectContaining({ kind: "text", role: "user", text, original }),
    ]);
  expect(JSON.stringify(session.buildSessionContext().messages)).not.toContain("merge cube");
});

it.each(["", "Please inspect this"])(
  "keeps pinned image originals paired once in live/replay with exact user prose (%j)",
  (userText) => {
    const reference = {
      kind: "input" as const,
      id: "bd44d4ac-5205-4605-b3aa-5d6bb1a2b473",
      name: "Screenshot.png",
      mimeType: "image/png",
      byteLength: 6,
    };
    const image: Attachment = {
      kind: "image",
      name: reference.name,
      mimeType: reference.mimeType,
      data: "cGl4ZWxz",
      originalPath: "/vault/original-image.png",
      inputReference: reference,
    };
    const text = addArtifactPresentationReminder(userText, null);
    const origin = { _tag: "UserWithReminders" as const, text, userText, notices: [] };
    const message = {
      role: "user" as const,
      timestamp: 1,
      content: [
        { type: "text" as const, text: promptText(text, [image]) },
        ...imageContent([image]),
      ],
    };
    const live = createLiveMessageProjector({ internalInput: () => origin })({
      type: "message_start",
      message,
    });
    const session = SessionManager.inMemory("/project");
    session.appendCustomEntry(internalInputEntryType, { timestamp: 1, origin });
    session.appendMessage(message);
    const original = JSON.stringify(session.getEntries());
    for (const parts of [live, projectSessionEntries(session.getEntries())]) {
      expect(parts.filter((part) => part.kind === "attachment")).toEqual([
        expect.objectContaining({
          name: reference.name,
          inputReference: reference,
          attachmentKind: "image",
          data: image.data,
        }),
      ]);
      const human = parts.filter((part) => part.kind === "text" && part.role === "user");
      // Replay may add the empty anchor needed to navigate an attachment-only turn.
      expect(human.length).toBeLessThanOrEqual(1);
      if (userText) expect(human).toHaveLength(1);
      if (human.length) expect(human[0]).toMatchObject({ text: userText });
    }
    expect(JSON.stringify(session.getEntries())).toBe(original);
  },
);

const usage: Usage = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 15,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(content: AssistantMessage["content"]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "openai",
    model: "fixture",
    usage,
    stopReason: "stop",
    timestamp: 2,
  };
}

it("retains original topic labels and replayed message IDs through Tool Prune and a fork point", () => {
  const session = SessionManager.inMemory("/project");
  const user = session.appendMessage({
    role: "user",
    content: "A question about rainbows",
    timestamp: 1,
  });
  session.appendCustomEntry("cake.transcript-topic/v1", { targetId: user, title: "Rainbows" });
  const leaf = session.appendMessage(assistant([{ type: "text", text: "An answer." }]));
  appendToolPrunedBranch(session, leaf);
  const replayed = session
    .getBranch()
    .findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
  if (!replayed) throw new Error("Missing replayed fork point");
  for (const display of [
    projectConversationDisplay(session),
    projectConversationForkDisplay(session, replayed.id),
  ]) {
    const topic = display.find((part) => part.kind === "text" && part.role === "user");
    expect(topic).toMatchObject({
      text: "A question about rainbows",
      topicTitle: "Rainbows",
      entryId: expect.any(String),
    });
    expect(topic).not.toMatchObject({ entryId: user });
  }
  expect(JSON.stringify(session.buildSessionContext().messages)).not.toContain(
    "cake.transcript-topic",
  );
});

function sessionWithWork() {
  const session = SessionManager.inMemory("/project");
  session.appendMessage({ role: "user", content: "same text", timestamp: 1 });
  session.appendMessage(
    assistant([
      { type: "text", text: "I checked https://example.com/a." },
      { type: "thinking", thinking: "inspect before reading" },
      { type: "toolCall", id: "read-1", name: "read", arguments: { path: "src/a.ts" } },
    ]),
  );
  session.appendMessage({
    role: "toolResult",
    toolCallId: "read-1",
    toolName: "read",
    content: [{ type: "text", text: "source output" }],
    details: { diff: "@@ -1 +1 @@\n-old\n+new" },
    isError: false,
    timestamp: 3,
  });
  session.appendMessage({ role: "user", content: "same text", timestamp: 4 });
  const leafId = session.appendMessage(assistant([{ type: "text", text: "Finished." }]));
  return { session, leafId };
}

type DisplayPart = ReturnType<typeof projectConversationDisplay>[number];
const entryIdOf = (part: DisplayPart) => ("entryId" in part ? part.entryId : undefined);
/** Live input precedes Pi persistence, so only replay can anchor parts to an entry id. */
const withoutEntryIds = (parts: ReadonlyArray<DisplayPart>) =>
  parts.map((part) => ({ ...part, entryId: undefined }));

function summarized(parts: ReturnType<typeof projectConversationDisplay>) {
  return parts.map((part) => ({
    id: part.id,
    kind: part.kind,
    origin: "origin" in part ? part.origin : undefined,
    text: part.kind === "text" || part.kind === "reasoning" ? part.text : undefined,
    state: part.kind === "tool" ? part.state : undefined,
  }));
}

describe("Conversation display projection after tool pruning", () => {
  it("keeps worker progress attributed in live/replay and excludes it from user-only compaction", () => {
    const update = {
      id: "progress-1",
      text: "## Found evidence\n\n**Read the source**",
      source: { title: "Worker abcdef12", href: "cake://subagent/parent/abcdef12" },
    };
    const origin = { _tag: "AgentUpdate" as const, update };
    const message = {
      role: "user" as const,
      timestamp: 1,
      content: `Message from subagent: ${update.text}\n\nReply through this subagent's handle.`,
    };
    const live = createLiveMessageProjector({ internalInput: () => origin })({
      type: "message_start",
      message,
    });
    const session = SessionManager.inMemory("/project");
    session.appendCustomEntry(internalInputEntryType, { timestamp: 1, origin });
    const originalId = session.appendMessage(message);
    const replay = projectConversationDisplay(session);
    expect(withoutEntryIds(live)).toEqual(withoutEntryIds(replay));
    expect(live.map(entryIdOf)).toEqual([undefined]);
    expect(replay).toEqual([
      expect.objectContaining({
        id: "agent-update-progress-1",
        agentSource: update.source,
        renderAs: "markdown",
        text: update.text,
        // The consumed automatic transport stays anchored to its Pi original.
        entryId: originalId,
      }),
    ]);
    // Identical words entered by the user are a separate human-authored message.
    session.appendMessage({ ...message, timestamp: 2 });
    expect(projectConversationDisplay(session)).toContainEqual(
      expect.objectContaining({
        kind: "text",
        text: message.content,
        entryId: expect.any(String),
      }),
    );
    const entries = session.getEntries();
    const automatic = entries.find((entry) => entry.type === "message");
    expect(automatic).toBeDefined();
    if (automatic) expect(toolPruneDialogueMessage(automatic, origin)).toBeUndefined();
  });
  it.each(["UserWithReminders", "UpdateBatch"] as const)(
    "projects each passive sender once with stable provenance in live and replay (%s)",
    (kind) => {
      const notices = [
        "cd06817e-b37a-44f6-84bb-76c380a42e79",
        "bd06817e-b37a-44f6-84bb-76c380a42e79",
      ].map((id, index) => ({
        id,
        text: "## Project vision\n\n**Keep Markdown**\n\n- Discuss next",
        crossSession: {
          version: 1 as const,
          messageId: id,
          threadId: "ad06817e-b37a-44f6-84bb-76c380a42e79",
          sequence: index + 1,
          expectsResponse: false,
          resultDelivery: "ignore" as const,
          sender: { kind: "cake-chat" as const, sessionId: "global", title: "Cake Chat" },
        },
      }));
      const origin = {
        _tag: kind,
        text: kind === "UserWithReminders" ? "My question" : updateBatchReminder,
        notices,
      };
      const message = {
        role: "user" as const,
        content: `${origin.text}\n\n${passiveNoticeContext(notices)}`,
        timestamp: 1,
      };
      const live = createLiveMessageProjector({ internalInput: () => origin })({
        type: "message_start",
        message,
      });
      const session = SessionManager.inMemory("/project");
      session.appendCustomEntry(internalInputEntryType, { timestamp: 1, origin });
      const originalId = session.appendMessage(message);
      const replay = projectConversationDisplay(session);
      const authored = (parts: typeof live) =>
        parts.filter((part) => part.kind === "text" && part.crossSession);
      expect(withoutEntryIds(authored(live))).toEqual(withoutEntryIds(authored(replay)));
      // A batch has no human row, so its consumed FYIs anchor the Pi original; FYIs
      // beside actual user input leave that anchor to the user's own row.
      expect(authored(replay).map(entryIdOf)).toEqual(
        notices.map(() => (kind === "UpdateBatch" ? originalId : undefined)),
      );
      expect(authored(replay)).toEqual(
        notices.map((notice) =>
          expect.objectContaining({
            id: `passive-${notice.id}`,
            renderKey: `passive-${notice.id}`,
            text: notice.text,
            crossSession: notice.crossSession,
            renderAs: "markdown",
          }),
        ),
      );
      expect(replay.filter((part) => part.kind === "text" && !part.crossSession)).toEqual(
        kind === "UserWithReminders" ? [expect.objectContaining({ text: "My question" })] : [],
      );
      expect(replay.filter((part) => part.kind === "context")).not.toContainEqual(
        expect.objectContaining({ title: "Cake · batched updates" }),
      );
      // Same words without typed application provenance remain visible user-authored context.
      expect(
        projectSessionEntries([
          {
            type: "message",
            id: "quoted",
            parentId: null,
            timestamp: new Date(1).toISOString(),
            message: { ...message, content: updateBatchReminder },
          },
        ]),
      ).toContainEqual(
        expect.objectContaining({ kind: "context", title: "Cake · batched updates" }),
      );
    },
  );
  it("preserves actual user input and typed passive context across persistence and tool pruning", () => {
    const id = "cd06817e-b37a-44f6-84bb-76c380a42e79";
    const notice = {
      id,
      text: "Optional review ready.",
      crossSession: {
        version: 1 as const,
        messageId: id,
        threadId: id,
        sequence: 1,
        expectsResponse: false,
        resultDelivery: "ignore" as const,
        sender: { sessionId: "worker", title: "Review", kind: "project-session" as const },
      },
    };
    const origin = {
      _tag: "UserWithReminders" as const,
      text: "Actual user question",
      notices: [notice],
    };
    const suffix = `\n\n${passiveNoticeContext(origin.notices)}`;
    const quoted = `The user quotes this context:${suffix}\nContinue the actual question.`;
    expect(withoutPassiveNotices(quoted + suffix, origin)).toBe(quoted);
    expect(withoutPassiveNotices(quoted, origin)).toBe(quoted);
    const session = SessionManager.inMemory("/project");
    session.appendCustomEntry(internalInputEntryType, { timestamp: 1, origin });
    const retained = { ...notice, recipientSessionId: "recipient" };
    session.appendMessage({
      role: "user",
      content: `${origin.text}\n\n${passiveNoticeContext([retained])}`,
      timestamp: 1,
    });
    const leaf = session.appendMessage(assistant([{ type: "text", text: "The answer." }]));
    const parts = projectConversationDisplay(session);
    expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toEqual([
      expect.objectContaining({
        text: notice.text,
        crossSession: notice.crossSession,
        renderAs: "markdown",
      }),
      expect.objectContaining({ text: origin.text }),
    ]);
    expect(JSON.stringify(parts)).not.toContain("Cake passive updates (agent-authored data");
    appendToolPrunedBranch(session, leaf);
    expect(
      projectConversationDisplay(session).filter(
        (part) => part.kind === "text" && part.role === "user",
      ),
    ).toEqual([
      expect.objectContaining({ text: notice.text, crossSession: notice.crossSession }),
      expect.objectContaining({ text: origin.text }),
    ]);
    const replayed = session
      .getBranch()
      .filter((entry) => entry.type === "message" && entry.message.role === "user");
    expect(replayed).toHaveLength(1);
    expect(JSON.stringify(replayed)).not.toContain(notice.text);
  });
  it("keeps internal provenance one-use even for identical timestamps/text and strips only internal transport during tool pruning", () => {
    const session = SessionManager.inMemory("/project");
    const text =
      "<system-reminder>\nWorkboard delivery (family-board-private): entries #3.\n</system-reminder>";
    session.appendCustomEntry(internalInputEntryType, {
      timestamp: 1,
      origin: { _tag: "WorkboardDelivery", boardId: "family-board-private", sequences: [3] },
    });
    session.appendMessage({ role: "user", content: text, timestamp: 1 });
    session.appendMessage(assistant([{ type: "text", text: "Received context." }]));
    // A user can quote the exact reminder, even with a colliding clock timestamp.
    session.appendMessage({ role: "user", content: text, timestamp: 1 });
    const leaf = session.appendMessage(assistant([{ type: "text", text: "That is quoted text." }]));
    const parts = projectConversationDisplay(session);
    expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toEqual([
      expect.objectContaining({ text }),
    ]);
    expect(parts.filter((part) => part.kind === "context")).toEqual([
      expect.objectContaining({ title: "Workboard" }),
    ]);
    appendToolPrunedBranch(session, leaf);
    const compacted = projectConversationDisplay(session);
    expect(compacted.filter((part) => part.kind === "text" && part.role === "user")).toEqual([
      expect.objectContaining({ text }),
    ]);
    expect(
      session
        .getBranch()
        .filter((entry) => entry.type === "message" && entry.message.role === "user"),
    ).toHaveLength(1);
  });
  it("discloses exact response-mode guidance separately from normalized user image input", () => {
    const hint =
      "[Image: original 4096x3072, displayed at 2048x1536. Multiply coordinates by 2.00 to map to original image.]\n[Image converted from image/heic to image/png.]\n[Image omitted: could not be resized below the inline image size limit.]";
    const own = "<system-reminder>Keep this user-authored tag.</system-reminder>";
    for (const mode of ["voice", "text"] as const) {
      const session = SessionManager.inMemory("/project");
      const body = `Describe the images\n\n${own}`;
      const normalized = `${addResponseModeReminder(body, mode)}\n\n${hint}`;
      const entryId = session.appendMessage({
        role: "user",
        content: [
          { type: "text", text: normalized },
          { type: "image", data: "fixture", mimeType: "image/png" },
        ],
        timestamp: 1,
      });
      const parts = projectConversationDisplay(session);
      expect(parts.find((part) => part.kind === "text")).toMatchObject({
        role: "user",
        entryId,
        text: `${body}\n\n${hint}`,
      });
      expect(parts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "context",
            title: "Cake · response mode",
            text: responseModeReminders[mode],
          }),
        ]),
      );
      expect(parts.some((part) => part.kind === "attachment")).toBe(true);
      const stored = session.getBranch().find((entry) => entry.id === entryId);
      expect(stored).toMatchObject({
        type: "message",
        message: {
          content: [
            { type: "text", text: normalized },
            { type: "image", data: "fixture", mimeType: "image/png" },
          ],
        },
      });
    }
  });
  it("restores work at its original positions and substitutes explicitly mapped active dialogue", () => {
    const { session, leafId } = sessionWithWork();
    appendToolPrunedBranch(session, leafId);
    session.appendMessage({ role: "user", content: "new turn", timestamp: 5 });
    session.appendMessage(
      assistant([
        { type: "thinking", thinking: "current reasoning" },
        { type: "toolCall", id: "current-read", name: "read", arguments: { path: "src/b.ts" } },
      ]),
    );
    session.appendMessage({
      role: "toolResult",
      toolCallId: "current-read",
      toolName: "read",
      content: [{ type: "text", text: "current output" }],
      isError: false,
      timestamp: 6,
    });
    session.appendMessage(assistant([{ type: "text", text: "New answer." }]));

    const activeMessageIds = new Set(
      session.getBranch().flatMap((entry) => (entry.type === "message" ? [entry.id] : [])),
    );
    const parts = projectConversationDisplay(session);
    expect(summarized(parts)).toMatchObject([
      { kind: "text", text: "same text" },
      { kind: "text", text: "I checked https://example.com/a." },
      { kind: "reasoning", text: "inspect before reading", origin: "compacted" },
      { kind: "tool", origin: "compacted", state: "success" },
      { kind: "text", text: "same text" },
      { kind: "text", text: "Finished." },
      { kind: "text", text: "new turn" },
      { kind: "reasoning", text: "current reasoning", origin: undefined },
      { kind: "tool", origin: undefined, state: "success" },
      { kind: "text", text: "New answer." },
    ]);
    const dialogue = parts.filter(
      (part): part is Extract<(typeof parts)[number], { kind: "text" }> => part.kind === "text",
    );
    expect(dialogue.every((part) => part.entryId && activeMessageIds.has(part.entryId))).toBe(true);
    expect(parts.find((part) => part.kind === "tool" && part.id === "tool-read-1")).toMatchObject({
      diff: "@@ -1 +1 @@\n-old\n+new",
      origin: "compacted",
    });
  });

  it("follows repeated compaction provenance without matching duplicate text", () => {
    const { session, leafId } = sessionWithWork();
    appendToolPrunedBranch(session, leafId);
    session.appendMessage({ role: "user", content: "same text", timestamp: 7 });
    session.appendMessage(
      assistant([
        { type: "thinking", thinking: "second compacted thought" },
        { type: "toolCall", id: "second-tool", name: "bash", arguments: { command: "pwd" } },
        { type: "text", text: "Second answer." },
      ]),
    );
    session.appendMessage({
      role: "toolResult",
      toolCallId: "second-tool",
      toolName: "bash",
      content: [{ type: "text", text: "/project" }],
      isError: false,
      timestamp: 8,
    });
    const secondLeaf = session.appendMessage(assistant([{ type: "text", text: "Settled." }]));
    appendToolPrunedBranch(session, secondLeaf);

    const parts = projectConversationDisplay(session);
    expect(parts.filter((part) => part.kind === "text" && part.text === "same text")).toHaveLength(
      3,
    );
    expect(
      parts.find((part) => part.kind === "reasoning" && part.text === "inspect before reading"),
    ).toMatchObject({ origin: "compacted" });
    expect(
      parts.find((part) => part.kind === "reasoning" && part.text === "second compacted thought"),
    ).toMatchObject({ origin: "compacted" });
    expect(
      parts.find((part) => part.kind === "tool" && part.id === "tool-second-tool"),
    ).toMatchObject({ origin: "compacted", state: "success" });
  });

  it("projects active dialogue when compaction provenance is missing or malformed", () => {
    const missing = SessionManager.inMemory("/project");
    missing.appendCustomEntry(toolPruneEntryType, { summary: "Compact" });
    missing.appendMessage({ role: "user", content: "visible", timestamp: 1 });
    expect(projectConversationDisplay(missing).map((part) => part.kind)).toEqual(["text"]);

    const malformed = SessionManager.inMemory("/project");
    malformed.appendCustomEntry(toolPruneEntryType, { summary: "Malformed compact" });
    malformed.appendMessage({ role: "user", content: "active only", timestamp: 1 });
    malformed.appendCustomEntry(toolPruneProvenanceEntryType, { version: 1, sourceLeafId: 42 });
    expect(projectConversationDisplay(malformed).map((part) => part.kind)).toEqual(["text"]);
  });

  it.each([
    { label: "malformed", data: { version: 1, groups: "invalid" } },
    {
      label: "oversized",
      data: {
        version: 1,
        groups: [
          {
            precedingPartId: null,
            parts: [
              {
                id: "x".repeat(513),
                kind: "tool",
                name: "read",
                input: "a",
                output: "untrusted hidden output",
                state: "success",
                origin: "compacted",
              },
            ],
          },
        ],
      },
    },
  ])("falls back to the active branch for $label fork-display provenance", ({ data }) => {
    const session = SessionManager.inMemory("/project");
    session.appendMessage({ role: "user", content: "active only", timestamp: 1 });
    session.appendCustomEntry(forkDisplayProvenanceEntryType, data);

    const parts = projectConversationDisplay(session);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: "text", text: "active only" });
    expect(JSON.stringify(parts)).not.toContain("untrusted hidden output");
  });

  it("falls back safely when provenance cycles or exceeds the depth bound", () => {
    const header = {
      type: "session" as const,
      version: 3,
      id: "cycle-session",
      timestamp: new Date(0).toISOString(),
      cwd: "/project",
    };
    const marker = {
      type: "custom" as const,
      id: "marker",
      parentId: null,
      timestamp: header.timestamp,
      customType: toolPruneEntryType,
      data: { summary: "compact" },
    };
    const replay = {
      type: "message" as const,
      id: "replay",
      parentId: "marker",
      timestamp: header.timestamp,
      message: { role: "user" as const, content: "active", timestamp: 1 },
    };
    const provenance = {
      type: "custom" as const,
      id: "provenance",
      parentId: "replay",
      timestamp: header.timestamp,
      customType: toolPruneProvenanceEntryType,
      data: {
        version: 1,
        sourceLeafId: "provenance",
        markerEntryId: "marker",
        replayStartEntryId: "replay",
        replayEndEntryId: "replay",
        mappings: [{ sourceEntryId: "replay", replayedEntryId: "replay" }],
      },
    };
    const cyclic = SessionManager.inMemory("/project", undefined, [
      header,
      marker,
      replay,
      provenance,
    ] satisfies FileEntry[]);
    expect(projectConversationDisplay(cyclic).map((part) => part.kind)).toEqual(["text"]);

    const deepEntries: FileEntry[] = [header];
    let sourceLeafId = "base";
    let sourceMessageId = "base";
    deepEntries.push({
      type: "message",
      id: sourceMessageId,
      parentId: null,
      timestamp: header.timestamp,
      message: { role: "user", content: "base", timestamp: 1 },
    });
    for (let index = 0; index < 18; index += 1) {
      const nextMarkerId = `marker-${index}`;
      const nextReplayId = `replay-${index}`;
      const nextProvenanceId = `provenance-${index}`;
      deepEntries.push(
        { ...marker, id: nextMarkerId, parentId: null },
        { ...replay, id: nextReplayId, parentId: nextMarkerId },
        {
          ...provenance,
          id: nextProvenanceId,
          parentId: nextReplayId,
          data: {
            version: 1,
            sourceLeafId,
            markerEntryId: nextMarkerId,
            replayStartEntryId: nextReplayId,
            replayEndEntryId: nextReplayId,
            mappings: [{ sourceEntryId: sourceMessageId, replayedEntryId: nextReplayId }],
          },
        },
      );
      sourceLeafId = nextProvenanceId;
      sourceMessageId = nextReplayId;
    }
    const tooDeep = SessionManager.inMemory("/project", undefined, deepEntries);
    expect(projectConversationDisplay(tooDeep).map((part) => part.kind)).toEqual(["text"]);
  });
});

it.each([
  ["a text message", [{ type: "text" as const, text: "yes" }]],
  ["an image without text", [{ type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" }]],
])("names the input behind %s, live and after it is saved", (_name, content) => {
  const message = { role: "user" as const, content, timestamp: 1 };
  const [live] = createLiveMessageProjector({ turnId: () => "turn-2" })({
    type: "message_start",
    message,
  });
  const session = SessionManager.inMemory("/project");
  // The same words, sent earlier and by an input that Cake did not track.
  session.appendMessage({ ...message, timestamp: 0 });
  session.appendCustomEntry(recoveryInputEntryType, { turnId: "turn-2", timestamp: 1 });
  session.appendMessage(message);
  const saved = projectSessionEntries(session.getEntries()).filter((part) => part.kind === "text");
  expect(saved.map((part) => part.turnId)).toEqual([undefined, "turn-2"]);
  expect(live).toMatchObject({ kind: "text", role: "user", turnId: "turn-2" });
  expect(live).toMatchObject({ renderKey: saved[1]!.renderKey, text: saved[1]!.text });
});
