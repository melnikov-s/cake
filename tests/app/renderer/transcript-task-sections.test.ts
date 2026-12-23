import { expect, it } from "vitest";
import { applySnapshot } from "r-state-tree";
import { Message } from "../../../src/renderer/models/Message";
import { messageSnapshots } from "../../../src/renderer/reducers/SessionPartReducer";
import {
  projectChatPassages,
  transcriptTaskSections,
  transcriptTopicSections,
} from "../../../src/renderer/lib/transcript-task-sections";
import { groupTranscriptParts } from "../../../src/utils/chat-transcript-items";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { researchOrigin } from "../../fixtures/subagent-report";

function user(id: string, todoId?: string | null): Extract<UiPart, { kind: "text" }> {
  return {
    kind: "text",
    id,
    entryId: id,
    role: "user",
    text: id,
    status: "complete",
    ...(todoId === undefined ? null : { taskTodoId: todoId }),
  };
}
function answer(id: string): Extract<UiPart, { kind: "text" }> {
  return { kind: "text", id, role: "assistant", text: id, status: "complete" };
}

it("keeps background, pending inputs and follow-ups under their topic and never invents a paged-in start", () => {
  const parts: UiPart[] = [
    { ...user("first", null), topicTitle: "Copy" },
    answer("Reply"),
    { ...user("followup", null), topicTitle: null },
    { ...user("report"), subagentReport: researchOrigin },
    { ...user("pending"), taskAttributionPending: true },
    { ...user("second", null), topicTitle: "Release" },
    { ...user("same topic, now with a to-do", "A"), topicTitle: null },
  ];
  const starts = (page: UiPart[]) => {
    const items = groupTranscriptParts(page);
    return transcriptTopicSections(items, transcriptTaskSections(items).sections).flatMap(
      (section, index) =>
        section?.start ? [[items[index]?.id, section.title, section.todoId]] : [],
    );
  };
  expect(starts(parts)).toEqual([
    ["first", "Copy", undefined],
    ["second", "Release", "A"],
  ]);
  expect(starts(parts.slice(2))).toEqual([["second", "Release", "A"]]);
  expect(starts(parts.slice(6))).toEqual([]);
  // An untitled opener has no heading. It is never quoted as one.
  expect(starts([user("Legacy opener"), answer("Reply"), user("Old follow-up")])).toEqual([]);
});

it("keeps Project Chat passages independent of topic changes and incoming reports, including page edges", () => {
  const parts: UiPart[] = [
    { ...user("start", "A"), topicTitle: "First topic" },
    { ...answer("paged reply"), taskTodoId: "A" },
    { ...user("report", "B"), subagentReport: researchOrigin },
    answer("automatic reply"),
    { ...user("subtopic", "A"), topicTitle: "Second topic" },
    { ...user("switch", "B"), topicTitle: null },
    { ...user("return", "A"), topicTitle: null },
    user("one-off", null),
    answer("one-off reply"),
    user("another return", "A"),
  ];
  const sections = projectChatPassages(groupTranscriptParts(parts), false);
  expect(sections.map((s) => s?.todoId)).toEqual([
    "A",
    "A",
    "A",
    "A",
    "A",
    "B",
    "A",
    undefined,
    undefined,
    "A",
  ]);
  expect(sections.flatMap((s, i) => (s?.start ? [i] : []))).toEqual([0, 5, 6, 7, 9]);
  const page = projectChatPassages(groupTranscriptParts(parts.slice(1)), true);
  expect(page[0]).toMatchObject({ start: true, todoId: "A" });
  expect(page.slice(1, 4).every((s) => !s?.start)).toBe(true);
  expect(
    projectChatPassages(groupTranscriptParts(parts.slice(2, 4)), true).every((s) => !!s.title),
  ).toBe(true);
});

