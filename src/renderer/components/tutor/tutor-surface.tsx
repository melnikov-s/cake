import { useEffect, useLayoutEffect, useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import {
  nextTutorBookSection,
  suggestedTutorBookSection,
} from "../../../contracts/tutor/tutor-book-progress";
import { tutorPageLabel } from "../../../contracts/tutor/tutor-page-display";
import { tutorCommands } from "../../../contracts/tutor/tutor-state";
import { RootStore } from "../../stores/RootStore";
import { Chat } from "../chat";
import { ErrorNotice } from "../error-notice";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Chip } from "../ui/chip";
import { GraduationCapIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { TutorCheckpointPanel } from "./tutor-checkpoint-panel";
import { TutorMindMapView } from "./tutor-mind-map-view";
import { sourceQualityLabel } from "./tutor-study-summary";

export const TutorSurface = observer(function TutorSurface() {
  const root = useStore(RootStore);
  const tutor = root.tutorStore;
  const session = tutor.props.session();
  const { state, error } = tutor.props.learning;
  const chat = tutor.chat;
  const center = tutor.center;
  const heading = useRef<HTMLHeadingElement>(null);
  const hadCenter = useRef(false);
  const centerOpen = Boolean(center);
  const diagnosticCheckKey = tutor.diagnosticCheckKey;
  useEffect(() => {
    if (!diagnosticCheckKey) return;
    const request = new AbortController();
    void tutor.checkDiagnostic(diagnosticCheckKey, request.signal);
    return () => request.abort();
  }, [tutor, diagnosticCheckKey]);
  useLayoutEffect(() => {
    if (hadCenter.current && !centerOpen) heading.current?.focus({ preventScroll: true });
    hadCenter.current = centerOpen;
  }, [centerOpen]);
  if (error || session?.model.observationError)
    return (
      <div className="p-5">
        <ErrorNotice
          title="Could not open Tutor"
          message={error ?? session?.model.observationError ?? "Tutor is unavailable."}
        />
      </div>
    );
  if (!state || !chat || !session?.model.sessionFile)
    return (
      <div className="grid h-full place-content-center">
        <LoadingState label="Opening Tutor" />
      </div>
    );
  const active = state.active;
  if (!active)
    return (
      <div className="grid h-full place-content-center justify-items-center gap-3 p-8 text-center">
        <span className="grid size-11 place-items-center rounded-lg border border-hairline bg-card text-accent">
          <GraduationCapIcon size={23} />
        </span>
        <h1 className="font-display text-xl font-semibold">What do you want to learn?</h1>
        <Button
          variant="outline"
          onClick={() => {
            tutor.showLibrary();
            tutor.beginTopic();
          }}
        >
          New Socratic Topic
        </Button>
      </div>
    );
  if (center?.kind === "mind-map") return <TutorMindMapView tutor={tutor} expanded />;
  if (center?.kind === "checkpoint")
    return (
      <TutorCheckpointPanel
        key={JSON.stringify(center.target)}
        target={center.target}
        targetTitle={tutor.checkpointTitle(center.target) ?? active.title}
        kind={center.assessment}
        snapshot={state.checkpoints}
        quizDraft={tutor.currentQuizDraft}
        onQuizAnswer={(id, questionId, answer) => tutor.setQuizAnswer(id, questionId, answer)}
        onQuizPage={(id, questionId) => tutor.showQuizPage(id, questionId)}
        busy={tutor.busy}
        canSend={tutor.canSendCommand}
        onKindChange={(kind) => tutor.openCheckpoint(center.target, kind)}
        onBack={(id) => tutor.backFromCheckpoint(id)}
        onTurn={(turn) => tutor.sendCheckpointTurn(turn)}
        speech={root.inlineWidgetStore.speech}
        autoPlaySpeech={root.speechSettingsStore.enabled}
      />
    );

  const scope = tutor.activeScope;
  const { diagnosticComplete } = active;
  const diagnosticStart = tutor.diagnosticStart;
  const drillLabel = tutor.focusedNode?.label;
  const nextLesson = active.kind === "book" ? nextTutorBookSection(active) : undefined;
  const suggestNext = active.kind === "book" && suggestedTutorBookSection(active);
  const viewedPage = tutor.visiblePdfPage;
  const viewedBook = tutor.pdfBook;
  const printedPage =
    viewedPage && viewedBook && tutorPageLabel(viewedPage.physicalPage, viewedBook.pageOneOffset);
  return (
    <div className="flex h-full min-h-0 flex-col" data-slot="tutor-surface">
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-hairline-subtle px-4">
        <GraduationCapIcon />
        <h1
          ref={heading}
          tabIndex={-1}
          title={active.title}
          className="min-w-0 truncate text-sm font-semibold"
        >
          {active.title}
        </h1>
        <Badge size="sm" variant={diagnosticComplete ? "success" : "default"}>
          {diagnosticComplete ? "Practice" : "Diagnostic"}
        </Badge>
        {drillLabel && (
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={drillLabel}>
            Drill: {drillLabel}
          </span>
        )}
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => tutor.showLibrary()}>
          Library
        </Button>
      </header>
      {active.kind === "book" && tutor.section && (
        <div
          className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline-subtle px-4 py-1.5 text-xs"
          data-slot="tutor-section-context"
        >
          <button
            type="button"
            className="text-left font-medium hover:underline"
            onClick={() => tutor.show("chapters")}
          >
            {tutor.chapter?.title} · {tutor.section.title}
          </button>
          <span className="text-muted-foreground">
            PDF {tutor.section.startPage}
            {tutor.section.endPage !== tutor.section.startPage && `–${tutor.section.endPage}`}
          </span>
          {sourceQualityLabel(tutor.section.sourceQuality) && (
            <Badge size="sm" variant="warning">
              {sourceQualityLabel(tutor.section.sourceQuality)}
            </Badge>
          )}
          {active.difficulty !== 0 && (
            <Badge size="sm" variant="outline">
              {active.difficulty > 0 ? "Harder" : "Easier"} · {Math.abs(active.difficulty)}/2
            </Badge>
          )}
          <button
            type="button"
            className="ml-auto text-accent hover:underline"
            onClick={() => {
              if (!tutor.section) return;
              const page = tutor.section.startPage;
              tutor.viewCitation({
                bookId: active.id,
                physicalPage: page,
                printedPage: tutorPageLabel(page, active.pageOneOffset),
              });
            }}
          >
            Open section in PDF
          </button>
          {active.warning && (
            <span className="basis-full text-muted-foreground">{active.warning}</span>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <Chat
          store={chat}
          showContextUsage={false}
          empty={
            <div className="grid min-h-44 place-content-center text-center text-sm text-muted-foreground">
              {active.kind === "book" ? "Ask about the selected section." : "Ask about this topic."}
            </div>
          }
          composerHeader={
            <div className="flex flex-wrap items-center gap-1.5 pb-1">
              {diagnosticStart?.kind === "starting" && (
                <div className="basis-full py-1">
                  <LoadingState
                    label={
                      active.kind === "book" ? "Starting chapter diagnostic" : "Starting diagnostic"
                    }
                  />
                </div>
              )}
              {diagnosticStart && diagnosticStart.kind !== "starting" && (
                <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs">
                  {diagnosticStart.kind === "failed" && (
                    <p role="alert" className="text-destructive">
                      {diagnosticStart.message}
                    </p>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!tutor.canSendCommand}
                    onClick={() => void tutor.recoverDiagnostic()}
                  >
                    {diagnosticStart.kind === "failed" ? "Retry diagnostic" : "Start diagnostic"}
                  </Button>
                </div>
              )}
              {viewedPage && viewedPage.bookId === active.id && (
                <Badge size="sm" variant="outline" data-slot="tutor-viewed-page">
                  Viewing PDF {viewedPage.physicalPage}
                  {printedPage !== String(viewedPage.physicalPage) && ` · printed ${printedPage}`}
                </Badge>
              )}
              {nextLesson && active.kind === "book" && (
                <Chip
                  title={
                    suggestNext
                      ? `Placed skills are independent. Continue to ${nextLesson.section.title}`
                      : nextLesson.section.title
                  }
                  disabled={!tutor.canSendCommand}
                  onClick={() =>
                    void tutor.select({
                      _tag: "SelectBookSection",
                      bookId: active.id,
                      chapterId: nextLesson.chapterId,
                      sectionId: nextLesson.section.id,
                    })
                  }
                >
                  {suggestNext ? "Next section suggested" : "Next section"}
                </Chip>
              )}
              {tutorCommands.map((command) =>
                active.kind === "book" && command === "Show progress" ? (
                  <Chip key={command} onClick={() => tutor.show("chapters")}>
                    {command}
                  </Chip>
                ) : (
                  <Chip
                    key={command}
                    disabled={!tutor.canSendCommand}
                    onClick={() => void tutor.send(command)}
                  >
                    {command}
                  </Chip>
                ),
              )}
              {scope && (
                <>
                  <Chip onClick={() => tutor.openCheckpoint(scope, "quiz")}>Written Quiz</Chip>
                  <Chip onClick={() => tutor.openCheckpoint(scope, "oral")}>Oral Exam</Chip>
                </>
              )}
            </div>
          }
        />
      </div>
    </div>
  );
});
