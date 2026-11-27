import { lazy, Suspense, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { tutorPageLabel } from "../../../contracts/tutor/tutor-page-display";
import type { TutorStore } from "../../stores/TutorStore";
import { WorkspaceSourceList } from "../workspace-source-list";
import type { WorkspaceTab } from "../workspace-tab-strip";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NavItem } from "../ui/nav-item";
import { IconButton } from "../ui/icon-button";
import { Badge } from "../ui/badge";
import { Chip } from "../ui/chip";
import {
  BranchIcon,
  ChevronDownIcon,
  FileIcon,
  GraduationCapIcon,
  LogIcon,
  PlusIcon,
  SkillIcon,
} from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { TutorSkillMap } from "./tutor-skill-map";
import { TutorMindMapView } from "./tutor-mind-map-view";
import {
  bookProgressLabel,
  chapterProgressLabel,
  checkpointWorkLabel,
  reviewLabel,
  sourceQualityLabel,
} from "./tutor-study-summary";

const TutorPdfViewer = lazy(() => import("./tutor-pdf-viewer"));

type TutorTab = TutorStore["tab"];

const tutorTabs = {
  library: { label: "Library", icon: <GraduationCapIcon /> },
  chapters: { label: "Chapters", icon: <SkillIcon /> },
  pdf: { label: "PDF", icon: <FileIcon /> },
  skills: { label: "Skill Map", icon: <SkillIcon /> },
  "mind-map": { label: "Mind Map", icon: <BranchIcon /> },
} satisfies Record<TutorTab, { label: string; icon: ReactNode }>;

export function tutorAccessory(tutor: TutorStore) {
  const active = tutor.props.learning.state?.active;
  const available: TutorTab[] = ["library"];
  if (active?.kind === "book") available.push("chapters");
  if (active?.kind === "topic") available.push("skills");
  // Historical citations can reopen a PDF without selecting it as the active study item.
  if (active?.kind === "book" || (tutor.tab === "pdf" && tutor.pdfBook)) available.push("pdf");
  if (active) available.push("mind-map");
  const selected = available.includes(tutor.tab) ? tutor.tab : "library";
  const tabs: WorkspaceTab[] = available.map((id) => ({
    id,
    ...tutorTabs[id],
    active: selected === id,
    onSelect: () => tutor.show(id),
  }));
  return { tabs, content: <TutorAccessoryContent tutor={tutor} tab={selected} /> };
}

const TutorAccessoryContent = observer(function TutorAccessoryContent({
  tutor,
  tab,
}: {
  tutor: TutorStore;
  tab: TutorStore["tab"];
}) {
  const { state, error } = tutor.props.learning;
  const pdf = tab === "pdf" ? tutor.pdfBook : undefined;
  return (
    <>
      {(error || tutor.error) && (
        <p role="alert" className="px-3.5 pt-2 text-xs text-destructive">
          {error ?? tutor.error}
        </p>
      )}
      {pdf ? (
        <Suspense fallback={<LoadingState label="Opening PDF" />}>
          <TutorPdfViewer key={pdf.id} tutor={tutor} book={pdf} />
        </Suspense>
      ) : (
        <WorkspaceSourceList label="Tutor study material" className="pt-3">
          {tab === "library" ? (
            <TutorLibrary tutor={tutor} />
          ) : tab === "chapters" ? (
            <TutorChapters tutor={tutor} />
          ) : (
            <div className="px-1.5">
              {tab === "mind-map" ? (
                tutor.center?.kind === "mind-map" ? (
                  <p className="text-xs text-muted-foreground">Mind Map is open in the center.</p>
                ) : (
                  <TutorMindMapView tutor={tutor} />
                )
              ) : state?.active?.kind === "topic" ? (
                <TutorSkillMap learning={state.active} />
              ) : null}
            </div>
          )}
        </WorkspaceSourceList>
      )}
    </>
  );
});