it("keeps the topic on follow-ups, streaming, activity and pending until the original is confirmed", () => {
  const parts: UiPart[] = [
    { ...user("1", null), topicTitle: "Release timing" },
    answer("reply"),
    { ...user("2"), subagentReport: researchOrigin },
    { ...user("3", null), topicTitle: null },
    answer("second"),
    { ...user("4"), taskAttributionPending: true },
    { ...answer("typing"), status: "streaming", taskAttributionPending: true },
  ];
  const project = () =>
    projectChatPassages(
      [...groupTranscriptParts(parts), { kind: "loading-state", id: "wait" }],
      false,
    );
  expect(project().every((section) => section.title === "Release timing")).toBe(true);
  expect(project().filter((s) => s.start)).toHaveLength(1);
  expect(project()[0]?.inputIds).toBeUndefined();
  parts[5] = user("4", "confirmed");
  parts[6] = { ...answer("typing"), status: "streaming", taskTodoId: "confirmed" };
  expect(project().filter((s) => s.start)).toMatchObject([
    { title: "Release timing", inputIds: ["1", "3"] },
    { todoId: "confirmed", fallbackTitle: "To-do" },
  ]);
  expect(
    project()
      .slice(5)
      .every((s) => s.todoId === "confirmed"),
  ).toBe(true);
  parts.push({ ...user("5"), taskAttributionPending: true }, answer("prose"));
  expect(project().at(-1)).toMatchObject({ title: "New message", todoId: undefined });
});

it("bounds untitled history by turns, dates it instead of quoting it, and splits on real titles or exact owners", () => {
  const sent = (i: number) => new Date(2026, 10, 3, 9, i).getTime();
  const parts = Array.from({ length: 121 }, (_, i) => [
    { ...user(String(i + 1)), renderKey: `user-${sent(i)}` },
    answer("response " + i),
  ]).flat();
  const project = () => projectChatPassages(groupTranscriptParts(parts), false);
  const sections = project();
  expect(sections.filter((s) => s.start)).toHaveLength(11);
  expect(sections.flatMap((s) => (s.start ? [s.title] : [])).slice(0, 3)).toEqual([
    "Untitled · Nov 3, 9:00 AM",
    "Untitled · Nov 3, 9:12 AM",
    "Untitled · Nov 3, 9:24 AM",
  ]);
  expect(
    sections.every(
      (s, i) => !!s.title && (i % 2 === 0 || s.startIndex === sections[i - 1]?.startIndex),
    ),
  ).toBe(true);
  expect(project()).toEqual(sections);
  parts[6] = { ...user("4"), topicTitle: "A different subject" };
  parts[9] = { ...answer("different owner"), taskTodoId: "archived" };
  parts[11] = { ...answer("not linked"), taskTodoId: null };
  expect(project()[6]).toMatchObject({ start: true, title: "A different subject" });
  expect(project()[9]).toMatchObject({
    start: true,
    todoId: "archived",
    fallbackTitle: "To-do",
  });
  expect(project()[11]?.todoId).toBeUndefined();
});

it("starts one section at each A → B → A transition, not on follow-ups or status updates", () => {
  const parts = [
    user("casual", null),
    answer("casual-answer"),
    user("a1", "A"),
    answer("a1-answer"),
    user("a-followup", "A"),
    answer("followup-answer"),
    user("b", "B"),
    answer("b-answer"),
    user("a2", "A"),
    answer("a2-answer"),
    user("casual2", null),
    answer("casual2-answer"),
  ];
  const items = groupTranscriptParts(parts);
  const before = items.map((item) => item.id);
  const sections = transcriptTaskSections(items).sections;
  expect(sections.filter((section) => section.start).map((section) => section.todoId)).toEqual([
    "A",
    "B",
    "A",
  ]);
  expect(sections.map((s) => s.todoId)).toEqual([
    undefined,
    undefined,
    "A",
    "A",
    "A",
    "A",
    "B",
    "B",
    "A",
    "A",
    undefined,
    undefined,
  ]);
  expect(items.map((item) => item.id)).toEqual(before);
  // Latest task state/title are deliberately not inputs to section boundaries.
  expect(transcriptTaskSections(items).sections).toEqual(sections);
});

it("uses the opened discussion and exact reply identity without carrying it into unrelated chat", () => {
  const opening = (id: string, taskTodoId: string): UiPart => ({
    kind: "context",
    id,
    title: "Discussing",
    text: "Same title",
    taskTodoId,
  });
  const items = groupTranscriptParts([
    user("earlier", "A"),
    answer("earlier-answer"),
    opening("open-b", "B"),
    { ...answer("b-discussion"), taskTodoId: "B" },
    answer("unrelated-automatic-reply"),
    opening("open-a", "A"),
    { ...answer("a-discussion"), taskTodoId: "A" },
    user("follow-up", "A"),
    { ...answer("follow-up-answer"), taskTodoId: "A" },
    user("new-topic", null),
    answer("unrelated-human-reply"),
  ]);
  expect(transcriptTaskSections(items).sections.map((section) => section.todoId)).toEqual([
    "A",
    "A",
    "B",
    "B",
    undefined,
    "A",
    "A",
    "A",
    "A",
    undefined,
    undefined,
  ]);
  expect(transcriptTaskSections(items.slice(3)).sections[0]).toMatchObject({
    start: true,
    todoId: "B",
  });
});

