import { observer, useStore } from "r-state-tree/react";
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

export const TutorSurface = observer(function TutorSurface() {
  const tutor = useStore(RootStore).tutorStore;
  const session = tutor.props.session();
  const { state, error } = tutor.props.learning;
  const chat = tutor.chat;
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
  return (
    <div className="flex h-full min-h-0 flex-col" data-slot="tutor-surface">
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-hairline-subtle px-4">
        <GraduationCapIcon />
        <h1 title={active.title} className="min-w-0 truncate text-sm font-semibold">
          {active.title}
        </h1>
        {active.kind === "topic" && (
          <Badge size="sm" variant={active.diagnosticComplete ? "success" : "default"}>
            {active.diagnosticComplete ? "Practice" : "Diagnostic"}
          </Badge>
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
            PDF {tutor.section.startPage}–{tutor.section.endPage} ·{" "}
            {tutor.section.tokenEstimate.toLocaleString()} est. tokens
          </span>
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
              {active.kind === "book"
                ? "Ask about the selected section."
                : "Start with a short diagnostic."}
            </div>
          }
          composerHeader={
            active.kind === "topic" ? (
              <div className="flex flex-wrap gap-1.5 pb-1">
                {!active.diagnosticComplete && (
                  <Chip
                    disabled={!tutor.canSendCommand}
                    onClick={() => tutor.send("Start the diagnostic")}
                  >
                    Start diagnostic
                  </Chip>
                )}
                {tutorCommands.map((command) => (
                  <Chip
                    key={command}
                    disabled={!tutor.canSendCommand}
                    onClick={() => tutor.send(command)}
                  >
                    {command}
                  </Chip>
                ))}
              </div>
            ) : (
              <div className="flex gap-1.5 pb-1">
                <Chip
                  disabled={!tutor.canSendCommand}
                  onClick={() => tutor.send("Start the chapter diagnostic")}
                >
                  Start chapter diagnostic
                </Chip>
                <Chip disabled={!tutor.canSendCommand} onClick={() => tutor.send("Just tell me")}>
                  Just tell me
                </Chip>
              </div>
            )
          }
        />
      </div>
    </div>
  );
});
