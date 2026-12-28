import { toSnapshot } from "r-state-tree";
import { describe, expect, it } from "vitest";
import {
  TurnId,
  type ConversationSnapshot,
} from "../../../../src/contracts/conversations/conversation-data";
import { Conversation } from "../../../../src/renderer/models/Conversation";
import {
  applyConversationLifecycle,
  applyConversationSnapshot,
  applyConversationUpdate,
  applyDiscussionSessionUpdate,
} from "../../../../src/renderer/reducers/ConversationReducer";

const snapshot = (parts: ConversationSnapshot["parts"] = []): ConversationSnapshot => ({
  sessionId: "session",
  sessionFile: "/sessions/session.jsonl",
  parts,
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: [],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
});

// Transcript hydration, ordered updates and compacted work-log disclosure are
// covered through Chat in transcript-rendering/work-log-presentation workflows.
// Retain authority identity rejection (unreachable through valid UI actions) and
// preservation of renderer-local in-flight turns/diagnostics during resnapshots.
describe("Conversation authority isolation", () => {
  it("keeps inbox previews and ordering transient, yields to Pi deltas, and never resurrects a removed entry", () => {
    using model = Conversation.create({ sessionId: "session" });
    applyConversationSnapshot(model, snapshot());
    const part = { id: "incoming", kind: "context" as const, title: "Update", text: "New result" };
    applyConversationUpdate(model, {
      _tag: "Event",
      revision: 1,
      event: {
        _tag: "IncomingUpdated",
        sessionId: "session",
        parts: [{ ...part, pendingIncoming: true }],
      },
    });
    expect(model.uiParts).toEqual([{ ...part, pendingIncoming: true }]);
    expect(toSnapshot(model)).not.toHaveProperty("incomingParts");
    expect(toSnapshot(model)).not.toHaveProperty("incomingAnchors");
    expect(toSnapshot(model).parts).toEqual([]);
    applyConversationUpdate(model, {
      _tag: "Event",
      revision: 2,
      event: {
        _tag: "IncomingUpdated",
        sessionId: "session",
        parts: [part],
      },
    });
    applyConversationUpdate(model, {
      _tag: "Event",
      revision: 3,
      event: {
        _tag: "PartUpdated",
        sessionId: "session",
        part,
      },
    });
    expect(model.uiParts).toEqual([part]);
    expect(model.incomingParts).toEqual([]);
    applyConversationUpdate(model, {
      _tag: "Event",
      revision: 4,
      event: {
        _tag: "PartRemoved",
        sessionId: "session",
        partId: part.id,
      },
    });
    expect(model.uiParts).toEqual([]);
  });

  it.each([true, false])(
    "preserves local diagnostics while preserveActiveTurns is %s",
    (preserveActiveTurns) => {
      using model = Conversation.create({ sessionId: "session" });
      const diagnostic = {
        id: "local",
        severity: "warning" as const,
        source: "compatibility" as const,
        message: "Unsupported extension API",
      };
      model.activeTurnIds.push("turn");
      model.extensionUi.compatibilityDiagnostics.push(diagnostic);

      applyConversationSnapshot(model, snapshot(), preserveActiveTurns);

      expect(model.activeTurnIds).toEqual(preserveActiveTurns ? ["turn"] : []);
      expect(model.extensionUi.compatibilityDiagnostics).toEqual([diagnostic]);
      expect(model.sessionFile).toBe("/sessions/session.jsonl");
    },
  );

  it("hydrates previews without execution readiness and reconciles live messages in place", () => {
    using model = Conversation.create({ sessionId: "session" });
    const history = snapshot([
      {
        id: "saved-message",
        entryId: "entry-1",
        kind: "text",
        role: "user",
        text: "Saved message",
        status: "complete",
      },
    ]);
    applyConversationUpdate(model, { _tag: "Preview", revision: 1, snapshot: history });
    expect(model.uiParts[0]).toEqual(expect.objectContaining({ text: "Saved message" }));
    expect(model.historyOnly).toBe(true);
    expect(model.observedSnapshotRevision).toBe(0);
    const message = model.parts[0];

    applyConversationUpdate(model, { _tag: "Snapshot", revision: 2, snapshot: history });
    expect(model.historyOnly).toBe(false);
    expect(model.observedSnapshotRevision).toBe(1);
    expect(model.parts[0]).toBe(message);

    // Resolution returns to readable history without leaving stale readiness.
    applyConversationUpdate(model, { _tag: "Preview", revision: 3, snapshot: history });
    expect(model.historyOnly).toBe(true);
    expect(model.observedSnapshotRevision).toBe(1);
    applyConversationUpdate(model, { _tag: "Snapshot", revision: 4, snapshot: history });
    expect(model.historyOnly).toBe(false);
    expect(model.observedSnapshotRevision).toBe(2);
    expect(model.parts[0]).toBe(message);
  });

  it("keeps a runtime start failure through retried history previews until a live snapshot", () => {
    // Every observation retry replays the history preview before live acquisition fails
    // again. Clearing the error per preview unmounted and remounted the transcript's error
    // notice every retry, which jumped the reader's scroll position.
    using model = Conversation.create({ sessionId: "session" });
    applyConversationUpdate(model, { _tag: "Preview", revision: 1, snapshot: snapshot() });
    model.observationError = "Selected model anthropic/missing is unavailable.";

    applyConversationUpdate(model, { _tag: "Preview", revision: 1, snapshot: snapshot() });
    expect(model.observationError).toBe("Selected model anthropic/missing is unavailable.");

    applyConversationUpdate(model, { _tag: "Snapshot", revision: 2, snapshot: snapshot() });
    expect(model.observationError).toBeUndefined();
  });

  it.each(["Preview", "Snapshot", "SnapshotUpdated"] as const)(
    "rejects a mismatched %s without mutating the Conversation",
    (kind) => {
      const model = Conversation.create({ sessionId: "session" });
      applyConversationUpdate(model, { _tag: "Snapshot", revision: 1, snapshot: snapshot() });
      const before = toSnapshot(model);
      const mismatched = { ...snapshot(), sessionId: "other", sessionFile: "/other.jsonl" };

      expect(() =>
        applyConversationUpdate(
          model,
          kind !== "SnapshotUpdated"
            ? { _tag: kind, revision: 2, snapshot: mismatched }
            : {
                _tag: "Event",
                revision: 2,
                event: { _tag: "SnapshotUpdated", snapshot: mismatched },
              },
        ),
      ).toThrow("Conversation snapshot identity collision: session");
      expect(toSnapshot(model)).toEqual(before);
      model[Symbol.dispose]();
    },
  );

  it("shows an error for a repeated part and keeps the first of other repeated entries", () => {
    using model = Conversation.create({ sessionId: "session" });
    const part = (id: string, text = id) => ({
      id,
      kind: "context" as const,
      title: "Update",
      text,
    });
    const entry = { id: "entry", type: "message", preview: "", active: true };
    applyConversationUpdate(model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        ...snapshot([
          part("report", "first"),
          part("report", "second"),
          // The ID that the repeated part would get is taken.
          part("report:repeat-2"),
          { kind: "context" },
        ]),
        tree: [entry, { ...entry, preview: "again" }],
      },
    });
    expect(model.uiParts.map(({ id, kind }) => [id, kind])).toEqual([
      ["report", "context"],
      ["report:repeat-3", "notice"],
      ["report:repeat-2", "context"],
      ["unreadable-item-3", "notice"],
    ]);
    expect(model.uiParts[1]).toMatchObject({
      itemError: true,
      detail: expect.stringContaining("second"),
    });
    expect(model.tree.map(({ preview }) => preview)).toEqual([""]);
  });

  it("changes nothing that the transcript shows when a snapshot is rejected", () => {
    using model = Conversation.create({ sessionId: "session" });
    const text = (id: string) => ({
      id,
      entryId: id,
      kind: "text" as const,
      role: "user" as const,
      text: id,
      status: "complete" as const,
    });
    applyConversationSnapshot(model, snapshot([text("2"), text("3")]));
    model.earlierParts.push(text("1"));
    applyConversationUpdate(model, {
      _tag: "Event",
      revision: 1,
      event: { _tag: "IncomingUpdated", sessionId: "session", parts: [text("waiting")] },
    });
    const shown = model.uiParts;
    // Without the fault, this one drops the earlier page and admits the waiting message.
    const next = {
      ...snapshot([text("9"), text("waiting")]),
      model: { provider: "openai", id: "gpt", name: "GPT" },
    };
    expect(() => applyConversationSnapshot(model, next)).toThrow(/RootProjection/);
    expect(model.uiParts).toEqual(shown);
    expect(model.earlierParts.map(({ id }) => id)).toEqual(["1"]);
  });

  it("rejects an initial Discussion snapshot whose inner Conversation identity disagrees", () => {
    const model = Conversation.create({ sessionId: "session" });
    applyConversationUpdate(model, { _tag: "Snapshot", revision: 1, snapshot: snapshot() });
    const before = toSnapshot(model);

    expect(() =>
      applyDiscussionSessionUpdate(model, "session", {
        _tag: "Snapshot",
        revision: 2,
        snapshot: {
          identity: {
            _tag: "DiscussionSession",
            sessionId: "session",
            parentSessionId: "parent",
          },
          conversation: { ...snapshot(), sessionId: "other", sessionFile: "/other.jsonl" },
        },
      }),
    ).toThrow("Conversation snapshot identity collision: session");
    expect(toSnapshot(model)).toEqual(before);
    model[Symbol.dispose]();
  });
});

describe("Conversation turn lifecycle", () => {
  const ids = {
    running: "10000000-0000-4000-8000-000000000001",
    queued: "10000000-0000-4000-8000-000000000002",
    busy: "10000000-0000-4000-8000-000000000003",
  };
  const accept = (model: Conversation, turn: keyof typeof ids, delivery: string) =>
    applyConversationLifecycle(model, {
      _tag: "TurnAccepted",
      sessionId: "session",
      turnId: TurnId.make(ids[turn]),
      delivery,
    });

  it.each([
    [
      "a queue-owning integration holds",
      { integration: "queued", integrationCapabilities: { queue: true } },
      ["running"],
    ],
    ["Pi records", {}, ["running", "busy"]],
    [
      "a queue-less integration runs",
      { integration: "direct", integrationCapabilities: {} },
      ["running", "busy"],
    ],
  ] as const)("%s a prompt accepted while busy", (_name, owner, active) => {
    using model = Conversation.create({ sessionId: "session" });
    applyConversationSnapshot(model, { ...snapshot(), ...owner });
    accept(model, "running", "prompt");
    accept(model, "queued", "follow-up");
    accept(model, "busy", "prompt");
    expect(model.activeTurnIds).toEqual(active.map((turn) => ids[turn]));
  });
});
