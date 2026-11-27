// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore } from "r-state-tree";
import { observer } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { TutorCheckpointPanel } from "../../../src/renderer/components/tutor/tutor-checkpoint-panel";
import { TutorMindMapView } from "../../../src/renderer/components/tutor/tutor-mind-map-view";
import { TutorLearning } from "../../../src/renderer/models/TutorLearning";
import { TutorStore } from "../../../src/renderer/stores/TutorStore";
import { planTutorSections } from "../../../src/services/tutor/book-sections";
import { openTopicStorage, type TopicStorage } from "../../../src/services/tutor/topic-storage";
import { tutorPdfFixture } from "../../fixtures/tutor-pdf";
import { mountWithClient } from "./mount-with-client";
import { createTestClient } from "./test-client";

afterEach(cleanup);

function mountTutor(storage: TopicStorage, bytes: Buffer) {
  const learning = TutorLearning.create({});
  const unsubscribe = storage.subscribe((snapshot) => (learning.state = snapshot));
  const tutorSelect = vi.fn(async (input: Parameters<TopicStorage["select"]>[0]) => {
    storage.select(input);
    return storage.read();
  });
  const tutorPdfChunk = vi.fn(async () => ({ data: bytes.toString("base64"), size: bytes.length }));
  const { root, subject: tutor } = mountWithClient(
    createStore(TutorStore, {
      learning,
      session: () => undefined,
      open() {},
      revealLibrary() {},
    }),
    createTestClient({ cakeChats: { tutorSelect, tutorPdfChunk } }),
  );
  return {
    tutor,
    tutorSelect,
    tutorPdfChunk,
    [Symbol.dispose]() {
      root[Symbol.dispose]();
      unsubscribe();
      learning[Symbol.dispose]();
    },
  };
}

it("captures only the rendered PDF page, without substituting lesson or citation navigation", () => {
  const storage = openTopicStorage(":memory:");
  try {
    const bookId = randomUUID();
    const pages = ["First PDF page", "Second PDF page", "Third PDF page"];
    const chapter = { title: "Lesson", startPage: 1, endPage: 3 };
    storage.insertBook(bookId, "fixture", pages, null, {
      title: "Fixture book",
      outlineSource: "bookmarks",
      pageOneOffset: 1,
      pageOneSource: "unconfirmed",
      pageQualities: pages.map(() => "readable"),
      chapters: [{ ...chapter, sections: planTutorSections(pages, chapter) }],
    });
    using fixture = mountTutor(storage, Buffer.alloc(0));
    const { tutor } = fixture;
    expect(tutor.visiblePdfPage).toBeNull();
    expect(tutor.viewPhysicalPage(bookId, 2)).toBe(true);
    expect(tutor.visiblePdfPage).toBeNull();
    tutor.didRenderPdfPage(bookId, 2);
    const captured = tutor.visiblePdfPage;
    expect(captured).toEqual({ bookId, physicalPage: 2 });
    tutor.movePdfPage(3);
    tutor.clearRenderedPdfPage(bookId, 2);
    tutor.didRenderPdfPage(bookId, 2); // A stale render cannot retarget the viewer.
    expect(tutor.visiblePdfPage).toBeNull();
    tutor.didRenderPdfPage(bookId, 3);
    expect(tutor.visiblePdfPage).toEqual({ bookId, physicalPage: 3 });
    tutor.show("chapters");
    expect(tutor.visiblePdfPage).toBeNull();
    tutor.clearRenderedPdfPage(bookId, 3);
    tutor.show("pdf");
    expect(tutor.visiblePdfPage).toBeNull();
    expect(captured).toEqual({ bookId, physicalPage: 2 });
  } finally {
    storage.close();
  }
});