const TutorLibrary = observer(function TutorLibrary({ tutor }: { tutor: TutorStore }) {
  const { state } = tutor.props.learning;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="mx-1.5 gap-1.5"
        disabled={!state || tutor.busy}
        onClick={() => void tutor.importPdf()}
      >
        <PlusIcon /> {tutor.importing ? "Importing PDF…" : "Upload PDF Book"}
      </Button>
      <p className="mx-1.5 mt-1.5 mb-3 text-xs text-muted-foreground">
        Without bookmarks, Tutor can send short excerpts to your configured model to estimate
        chapters.
      </p>
      {tutor.creating ? (
        <form
          className="mx-1.5 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void tutor.createTopic();
          }}
        >
          <Input
            aria-label="Topic name"
            placeholder="e.g. Linear Algebra"
            maxLength={160}
            value={tutor.title}
            onChange={(event) => {
              tutor.title = event.target.value;
            }}
            autoFocus
          />
          <div className="flex gap-1.5">
            <Button type="submit" size="sm" disabled={!tutor.title.trim() || tutor.busy}>
              Create topic
            </Button>
            <Button size="sm" variant="ghost" onClick={() => tutor.cancelTopic()}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="mx-1.5 gap-1.5"
          disabled={!state || tutor.busy}
          onClick={() => tutor.beginTopic()}
        >
          <PlusIcon /> New Socratic Topic
        </Button>
      )}
      {!state ? (
        <p role="status" className="mx-1.5 mt-3 text-xs text-muted-foreground">
          Opening Library…
        </p>
      ) : (
        (["book", "topic"] as const).map((kind) => {
          const items = state.items.filter((item) => item.kind === kind);
          return (
            <section key={kind}>
              <h2 className="mx-1.5 mt-4 mb-1.5 text-xs font-medium text-muted-foreground">
                {kind === "book" ? "Books (PDF)" : "Topics"}
              </h2>
              {items.length ? (
                <ul className="space-y-0.5">
                  {items.map((item) => {
                    const current = state.active?.id === item.id;
                    const progress = state.bookProgress.find(({ bookId }) => bookId === item.id);
                    const work = checkpointWorkLabel(state.checkpoints, { itemId: item.id });
                    const summary =
                      item.kind === "book"
                        ? [
                            progress ? bookProgressLabel(progress) : `${item.pageCount} PDF pages`,
                            progress &&
                              reviewLabel(
                                progress.chapters.reduce(
                                  (sum, chapter) => sum + chapter.dueSkills,
                                  0,
                                ),
                              ),
                            ...work,
                            item.warning && "Text warning",
                          ]
                        : [
                            item.diagnosticComplete ? "Diagnostic complete" : "Diagnostic pending",
                            ...work,
                          ];
                    return (
                      <li key={item.id}>
                        <NavItem
                          label={item.title}
                          badge={
                            current ? (
                              <Badge size="xs" variant="accent">
                                Studying
                              </Badge>
                            ) : undefined
                          }
                          description={
                            <>
                              {progress && (
                                <div className="break-words text-foreground/80">
                                  {current ? "Current" : "Resume"}: {progress.chapterTitle} ·{" "}
                                  {progress.sectionTitle}
                                </div>
                              )}
                              <div>{summary.filter(Boolean).join(" · ")}</div>
                            </>
                          }
                          icon={item.kind === "book" ? <FileIcon /> : <GraduationCapIcon />}
                          active={current}
                          disabled={!current && tutor.busy}
                          wholeRowAction
                          onClick={() => {
                            if (!current)
                              void tutor.select({ _tag: "SelectItem", itemId: item.id });
                            else tutor.show(item.kind === "book" ? "chapters" : "skills");
                          }}
                        />
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mx-1.5 text-xs text-muted-foreground">
                  {kind === "book" ? "No books yet." : "No topics yet."}
                </p>
              )}
            </section>
          );
        })
      )}
    </>
  );
});

const TutorChapters = observer(function TutorChapters({ tutor }: { tutor: TutorStore }) {
  const book = tutor.book;
  const state = tutor.props.learning.state;
  const [disclosures, setDisclosures] = useState<Record<string, boolean>>({});
  if (!book || !state) return null;
  const progress = state.bookProgress.find(({ bookId }) => bookId === book.id);
  const progressByChapter = new Map(
    progress?.chapters.map((chapter) => [chapter.chapterId, chapter]),
  );
  const due = progress?.chapters.reduce((sum, chapter) => sum + chapter.dueSkills, 0) ?? 0;
  const outstanding = checkpointWorkLabel(state.checkpoints, { itemId: book.id });
  const range = (start: number, end: number) => {
    const first = tutorPageLabel(start, book.pageOneOffset);
    const last = tutorPageLabel(end, book.pageOneOffset);
    return first === last ? `p. ${first}` : `pp. ${first}–${last}`;
  };
  return (
    <section aria-label="Book chapters">
      <h2 className="mx-1.5 mb-1 text-sm font-semibold">{book.title}</h2>
      <p className="mx-1.5 mb-3 text-xs text-muted-foreground">
        {book.outlineSource === "bookmarks"
          ? "PDF bookmarks"
          : book.outlineSource === "estimated"
            ? "Estimated outline"
            : "Local outline"}{" "}
        · {book.pageCount} PDF pages
      </p>
      <div className="mx-1.5 mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Book progress">
        {progress && <Badge size="sm">{bookProgressLabel(progress)}</Badge>}
        {due > 0 && (
          <Badge size="sm" variant="warning">
            {reviewLabel(due)}
          </Badge>
        )}
        {outstanding.map((label) => (
          <Badge key={label} size="sm">
            {label}
          </Badge>
        ))}
      </div>
      {book.warning && (
        <p role="status" className="mx-1.5 mb-3 text-xs text-foreground">
          {book.warning}
        </p>
      )}
      <ol className="space-y-1">
        {book.chapters.map((chapter) => {
          const selected = chapter.id === book.activeChapterId;
          const expanded = disclosures[chapter.id] ?? selected;
          const mastery = progressByChapter.get(chapter.id);
          const target = { itemId: book.id, chapterId: chapter.id };
          const work = checkpointWorkLabel(state.checkpoints, target);
          const attempts = state.checkpoints.filter(
            ({ target: scope }) => scope.itemId === book.id && scope.chapterId === chapter.id,
          );
          const description = [
            range(chapter.startPage, chapter.endPage),
            mastery && chapterProgressLabel(mastery),
            mastery && reviewLabel(mastery.dueSkills),
            ...work,
          ]
            .filter(Boolean)
            .join(" · ");
          const detailsId = `tutor-chapter-${chapter.id}`;
          return (
            <li key={chapter.id}>
              <NavItem
                label={chapter.title}
                badge={
                  selected ? (
                    <Badge size="xs" variant="accent">
                      Current
                    </Badge>
                  ) : undefined
                }
                icon={
                  <span className={expanded ? "block" : "block -rotate-90"}>
                    <ChevronDownIcon size={14} />
                  </span>
                }
                description={description}
                trailing={
                  <IconButton
                    tooltip={`Chapter checkpoint: ${chapter.title}`}
                    onClick={() =>
                      tutor.openCheckpoint({ itemId: book.id, chapterId: chapter.id }, "quiz")
                    }
                  >
                    <LogIcon />
                  </IconButton>
                }
                wholeRowAction
                actionProps={{
                  "aria-expanded": expanded,
                  "aria-controls": expanded ? detailsId : undefined,
                }}
                onClick={() =>
                  setDisclosures((previous) => ({ ...previous, [chapter.id]: !expanded }))
                }
              />
              {expanded && (
                <div id={detailsId} className="ml-2.5 mt-1 border-l border-hairline-subtle pl-2">
                  <ol className="space-y-0.5">
                    {chapter.sections.map((section) => (
                      <li key={section.id}>
                        <NavItem
                          label={section.title}
                          description={[
                            range(section.startPage, section.endPage),
                            sourceQualityLabel(section.sourceQuality),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                          active={section.id === book.activeSectionId}
                          disabled={tutor.busy && section.id !== book.activeSectionId}
                          wholeRowAction
                          onClick={() => {
                            if (section.id !== book.activeSectionId)
                              void tutor.select({
                                _tag: "SelectBookSection",
                                bookId: book.id,
                                chapterId: chapter.id,
                                sectionId: section.id,
                              });
                          }}
                        />
                      </li>
                    ))}
                  </ol>
                  {attempts.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 px-1.5 py-2">
                      {attempts.map((attempt) => (
                        <Chip
                          key={attempt.id}
                          onClick={() => tutor.openCheckpoint(target, attempt.kind)}
                        >
                          {attempt.kind === "quiz" ? "Written Quiz" : "Oral Exam"} ·{" "}
                          {attempt.result
                            ? `${attempt.result.scorePct}%${attempt.result.passed ? "" : " · retry"}`
                            : "Resume"}
                        </Chip>
                      ))}
                    </div>
                  )}
                  {selected && (
                    <div className="border-t border-hairline-subtle px-1.5 py-2">
                      <TutorSkillMap
                        learning={{
                          title: "Chapter mastery",
                          skills: book.skills,
                          focusSkillId: book.focusSkillId,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
});
