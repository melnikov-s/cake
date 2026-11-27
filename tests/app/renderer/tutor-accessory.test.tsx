/** @vitest-environment jsdom */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import type { TutorBook, TutorState } from "../../../src/contracts/tutor/tutor-state";
import { WorkspaceNavigator } from "../../../src/renderer/components/workspace-navigator";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const book: TutorBook = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "book",
  title: "Fractions",
  pageCount: 4,
  pageOneOffset: 2,
  warning: null,
  outlineSource: "bookmarks",
  inverted: false,
  activeChapterId: "00000000-0000-4000-8000-000000000002",
  activeSectionId: "00000000-0000-4000-8000-000000000003",
  chapters: [
    {
      id: "00000000-0000-4000-8000-000000000002",
      title: "Unit fractions",
      startPage: 2,
      endPage: 3,
      sections: [
        {
          id: "00000000-0000-4000-8000-000000000003",
          title: "Fraction parts",
          startPage: 2,
          endPage: 3,
          tokenEstimate: 12,
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000004",
      title: "Equivalent fractions",
      startPage: 4,
      endPage: 4,
      sections: [
        {
          id: "00000000-0000-4000-8000-000000000006",
          title: "Equivalent values",
          startPage: 4,
          endPage: 4,
          tokenEstimate: 16,
          sourceQuality: "partial",
        },
      ],
    },
  ],
  diagnosticComplete: true,
  difficulty: 0,
  focusSkillId: "00000000-0000-4000-8000-000000000005",
  skills: [
    {
      id: "00000000-0000-4000-8000-000000000005",
      title: "Read a numerator",
      level: 3,
      misconception: "",
      reviewAt: null,
    },
  ],
};

it("opens an inactive chapter's checkpoint without selecting it or hiding active mastery", async () => {
  const user = userEvent.setup();
  const nextChapter = book.chapters[1]!;
  const nextSection = nextChapter.sections[0]!;
  const target = { itemId: book.id, chapterId: nextChapter.id };
  const initialState: TutorState = {
    active: book,
    items: [book],
    bookProgress: [
      {
        bookId: book.id,
        chapterTitle: "Unit fractions",
        sectionTitle: "Fraction parts",
        chapters: [
          { chapterId: book.activeChapterId, skills: 1, independentSkills: 0, dueSkills: 1 },
          { chapterId: nextChapter.id, skills: 2, independentSkills: 2, dueSkills: 0 },
        ],
      },
    ],
    mindMap: null,
    focusedMindMapNodeId: null,
    checkpoints: [
      {
        id: "pending-quiz",
        kind: "quiz",
        title: "Equivalent values quiz",
        sourceLabel: "p. 3",
        passThresholdPct: 75,
        target,
        questions: [{ id: "reason", kind: "short", prompt: "Explain why they are equivalent" }],
        result: null,
      },
      {
        id: "graded-exam",
        kind: "oral",
        title: "Equivalent values defense",
        sourceLabel: "p. 3",
        passThresholdPct: 75,
        target,
        rubric: [],
        prompt: null,
        result: { scorePct: 67, letterGrade: "D+", passed: false, weakestAreas: ["Justification"] },
      },
    ],
  };
  const tutorSelect = vi.fn(async () => initialState);
  using fixture = createRendererStoreFixture({ client: { cakeChats: { tutorSelect } } });
  fixture.root.appShellStore.selectWorkspace("tutor");
  fixture.models.tutorLearning.state = initialState;
  using _view = unmountOnDispose(
    render(
      <StoreProvider store={fixture.root}>
        <WorkspaceNavigator />
      </StoreProvider>,
    ),
  );
  const workspace = screen.getByRole("complementary", { name: "Workspace" });
  const tabs = within(workspace).getByRole("group", { name: "Tutor content" });
  expect(
    within(tabs)
      .getAllByRole("button")
      .map(({ textContent }) => textContent),
  ).toEqual(["Library", "Chapters", "PDF", "Mind Map"]);
  const libraryBook = within(workspace).getByRole("button", { name: /^Fractions/ });
  expect(libraryBook.textContent).toContain("Current: Unit fractions · Fraction parts");
  expect(libraryBook.textContent).toContain("1/2 chapters at independent mastery");
  expect(libraryBook.textContent).toContain(
    "1 review due · 1 unfinished assessment · 1 assessment to retry",
  );
  await user.click(screen.getByRole("button", { name: "Chapters" }));
  const mastery = within(screen.getByRole("region", { name: "Chapter mastery skill map" }));
  expect(mastery.getByText("60% mastery")).toBeTruthy();
  expect(mastery.getByText("Read a numerator")).toBeTruthy();
  expect(mastery.getByText("Focus", { exact: true })).toBeTruthy();
  const disclosure = screen.getByRole("button", { name: /^Equivalent fractions/ });
  expect(disclosure.textContent).toContain("2/2 skills independent");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await user.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(tutorSelect).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: /Equivalent values.*Limited source text/ }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Oral Exam · 67% · retry" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Written Quiz · Resume" }));
  expect(tutorSelect).not.toHaveBeenCalled();
  expect(fixture.root.tutorStore.center).toMatchObject({
    kind: "checkpoint",
    assessment: "quiz",
    target: { itemId: book.id, chapterId: book.chapters[1]?.id },
  });
  expect(screen.getByRole("button", { name: /Fraction parts/ }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(mastery.getByText("60% mastery")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: /Equivalent values/ }));
  expect(tutorSelect).toHaveBeenCalledExactlyOnceWith(
    {
      _tag: "SelectBookSection",
      bookId: book.id,
      chapterId: nextChapter.id,
      sectionId: nextSection.id,
    },
    expect.anything(),
  );
});
