import { createRoot } from "react-dom/client";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import {
  builtinSlashCommands,
  type ConversationSnapshot,
  type UiPart,
} from "../../../src/contracts/conversations/session-contract";
import type { ConversationEvent } from "../../../src/contracts/conversations/conversation-data";
import { Chat } from "../../../src/renderer/components/chat";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { cakeChatTranscriptBehaviorFor } from "../../../src/renderer/lib/cake-chat-transcript-behavior";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture } from "../../app/renderer/renderer-store-fixture";
import { projectRecord, sessionSummary } from "../../app/renderer/fixtures/catalog-fixtures";
import type {
  Sample,
  StreamingEvidence,
  StreamingMetric,
} from "../../../scripts/performance/regression";

const metric = new URLSearchParams(location.search).get("metric") as StreamingMetric;
const dense = metric.includes(".dense.");
const pair = metric.includes(".pair");
const transitions = metric.endsWith(".transitions");
const sessionId = `project-chat:${"a".repeat(64)}`;
const uid = (i: number) => `10000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`;
const items = Array.from({ length: dense ? 64 : 24 }, (_, i): ProjectTodo => ({
  id: uid(i),
  title: `Review renderer update ${i}`,
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [
    { kind: "session", sessionId: `job-${i}`, title: `Work ${i}` },
    ...Array.from({ length: dense ? 2 : 1 }, (_, j) => ({
      kind: "source" as const,
      title: `Report ${j}`,
      ref: `cake://session/job-${i}?message=${123 + j}`,
    })),
  ],
}));
const parts = Array.from({ length: 200 }, (_, i): UiPart => {
  const id = `m${i}`;
  const j = Math.floor(i / 10);
  if (i % 10 === 3)
    return {
      kind: "tool",
      id,
      name: "bash",
      state: "success",
      input: "ls src",
      output: "renderer\n".repeat(50),
    };
  // A result the agent presented. Unlike a report, it stays outside the minimized rows.
  if (i % 10 === 4)
    return {
      kind: "tool",
      id,
      name: "cake",
      state: "success",
      input: JSON.stringify({ command: "messages.present" }),
      output: "",
      messageReference: `cake://session/job-${j}?message=123`,
    };
  if (i % 10 === 5)
    return { kind: "reasoning", id, text: "Check report. ".repeat(20), status: "complete" };
  const report = i % 10 === 6 || (dense && i % 10 === 8);
  return {
    kind: "text",
    id,
    status: "complete",
    entryId: String(i + 1),
    role: i % 2 ? "assistant" : "user",
    text:
      i % 2
        ? "The change affects **renderer updates**. Check `src/renderer` before publishing.\n\n- The report includes timings.\n- Measurements use a fixed workload.\n\n" +
          "Keep the original message visible during the update. ".repeat(6)
        : `Review the change and send me the timings for run ${i}.`,
    ...(i % 2
      ? { responseToTurnIds: [uid(i + 300)] }
      : { topicTitle: i % 10 === 0 ? `Review updates ${i}` : null, taskTodoId: items[j]!.id }),
    ...(report
      ? {
          crossSession: {
            version: 1,
            messageId: uid(i + 200),
            threadId: uid(i + 200),
            sequence: 1,
            expectsResponse: false,
            sender: { sessionId: `job-${j}`, kind: "project-session", title: `Review ${j}` },
          },
        }
      : {}),
  };
});
// The streamed answer is to the user. An answer to a report would be minimized background work.
parts.push({
  kind: "text",
  id: "question",
  status: "complete",
  entryId: "201",
  role: "user",
  text: "Send me the findings.",
});
const thought: UiPart = {
  id: "thought",
  kind: "reasoning",
  text: "Checking results",
  status: "complete",
};
let live: Extract<UiPart, { kind: "text" }> = {
  id: "live",
  kind: "text",
  role: "assistant",
  status: "streaming",
  responseToTurnIds: [uid(999)],
  text:
    "## Findings\n\nThe first pass measures **rendering** and the second pass measures `latency`.\n\n" +
    ("The original message stays visible. ".repeat(5) + "\n\n").repeat(3),
};
if (pair) parts.push(thought);
parts.push(live);
const { root, models } = createRendererStoreFixture({
  projects: [
    {
      ...projectRecord({ path: "/project", name: "Project" }),
      todos: { ...emptyProjectTodos(), items },
    },
  ],
  sessions: [sessionSummary({ sessionId: "background", projectPath: "/project" })],
});
applySnapshot(models.cakeChatCatalog, {
  loaded: true,
  sessions: [{ sessionId, title: "Project Chat", projectPath: "/project" }],
});
const session = root.cakeChatCollectionStore.registry.load(sessionId);
const background = metric.endsWith(".background")
  ? root.sessionRegistry.load("background", "/project")
  : undefined;