it("keeps composed attachments in their own turn across switches, repeats and unresolved inputs", () => {
  const image = (id: string): UiPart => ({
    id,
    kind: "attachment",
    attachmentKind: "image",
    mediaType: "image/png",
    name: id,
    data: "pixels",
  });
  const items = groupTranscriptParts([
    user("a", "A"),
    image("a-shot"),
    answer("a-answer"),
    user("b", "B"),
    image("b-shot"),
    image("b-detail"),
    answer("b-answer"),
    user("b-followup", "B"),
    image("b-followup-shot"),
    user("none", null),
    image("none-shot"),
    user("a-return", "A"),
    image("a-return-shot"),
    { ...user("pending"), taskAttributionPending: true },
    image("pending-shot"),
  ]);
  const result = transcriptTaskSections(items);
  expect(items.map((item, index) => [item.id, result.sections[index]!.todoId])).toEqual([
    ["a", "A"],
    ["a-answer", "A"],
    ["b", "B"],
    ["b-answer", "B"],
    ["b-followup", "B"],
    ["none", undefined],
    ["a-return", "A"],
    ["pending", undefined],
  ]);
  expect(
    result.sections.flatMap((section, index) => (section.start ? [items[index]!.id] : [])),
  ).toEqual(["a", "b", "a-return"]);
  expect(result.sections[3]!.startIndex).toBe(2);
  expect(result.sections[4]!.startIndex).toBe(2);
  expect(
    items.flatMap((item) =>
      "userContent" in item ? [item.userContent?.map((part) => part.id)] : [],
    ),
  ).toEqual([
    ["a-shot"],
    ["b-shot", "b-detail"],
    ["b-followup-shot"],
    ["none-shot"],
    ["a-return-shot"],
    ["pending-shot"],
  ]);
});

it("uses known incoming associations once per switch and lets explicit human attribution clear a section", () => {
  const items = groupTranscriptParts([
    user("a", "A"),
    answer("a-answer"),
    answer("incoming-b"),
    answer("incoming-b-followup"),
    answer("discussion-continuation"),
    user("back-to-a", "A"),
    answer("a-return-answer"),
    user("casual", null),
    answer("casual-answer"),
  ]);
  const linked = new Map([
    ["incoming-b", "B"],
    ["incoming-b-followup", "B"],
    ["casual", "A"],
  ]);
  const sections = transcriptTaskSections(items, (item) => linked.get(item.id)).sections;
  expect(sections.map((section) => section.todoId)).toEqual([
    "A",
    "A",
    "B",
    "B",
    "A",
    "A",
    "A",
    undefined,
    undefined,
  ]);
  expect(sections.filter((section) => section.start).map((section) => section.todoId)).toEqual([
    "A",
    "B",
    "A",
  ]);
});

const incomingReports: UiPart[] = [
  {
    ...user("session-report"),
    crossSession: {
      version: 1,
      messageId: "10000000-0000-4000-8000-000000000001",
      threadId: "10000000-0000-4000-8000-000000000001",
      sequence: 1,
      expectsResponse: false,
      sender: { sessionId: "source", title: "Source", kind: "project-session" },
    },
  },
  { ...user("worker-report"), subagentReport: researchOrigin },
  {
    ...user("agent-update"),
    agentSource: { title: "Source", href: "cake://session/source" },
  },
  {
    id: "source-card",
    kind: "tool",
    name: "cake",
    input: "",
    state: "success",
    messageReference: "cake://session/source?message=original",
  },
];