it("opens the original hint and map PDF pages after correcting page one and restarting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cake-tutor-navigation-"));
  const path = join(dir, "learning.sqlite");
  const bookId = randomUUID();
  const pages = Array.from({ length: 8 }, (_, index) => `Source passage on PDF page ${index + 1}.`);
  const chapter = { title: "Source passages", startPage: 1, endPage: pages.length };
  const bytes = Buffer.from(tutorPdfFixture({ pages: pages.map((text) => [text]) }));
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const run = async (storage: TopicStorage, afterRestart: boolean) => {
    const context = storage.getContext();
    if (context?.kind !== "book") throw new Error("Expected active book");
    const target = { itemId: context.id, chapterId: context.activeChapterId };
    using fixture = mountTutor(storage, bytes);
    const { tutor } = fixture;

    if (!afterRestart) {
      const source = storage.checkpoints.resolveSource(target);
      // Use an actual sampled passage; its first label is its physical page while offset is 1.
      const passage = source.chapter?.passages.find(({ physicalPage }) => physicalPage === 6);
      if (!passage || passage.printedPage !== 6) throw new Error("Fixture needs PDF page 6");
      storage.checkpoints.startQuiz(
        {
          target,
          title: "Source quiz",
          passThresholdPct: 75,
          questions: [
            {
              id: "choice",
              kind: "mcq",
              prompt: "Choose a source feature",
              options: [
                { id: "a", text: "One" },
                { id: "b", text: "Two" },
              ],
              correctOptionId: "a",
              rubricHint: "First feature",
            },
            {
              id: "recall",
              kind: "short",
              prompt: "Explain the source",
              citedPage: passage.printedPage,
              rubricHint: "Specific details",
            },
          ],
        },
        "start-turn",
      );
      storage.setMindMap({
        ...target,
        nodes: [
          {
            id: "source",
            label: "Source",
            summary: "Evidence from the PDF",
            level: 0,
            pages: "5–6",
          },
        ],
        edges: [],
      });
      expect(tutor.mindMap?.nodes[0]?.source?.label).toBe("pp. 5–6");
      tutor.movePdfPage(4);
      expect(
        await tutor.select({ _tag: "SetBookPageOne", bookId, physicalPage: tutor.pdfPage }),
      ).toBe(true);
    }
    expect(tutor.book).toMatchObject({ pageOneOffset: 4, pageOneSource: "manual" });

    const Quiz = observer(function Quiz() {
      return (
        <TutorCheckpointPanel
          target={target}
          targetTitle={chapter.title}
          kind="quiz"
          snapshot={tutor.props.learning.state?.checkpoints ?? []}
          busy={tutor.busy}
          canSend
          onKindChange={() => {}}
          onBack={() => {}}
          onTurn={async () => true}
          onQuizAnswer={() => {}}
          onQuizPage={(id, questionId) => tutor.showQuizPage(id, questionId)}
        />
      );
    });
    const quiz = render(<Quiz />);
    if (!afterRestart) {
      fixture.tutorPdfChunk.mockRejectedValueOnce(new Error("PDF is missing"));
      click("Show page hint");
      await screen.findByRole("alert");
      expect(tutor.citation).toBeUndefined();
      expect(storage.read().checkpoints[0]).not.toHaveProperty("hintedQuestionIds");
      expect(fixture.tutorSelect).not.toHaveBeenCalledWith(
        expect.objectContaining({ _tag: "UseQuizHint" }),
        expect.anything(),
      );
      click("Show page hint");
      await screen.findByRole("button", { name: "Review p. 3" });
    } else {
      click("Review p. 3");
    }
    await waitFor(() => expect(tutor.pdfPage).toBe(6));
    expect(tutor.tab).toBe("pdf");
    expect(tutor.citation).toMatchObject({ bookId, physicalPage: 6, printedPage: "3" });
    expect(storage.read().checkpoints[0]).toMatchObject({ hintedQuestionIds: ["recall"] });
    quiz.unmount();

    const map = render(<TutorMindMapView tutor={tutor} />);
    click("Source, mastery 0 out of 5");
    expect(screen.getByText("Source: pp. 2–3")).toBeTruthy();
    click("Jump to p. 2");
    expect(tutor.pdfPage).toBe(5);
    expect(tutor.citation).toMatchObject({ bookId, physicalPage: 5, printedPage: "2" });
    map.unmount();
  };
  try {
    let storage = openTopicStorage(path);
    try {
      storage.insertBook(bookId, "fixture", pages, null, {
        title: "Fixture book",
        outlineSource: "bookmarks",
        pageOneOffset: 1,
        pageOneSource: "unconfirmed",
        pageQualities: pages.map(() => "readable"),
        chapters: [{ ...chapter, sections: planTutorSections(pages, chapter) }],
      });
      await run(storage, false);
    } finally {
      storage.close();
    }
    storage = openTopicStorage(path);
    try {
      await run(storage, true);
    } finally {
      storage.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
