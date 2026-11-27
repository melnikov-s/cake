import { lazy, Suspense } from "react";
import { observer, useStore } from "r-state-tree/react";
import { tutorPageLabel } from "../../../contracts/tutor/tutor-page-display";
import { RootStore } from "../../stores/RootStore";
import type { TutorStore } from "../../stores/TutorStore";
import { WorkspaceTabStrip } from "../workspace-tab-strip";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NavItem } from "../ui/nav-item";
import { IconButton } from "../ui/icon-button";
import { BranchIcon, FileIcon, GraduationCapIcon, LogIcon, PlusIcon, SkillIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { TutorSkillMap } from "./tutor-skill-map";
import { TutorMindMapView } from "./tutor-mind-map-view";

const TutorPdfViewer = lazy(() => import("./tutor-pdf-viewer"));

export const TutorAccessory = observer(function TutorAccessory() {
  const tutor = useStore(RootStore).tutorStore;
  const { state, error } = tutor.props.learning;
  const hasScopedTab =
    state?.active?.kind === "book" ? tutor.tab === "chapters" : tutor.tab === "skills";
  const showPdf = tutor.tab === "pdf" && tutor.pdfBook;
  const showMindMap = Boolean(state?.active && tutor.tab === "mind-map");
  const library = !showPdf && !hasScopedTab && !showMindMap;
  const scope = state?.active?.kind === "book" ? "chapters" : "skills";
  return (
    <>
      <header className="@container flex h-11 shrink-0 items-center border-b border-hairline-subtle px-3.5">
        <WorkspaceTabStrip
          label="Tutor content"
          showWidgets={false}
          tabs={[
            {
              id: "library",
              label: "Library",
              icon: <GraduationCapIcon />,
              active: library,
              onSelect: () => tutor.show("library"),
            },
            {
              id: scope,
              label: scope === "chapters" ? "Chapters" : "Skill Map",
              icon: <SkillIcon />,
              active: hasScopedTab,
              onSelect: () => tutor.show(scope),
            },
            ...(state?.active
              ? [
                  {
                    id: "mind-map",
                    label: "Mind Map",
                    icon: <BranchIcon />,
                    active: showMindMap,
                    onSelect: () => tutor.show("mind-map"),
                  },
                ]
              : []),
            ...(tutor.pdfBook
              ? [
                  {
                    id: "pdf",
                    label: "PDF",
                    icon: <FileIcon />,
                    active: Boolean(showPdf),
                    onSelect: () => tutor.show("pdf" as const),
                  },
                ]
              : []),
          ]}
        />
      </header>
      {(error || tutor.error) && (
        <p role="alert" className="px-3.5 pt-2 text-xs text-destructive">
          {error ?? tutor.error}
        </p>
      )}
      {showPdf ? (
        <Suspense fallback={<LoadingState label="Opening PDF" />}>
          <TutorPdfViewer key={showPdf.id} tutor={tutor} book={showPdf} />
        </Suspense>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
          {library ? (
            <TutorLibrary tutor={tutor} />
          ) : showMindMap ? (
            tutor.center?.kind === "mind-map" ? (
              <p className="text-xs text-muted-foreground">Mind Map is open in the center.</p>
            ) : (
              <TutorMindMapView tutor={tutor} />
            )
          ) : state?.active?.kind === "topic" ? (
            <TutorSkillMap learning={state.active} />
          ) : tutor.book ? (
            <TutorChapters tutor={tutor} />
          ) : (
            <p className="text-xs text-muted-foreground">Select a topic in Library.</p>
          )}
        </div>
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
        className="gap-1.5"
        disabled={!state || tutor.busy}
        onClick={() => void tutor.importPdf()}
      >
        <PlusIcon /> {tutor.importing ? "Importing PDF…" : "Upload PDF Book"}
      </Button>
      <p className="mt-1.5 mb-3 text-xs text-muted-foreground">
        Without bookmarks, Tutor can send short excerpts to your configured model to estimate
        chapters.
      </p>
      {tutor.creating ? (
        <form
          className="space-y-2"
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
          className="gap-1.5"
          disabled={!state || tutor.busy}
          onClick={() => tutor.beginTopic()}
        >
          <PlusIcon /> New Socratic Topic
        </Button>
      )}
      {!state ? (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          Opening Library…
        </p>
      ) : (
        (["book", "topic"] as const).map((kind) => {
          const items = state.items.filter((item) => item.kind === kind);
          return (
            <section key={kind}>
              <h2 className="mt-4 mb-1.5 text-xs font-medium text-muted-foreground">
                {kind === "book" ? "Books (PDF)" : "Topics"}
              </h2>
              {items.length ? (
                <ul className="space-y-0.5">
                  {items.map((item) => (
                    <li key={item.id}>
                      <NavItem
                        label={item.title}
                        description={
                          item.kind === "book"
                            ? `${item.pageCount} PDF pages${item.warning ? " · Text warning" : ""}`
                            : item.diagnosticComplete
                              ? "Diagnostic complete"
                              : "Diagnostic pending"
                        }
                        icon={item.kind === "book" ? <FileIcon /> : <GraduationCapIcon />}
                        active={state.active?.id === item.id}
                        disabled={tutor.busy}
                        wholeRowAction
                        onClick={() => {
                          if (state.active?.id !== item.id)
                            void tutor.select({ _tag: "SelectItem", itemId: item.id });
                          else if (item.kind === "book") tutor.show("chapters");
                        }}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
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
  if (!book) return null;
  const range = (start: number, end: number) => {
    const first = tutorPageLabel(start, book.pageOneOffset);
    const last = tutorPageLabel(end, book.pageOneOffset);
    return first === last ? `p. ${first}` : `pp. ${first}–${last}`;
  };
  return (
    <section aria-label="Book chapters">
      <h2 className="mb-1 text-sm font-semibold">{book.title}</h2>
      <p className="mb-3 text-xs text-muted-foreground">
        {book.outlineSource === "bookmarks"
          ? "PDF bookmarks"
          : book.outlineSource === "estimated"
            ? "Estimated outline"
            : "Local outline"}{" "}
        · {book.pageCount} PDF pages
      </p>
      {book.warning && (
        <p role="status" className="mb-3 text-xs text-foreground">
          {book.warning}
        </p>
      )}
      <ol className="space-y-1">
        {book.chapters.map((chapter) => {
          const selected = chapter.id === book.activeChapterId;
          return (
            <li key={chapter.id}>
              <NavItem
                label={chapter.title}
                description={
                  `${range(chapter.startPage, chapter.endPage)}` +
                  (selected
                    ? ` · Diagnostic ${book.diagnosticComplete ? "complete" : "pending"}`
                    : "")
                }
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
                active={selected}
                disabled={tutor.busy}
                wholeRowAction
                onClick={() => {
                  const section = chapter.sections[0];
                  if (section && !selected)
                    void tutor.select({
                      _tag: "SelectBookSection",
                      bookId: book.id,
                      chapterId: chapter.id,
                      sectionId: section.id,
                    });
                }}
              />
              {selected && (
                <div className="ml-2.5 mt-1 border-l border-hairline-subtle pl-2">
                  <ol className="space-y-0.5">
                    {chapter.sections.map((section) => (
                      <li key={section.id}>
                        <NavItem
                          label={section.title}
                          description={`${range(section.startPage, section.endPage)} · ${section.tokenEstimate.toLocaleString()} est. tokens`}
                          active={section.id === book.activeSectionId}
                          disabled={tutor.busy}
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
                  <div className="border-t border-hairline-subtle px-1.5 py-2">
                    <TutorSkillMap
                      learning={{
                        title: "Chapter mastery",
                        skills: book.skills,
                        focusSkillId: book.focusSkillId,
                      }}
                    />
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
});