it.each(incomingReports)("isolates $id from the conversational topic", (report) => {
  const items = groupTranscriptParts([
    user("a", "A"),
    answer("a-answer"),
    report,
    answer("a-continuation"),
  ]);
  for (const sourceTodo of ["A", "B", undefined]) {
    const sections = transcriptTaskSections(items, (item) =>
      item.id === report.id ? sourceTodo : undefined,
    ).sections;
    expect(sections.map((s) => s.todoId)).toEqual(["A", "A", sourceTodo, "A"]);
    expect(sections.map((s) => s.start)).toEqual([
      true,
      false,
      sourceTodo === "B",
      sourceTodo !== "A",
    ]);
    expect(sections.map((s) => s.startIndex)).toEqual(
      sourceTodo === "A" ? [0, 0, 0, 0] : [0, 0, 2, 3],
    );
  }
});

it("keeps multiple unrelated and unassigned reports out of the surrounding discussion", () => {
  const items = groupTranscriptParts([
    user("a", "A"),
    ...incomingReports,
    answer("a-continuation"),
    user("unassigned", null),
    {
      ...user("later-report"),
      agentSource: { title: "Source", href: "cake://session/source" },
    },
    answer("unassigned-continuation"),
  ]);
  const sources = new Map([
    ["session-report", "B"],
    ["worker-report", "C"],
    ["source-card", "B"],
    ["later-report", "B"],
  ]);
  const sections = transcriptTaskSections(items, (item) => sources.get(item.id)).sections;
  expect(sections.map((s) => s.todoId)).toEqual([
    "A",
    "B",
    "C",
    undefined,
    "B",
    "A",
    undefined,
    "B",
    undefined,
  ]);
});

it("starts a pending follow-up ungrouped, then honors settled continuation, switch and null decisions", () => {
  const pending: UiPart = { ...user("follow-up"), taskAttributionPending: true };
  const model = Message.create(messageSnapshots([pending], "chat")[0]);
  const sections = () =>
    transcriptTaskSections(
      groupTranscriptParts([
        user("a", "A"),
        answer("a-answer"),
        model.value,
        answer("followup-answer"),
      ]),
    ).sections;
  expect(sections().map((section) => section.todoId)).toEqual(["A", "A", undefined, undefined]);
  expect(sections().filter((section) => section.start)).toHaveLength(1);
  expect(model.update(user("follow-up", "A"))).toBe(true);
  expect(model.value).not.toHaveProperty("taskAttributionPending");
  expect(sections().filter((section) => section.start)).toHaveLength(1);
  expect(model.update(user("follow-up", "B"))).toBe(true);
  expect(sections().map((section) => section.todoId)).toEqual(["A", "A", "B", "B"]);
  // Full snapshot refreshes distinguish unresolved from explicit none.
  applySnapshot(model, messageSnapshots([pending], "chat")[0]!);
  applySnapshot(model, messageSnapshots([user("follow-up", null)], "chat")[0]!);
  expect(model.value).not.toHaveProperty("taskAttributionPending");
  expect(sections().map((section) => section.todoId)).toEqual(["A", "A", undefined, undefined]);
});

it("never substitutes source/focus links for human decisions across missing, pending, null and returning topics", () => {
  const queued = { ...user("queued"), deliveryState: "queued" as const };
  const pending = { ...user("pending"), taskAttributionPending: true };
  const parts: UiPart[] = [
    user("a", "A"),
    answer("a-answer"),
    user("new-topic-without-metadata"),
    answer("new-topic-answer"),
    user("b", "B"),
    pending,
    answer("pending-answer"),
    queued,
    user("explicit-none", null),
    answer("none-answer"),
    user("return-to-a", "A"),
    answer("return-answer"),
  ];
  // Even an exact link to the old task is not a human-turn attribution decision.
  const result = transcriptTaskSections(groupTranscriptParts(parts), (item) =>
    item.kind === "text" && item.role === "user" ? "A" : undefined,
  );
  expect(result.sections.map((section) => section.todoId)).toEqual([
    "A",
    "A",
    undefined,
    undefined,
    "B",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    "A",
    "A",
  ]);
});

it("does not guess missing attribution belongs to the previous task; activity and wide widgets retain their section identity", () => {
  const parts: UiPart[] = [
    user("a", "A"),
    { id: "widget", kind: "tool", name: "cake", input: "", state: "success", artifactId: "wide" },
    answer("after-widget"),
    user("pending"),
    answer("pending-answer"),
  ];
  const result = transcriptTaskSections(groupTranscriptParts(parts));
  expect(result.sections.map((s) => s.todoId)).toEqual(["A", "A", "A", undefined, undefined]);
  expect(result.sections.filter((s) => s.start)).toHaveLength(1);
});
