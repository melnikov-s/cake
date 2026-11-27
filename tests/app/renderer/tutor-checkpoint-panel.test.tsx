// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, mount } from "r-state-tree";
import { observer } from "r-state-tree/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { TutorOralExam, TutorQuiz } from "../../../src/contracts/tutor/tutor-checkpoint";
import {
  TutorCheckpointPanel,
  type TutorCheckpointPanelProps,
} from "../../../src/renderer/components/tutor/tutor-checkpoint-panel";
import { TutorLearning } from "../../../src/renderer/models/TutorLearning";
import type { WidgetSpeech } from "../../../src/renderer/speech/widget-speech";
import { TutorStore } from "../../../src/renderer/stores/TutorStore";

afterEach(cleanup);
const target = { itemId: "book", chapterId: "inactive" };
const quiz: TutorQuiz = {
  kind: "quiz",
  id: "quiz",
  title: "Written checkpoint",
  sourceLabel: "Another chapter · Part II",
  target,
  passThresholdPct: 75,
  result: null,
  questions: [
    {
      id: "q1",
      kind: "mcq",
      prompt: "What stays constant?",
      options: [
        { id: "a", text: "Mass" },
        { id: "b", text: "Speed" },
      ],
    },
    { id: "q2", kind: "short", prompt: "Why does it stay constant?", citedPage: 18 },
  ],
};
const oral: TutorOralExam = {
  kind: "oral",
  id: "exam",
  title: "Oral checkpoint",
  sourceLabel: "Another chapter · Part II",
  target,
  passThresholdPct: 75,
  result: null,
  prompt: { text: "Defend the invariant.", revision: 1 },
  rubric: [
    { id: "c1", criterion: "States the invariant", status: "queued" },
    { id: "c2", criterion: "Justifies the boundary", status: "queued" },
    { id: "c3", criterion: "Handles a new case", status: "queued" },
  ],
};
function fixture(input: Partial<TutorCheckpointPanelProps>) {
  const props: TutorCheckpointPanelProps = {
    target,
    targetTitle: "Another chapter",
    kind: "quiz",
    snapshot: [],
    busy: false,
    canSend: true,
    onKindChange: vi.fn(),
    onBack: vi.fn(),
    onTurn: vi.fn(async () => true),
    onQuizAnswer: vi.fn(),
    onQuizHint: vi.fn(async () => true),
    onCitePage: vi.fn(),
    ...input,
  };
  function ControlledPanel(panel: TutorCheckpointPanelProps) {
    const [answers, setAnswers] = useState<ReadonlyMap<string, string>>(new Map());
    return (
      <TutorCheckpointPanel
        {...panel}
        quizDraft={answers}
        onQuizAnswer={(checkpointId, questionId, answer) => {
          panel.onQuizAnswer(checkpointId, questionId, answer);
          setAnswers((current) => new Map(current).set(questionId, answer));
        }}
      />
    );
  }
  const result = render(<ControlledPanel {...props} />);
  return {
    props,
    unmount: result.unmount,
    update: (input: Partial<TutorCheckpointPanelProps>) =>
      result.rerender(<ControlledPanel {...props} {...input} />),
  };
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("starts an assessment with the explicitly selected chapter and does not select it for learning", async () => {
  const { props } = fixture({});
  click("Start quiz");
  await waitFor(() =>
    expect(props.onTurn).toHaveBeenCalledWith({ _tag: "Start", kind: "quiz", target }),
  );
  click("Oral Exam");
  expect(props.onKindChange).toHaveBeenCalledWith("oral");
  click("Back to Tutor Chat");
  expect(props.onBack).toHaveBeenCalledWith(undefined);
});

it("submits choices and written responses, records a hint jump, and keeps answers on a rejected turn", async () => {
  const { props, update } = fixture({ snapshot: [quiz], onTurn: vi.fn(async () => false) });
  expect(screen.getByRole("button", { name: "Submit for grading" })).toHaveProperty(
    "disabled",
    true,
  );
  const hint = screen.getByRole("button", { name: "Show page hint" });
  expect(hint).toHaveProperty("textContent", "Show page hint");
  expect(hint.outerHTML).not.toContain("18");
  expect(screen.queryByText(/p\. 18/)).toBeNull();
  fireEvent.click(hint);
  expect(props.onQuizHint).toHaveBeenCalledWith("quiz", "q2");
  expect(props.onCitePage).not.toHaveBeenCalled();
  await waitFor(() => expect(props.onCitePage).toHaveBeenCalledWith(target, 18));
  update({ snapshot: [{ ...quiz, hintedQuestionIds: ["q2"] }] });
  expect(screen.getByRole("button", { name: "Review p. 18" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Mass" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Answer question 2" }), {
    target: { value: "A closed system" },
  });
  click("Submit for grading");
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Cake did not accept the checkpoint action. Try again.",
  );
  expect(props.onTurn).toHaveBeenCalledWith({
    _tag: "QuizAnswers",
    checkpointId: "quiz",
    answers: [
      { questionId: "q1", answer: "a" },
      { questionId: "q2", answer: "A closed system" },
    ],
  });
  expect(screen.getByRole("textbox", { name: "Answer question 2" })).toHaveProperty(
    "value",
    "A closed system",
  );
  update({
    snapshot: [
      {
        ...quiz,
        result: {
          scorePct: 75,
          letterGrade: "C",
          passed: true,
          summaryNotes: "Review the boundary",
          feedback: [
            { questionId: "q1", points: 2, feedback: "Correct" },
            { questionId: "q2", points: 1, feedback: "Which assumption was implicit?" },
          ],
        },
      },
    ],
  });
  expect(screen.getByText("75% · C")).toBeTruthy();
  expect(screen.getByText("Which assumption was implicit?")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("restores the TutorStore draft after changing assessment or returning to chat, but not for a new attempt", () => {
  const topic = { itemId: "topic" };
  const attempt = { ...quiz, target: topic, hintedQuestionIds: ["q2"] };
  using learning = TutorLearning.create({});
  const initial = {
    items: [{ id: topic.itemId, kind: "topic", title: "Physics", diagnosticComplete: false }],
    bookProgress: [],
    active: {
      id: topic.itemId,
      kind: "topic",
      title: "Physics",
      diagnosticComplete: false,
      focusSkillId: null,
      skills: [],
      difficulty: 0,
    },
    checkpoints: [attempt, { ...oral, target: topic }],
    mindMap: null,
    focusedMindMapNodeId: null,
  } as const;
  learning.state = initial;
  using store = mount(
    createStore(TutorStore, {
      learning,
      session: () => undefined,
      open: vi.fn(),
      revealLibrary: vi.fn(),
    }),
  );
  const Surface = observer(function Surface() {
    const center = store.center;
    if (center?.kind !== "checkpoint") return null;
    return (
      <TutorCheckpointPanel
        target={center.target}
        targetTitle="Physics"
        kind={center.assessment}
        snapshot={learning.state?.checkpoints ?? []}
        busy={false}
        canSend
        onBack={() => store.showChat()}
        onKindChange={(kind) => store.openCheckpoint(topic, kind)}
        onTurn={async () => true}
        onCitePage={vi.fn()}
        quizDraft={store.currentQuizDraft}
        onQuizAnswer={(...args) => store.setQuizAnswer(...args)}
        onQuizHint={async () => true}
      />
    );
  });
  store.openCheckpoint(topic, "quiz");
  render(<Surface />);
  fireEvent.click(screen.getByRole("radio", { name: "Mass" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Answer question 2" }), {
    target: { value: "An unfinished answer" },
  });
  click("Oral Exam");
  expect(screen.getByText("Defend the invariant.")).toBeTruthy();
  click("Written Quiz");
  click("Back to Tutor Chat");
  expect(screen.queryByRole("textbox", { name: "Answer question 2" })).toBeNull();
  act(() => store.openCheckpoint(topic, "quiz"));
  expect(screen.getByRole("radio", { name: "Mass" })).toHaveProperty("checked", true);
  expect(screen.getByRole("textbox", { name: "Answer question 2" })).toHaveProperty(
    "value",
    "An unfinished answer",
  );
  expect(screen.getByRole("button", { name: "Review p. 18" })).toBeTruthy();
  act(() => {
    if (learning.state)
      learning.state = { ...learning.state, checkpoints: [{ ...attempt, id: "next" }] };
  });
  expect(screen.getByRole("textbox", { name: "Answer question 2" })).toHaveProperty("value", "");
});

it.each(["rejected", "write error"])(
  "keeps the page private after hint persistence is %s",
  async (failure) => {
    const { props } = fixture({
      snapshot: [quiz],
      onQuizHint: vi.fn(async () => {
        if (failure === "write error") throw new Error("SQLite write failed");
        return false;
      }),
    });
    click("Show page hint");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not open the hint");
    expect(props.onCitePage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Show page hint" }).outerHTML).not.toContain("18");
    expect(screen.queryByText(/p\. 18/)).toBeNull();
  },
);

it("plays and releases examiner prompts via Cake speech, and accepts a typed defense without a mic", async () => {
  const speech: WidgetSpeech = {
    speak: vi.fn(),
    stop: vi.fn(),
    release: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  };
  const { props, update, unmount } = fixture({
    kind: "oral",
    snapshot: [oral],
    speech,
    autoPlaySpeech: true,
  });
  expect(speech.speak).toHaveBeenCalledWith(
    expect.any(String),
    { id: "1", text: "Defend the invariant." },
    expect.any(Function),
  );
  click("Replay prompt");
  expect(speech.speak).toHaveBeenCalledTimes(2);
  expect(
    within(screen.getByRole("region", { name: "Examiner rubric" })).getAllByText("Queued"),
  ).toHaveLength(3);
  click("Type Answer Instead");
  const input = screen.getByRole("textbox", { name: "Your defense" });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "This is a closed system." } });
  click("Send defense");
  await waitFor(() =>
    expect(props.onTurn).toHaveBeenCalledWith({
      _tag: "OralDefense",
      checkpointId: "exam",
      revision: 1,
      answer: "This is a closed system.",
    }),
  );
  expect(speech.stop).toHaveBeenCalled();
  update({
    snapshot: [
      {
        ...oral,
        prompt: { text: "What about an open system?", revision: 2 },
        rubric: oral.rubric.map((item, i) => (i === 0 ? { ...item, status: "passed" } : item)),
      },
    ],
  });
  expect(screen.getByText("100% · A+")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Your defense" })).toHaveProperty("value", "");
  expect(speech.speak).toHaveBeenLastCalledWith(
    expect.any(String),
    { id: "2", text: "What about an open system?" },
    expect.any(Function),
  );
  unmount();
  expect(speech.release).toHaveBeenCalledTimes(2);
});
