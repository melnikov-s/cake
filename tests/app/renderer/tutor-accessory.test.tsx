/** @vitest-environment jsdom */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { expect, it, vi } from "vitest";
import type { TutorBook } from "../../../src/contracts/tutor/tutor-state";
import { TutorAccessory } from "../../../src/renderer/components/tutor/tutor-accessory";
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
      sections: [],
    },
  ],
  diagnosticComplete: true,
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
  const tutorSelect = vi.fn();
  using fixture = createRendererStoreFixture({ client: { cakeChats: { tutorSelect } } });
  fixture.models.tutorLearning.state = {
    active: book,
    items: [book],
    mindMap: null,
    focusedMindMapNodeId: null,
    checkpoints: [],
  };
  using _view = unmountOnDispose(
    render(
      <StoreProvider store={fixture.root}>
        <TutorAccessory />
      </StoreProvider>,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Chapters" }));
  const mastery = within(screen.getByRole("region", { name: "Chapter mastery skill map" }));
  expect(mastery.getByText("60% mastery")).toBeTruthy();
  expect(mastery.getByText("Read a numerator")).toBeTruthy();
  expect(mastery.getByText("Focus", { exact: true })).toBeTruthy();
  expect(screen.getByText(/Diagnostic complete/)).toBeTruthy();

  await user.click(
    screen.getByRole("button", { name: "Chapter checkpoint: Equivalent fractions" }),
  );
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
});