const snapshot: ConversationSnapshot = {
  sessionId,
  workspacePath: "/project",
  sessionFile: "/project/stream.jsonl",
  parts,
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: true,
  diagnostics: [],
  commands: builtinSlashCommands,
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
};
let revision = 1;
applyConversationUpdate(session.model, {
  _tag: "Snapshot",
  revision,
  snapshot: structuredClone(snapshot),
});
if (background)
  applyConversationUpdate(background.model, {
    _tag: "Snapshot",
    revision,
    snapshot: structuredClone({ ...snapshot, sessionId: background.sessionId }),
  });
const behavior = cakeChatTranscriptBehaviorFor(root, session);
if (behavior.todos?.value?.items.length !== items.length) throw Error("Missing Project Chat list");
createRoot(document.getElementById("root")!).render(
  <StoreProvider store={root}>
    <StoreProvider store={root.dictationStore}>
      <StoreProvider store={root.fullscreenSurfaceStore}>
        <Chat
          store={session.conversationSessionStore.chatStore}
          transcriptBehavior={behavior}
          composerHeader={<CakeChatComposerHeader session={session} />}
        />
      </StoreProvider>
    </StoreProvider>
  </StoreProvider>,
);

const frame = () =>
  new Promise<number>((resolve) => requestAnimationFrame(() => resolve(performance.now())));
// test-time: measurement — Include queued rendering microtasks and frame pacing in the benchmark.
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function visible(marker: string) {
  for (const row of document.querySelectorAll('[data-slot="transcript-item"]')) {
    if (
      !row.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      row.closest("[inert]")
    )
      continue;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const offset = node.textContent?.indexOf(marker) ?? -1;
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + marker.length);
      const rect = range.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        row.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      )
        return true;
    }
  }
  return false;
}
async function run(count: number) {
  await document.fonts.ready;
  while (!visible("The original message stays visible.")) await frame();
  const tasks: PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()));
  observer.observe({ type: "longtask" });
  const samples: Sample[] = [];
  for (let i = -12; i < count; i++) {
    const events: ConversationEvent[] = [];
    const marker = `token${i + 12}end`;
    for (let j = 0; j < (transitions ? 3 : 1); j++) {
      live = { ...live, text: live.text + (transitions && j < 2 ? " updates" : ` ${marker}`) };
      parts[parts.length - 1] = live;
      if (transitions) {
        if (parts.at(-2)?.id === "changing") parts.splice(-2, 1);
        else parts.splice(-1, 0, { ...thought, id: "changing" });
        events.push({ _tag: "SnapshotUpdated", snapshot: structuredClone(snapshot) });
      } else {
        if (pair) events.push({ _tag: "PartUpdated", sessionId, part: structuredClone(thought) });
        events.push({ _tag: "PartUpdated", sessionId, part: structuredClone(live) });
      }
    }
    const before = await frame();
    // test-time: measurement — Offset the injected event from the frame boundary for each benchmark sample.
    await wait(1);
    const work: StreamingEvidence = {
      callbacks: 0,
      historicalRows: 0,
      liveRows: 0,
      lookups: 0,
      sourceParses: 0,
      frameGapMs: 0,
      visible: false,
    };
    Reflect.set(globalThis, "streamWork", work);
    const label = `cake.perf.${metric}.${i}`;
    const start = performance.mark(label + ".start").startTime;
    if (background)
      applyConversationUpdate(background.model, {
        _tag: "Event",
        revision: revision + 1,
        event: { _tag: "PartUpdated", sessionId: background.sessionId, part: live },
      });
    for (const event of events) {
      applyConversationUpdate(session.model, { _tag: "Event", revision: ++revision, event });
      // test-time: measurement — Include queued rendering microtasks and frame pacing in the benchmark.
      await Promise.resolve();
    }
    // Include synchronous rendering and queued microtasks, not frame wait or DOM probes.
    // test-time: measurement — Include queued rendering microtasks and frame pacing in the benchmark.
    for (let k = 0; k < 6; k++) await Promise.resolve();
    const ms = performance.measure(label, label + ".start").duration;
    const next = await frame();
    work.frameGapMs = next - before;
    for (let attempt = 0; attempt < 12 && !visible(marker); attempt++) await frame();
    work.visible = visible(marker);
    Reflect.deleteProperty(globalThis, "streamWork");
    if (!work.visible) throw Error(`Missing visible ${metric} ${marker}`);
    tasks.push(...observer.takeRecords());
    if (i >= 0)
      samples.push({
        iteration: i,
        ms,
        providerCalls: 0,
        streaming: work,
        longTasks: tasks
          .filter((t) => t.startTime <= next && t.startTime + t.duration >= start)
          .map((t) => t.duration),
      });
  }
  observer.disconnect();
  parts[parts.length - 1] = { ...live, status: "complete", text: live.text + " settledend" };
  applyConversationUpdate(session.model, {
    _tag: "Event",
    revision: ++revision,
    event: {
      _tag: "SnapshotUpdated",
      snapshot: structuredClone({ ...snapshot, streaming: false }),
    },
  });
  for (let i = 0; i < 12 && !visible("settledend"); i++) await frame();
  if (session.model.streaming || !visible("settledend"))
    throw Error(`Missing settlement: ${metric}`);
  return samples;
}
export type StreamingRunner = typeof run;
Reflect.set(globalThis, "runStreaming", run);
