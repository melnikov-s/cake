import { useRef, useState } from "react";
import {
  oralRubricGrade,
  sameCheckpointTarget,
  type QuizAnswer,
  type TutorCheckpoint,
  type TutorCheckpointKind,
  type TutorCheckpointSnapshot,
  type TutorCheckpointTarget,
  type TutorCheckpointTurn,
  type TutorOralExam,
  type TutorQuiz,
} from "../../../contracts/tutor/tutor-checkpoint";
import { cn } from "../../lib/utils";
import type { WidgetSpeech } from "../../speech/widget-speech";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ArrowLeftIcon } from "../ui/icons";
import { LoadingState } from "../ui/loading-state";
import { SegmentedControlButton, SegmentedControlGroup } from "../ui/segmented-control";
import { Textarea } from "../ui/textarea";
import { TutorOralDefense } from "./tutor-oral-defense";

export interface TutorCheckpointPanelProps {
  target: TutorCheckpointTarget;
  targetTitle: string;
  kind: TutorCheckpointKind;
  snapshot: TutorCheckpointSnapshot;
  busy: boolean;
  canSend: boolean;
  onKindChange(kind: TutorCheckpointKind): void;
  onBack(checkpointId: string | undefined): void;
  onTurn(turn: TutorCheckpointTurn): Promise<boolean>;
  quizDraft?: ReadonlyMap<string, string>;
  onQuizAnswer(checkpointId: string, questionId: string, answer: string): void;
  onQuizHint(checkpointId: string, questionId: string): Promise<boolean>;
  onCitePage?(target: TutorCheckpointTarget, printedPage: number): void;
  speech?: WidgetSpeech;
  autoPlaySpeech?: boolean;
}

const kinds: readonly TutorCheckpointKind[] = ["quiz", "oral"];
const names = { quiz: "Written Quiz", oral: "Oral Exam" } as const;
const statusLabels = {
  queued: "Queued",
  probing: "Probing",
  passed: "Passed",
  needs_work: "Needs work",
} as const;

function QuizSheet({
  quiz,
  disabled,
  answers,
  onAnswer,
  onGrade,
  onCitePage,
}: {
  quiz: TutorQuiz;
  disabled: boolean;
  answers?: ReadonlyMap<string, string>;
  onAnswer(questionId: string, answer: string): void;
  onGrade(answers: QuizAnswer[]): void;
  onCitePage?: (questionId: string, printedPage: number) => void;
}) {
  const ready = quiz.questions.every((question) => answers?.get(question.id)?.trim());
  const result = quiz.result;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || result || disabled) return;
        onGrade(
          quiz.questions.map((question) => ({
            questionId: question.id,
            answer: answers?.get(question.id)?.trim() ?? "",
          })),
        );
      }}
    >
      {quiz.questions.map((question, index) => {
        const page = question.citedPage;
        const grade = result?.feedback.find((item) => item.questionId === question.id);
        const promptLabel = `${index + 1}. ${question.prompt}`;
        return (
          <fieldset
            key={question.id}
            className="min-w-0 space-y-2 rounded-md border border-hairline px-4 py-3"
          >
            <legend className="sr-only">{promptLabel}</legend>
            <p className="text-sm font-medium" aria-hidden="true">
              {promptLabel}
            </p>
            {grade ? (
              <div className="flex flex-wrap items-baseline gap-2">
                <Badge size="sm" variant={grade.points === 2 ? "success" : "default"}>
                  {grade.points}/2
                </Badge>
                <p className="min-w-48 flex-1 text-sm text-muted-foreground">{grade.feedback}</p>
              </div>
            ) : question.kind === "mcq" ? (
              <div className="space-y-1">
                {question.options?.map((option) => (
                  <label
                    key={option.id}
                    className="flex min-h-7 items-center gap-2 rounded-sm px-2 text-sm hover:bg-muted"
                  >
                    <input
                      type="radio"
                      name={question.id}
                      value={option.id}
                      disabled={disabled}
                      checked={answers?.get(question.id) === option.id}
                      onChange={() => onAnswer(question.id, option.id)}
                      className="accent-accent"
                    />
                    {option.text}
                  </label>
                ))}
              </div>
            ) : (
              <Textarea
                aria-label={`Answer question ${index + 1}`}
                maxLength={4000}
                rows={3}
                value={answers?.get(question.id) ?? ""}
                disabled={disabled}
                onChange={(event) => onAnswer(question.id, event.currentTarget.value)}
              />
            )}
            {page !== undefined && onCitePage && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!result && disabled}
                onClick={() => onCitePage(question.id, page)}
              >
                {result || quiz.hintedQuestionIds?.includes(question.id)
                  ? `Review p. ${page}`
                  : `Hint: p. ${page}`}
              </Button>
            )}
          </fieldset>
        );
      })}
      {!result && (
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={disabled || !ready}>
            Submit for grading
          </Button>
        </div>
      )}
    </form>
  );
}

function Grade({
  grade,
  live = false,
}: {
  grade: NonNullable<ReturnType<typeof oralRubricGrade>>;
  live?: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2" aria-live="polite">
      <span className="text-sm font-semibold tabular-nums">
        {grade.scorePct}% · {grade.letterGrade}
      </span>
      <Badge size="sm" variant={!live && grade.passed ? "success" : "default"}>
        {live ? "So far" : grade.passed ? "Passed" : "Not passed"}
      </Badge>
    </div>
  );
}

function OralExamSheet({
  exam,
  disabled,
  speech,
  autoPlaySpeech,
  onDefense,
  onFinish,
}: {
  exam: TutorOralExam;
  disabled: boolean;
  speech?: WidgetSpeech;
  autoPlaySpeech?: boolean;
  onDefense(revision: number, answer: string): Promise<boolean>;
  onFinish(): void;
}) {
  const prompt = exam.prompt;
  const liveGrade = exam.result ? null : oralRubricGrade(exam);
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(12rem,18rem)]">
      <div className="min-w-0">
        {prompt ? (
          <TutorOralDefense
            key={prompt.revision}
            prompt={prompt}
            disabled={disabled}
            speech={speech}
            autoPlaySpeech={autoPlaySpeech}
            onSubmit={(answer) => onDefense(prompt.revision, answer)}
          />
        ) : exam.result ? (
          <div className="space-y-2">
            <h2 className="text-sm font-semibold">Areas to revisit</h2>
            {exam.result.weakestAreas.length ? (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {exam.result.weakestAreas.map((area, index) => (
                  <li key={index}>{area}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">All rubric criteria passed.</p>
            )}
          </div>
        ) : (
          <Button size="sm" disabled={disabled} onClick={onFinish}>
            Finish exam
          </Button>
        )}
      </div>
      <section
        className="min-w-0 rounded-md border border-hairline px-3.5 py-3"
        aria-label="Examiner rubric"
      >
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Examiner rubric</h2>
          {liveGrade && <Grade grade={liveGrade} live />}
        </div>
        <ol className="divide-y divide-hairline-subtle">
          {exam.rubric.map((item) => (
            <li key={item.id} className="space-y-1 py-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <p
                  className={cn(
                    "min-w-24 flex-1 text-xs",
                    item.status === "queued" && "text-muted-foreground",
                  )}
                >
                  {item.criterion}
                </p>
                <Badge size="sm" variant={item.status === "passed" ? "success" : "default"}>
                  {statusLabels[item.status]}
                </Badge>
              </div>
              {item.evidenceNote && (
                <p className="text-xs text-muted-foreground">{item.evidenceNote}</p>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

type Pending = {
  kind: TutorCheckpointKind;
  action: TutorCheckpointTurn;
  priorId?: string;
  error?: string;
};

function didApply(pending: Pending, checkpoint: TutorCheckpoint | undefined) {
  if (!checkpoint || checkpoint.kind !== pending.kind) return false;
  const action = pending.action;
  if (action._tag === "Start") return checkpoint.id !== pending.priorId;
  if (action._tag === "ReturnToChat" || action.checkpointId !== checkpoint.id) return false;
  if (action._tag === "OralDefense" && checkpoint.kind === "oral")
    return checkpoint.prompt?.revision !== action.revision;
  return Boolean(checkpoint.result);
}

/** Center only; the parent keeps the current Tutor chat and its accessory mounted/available. */
export function TutorCheckpointPanel({
  target,
  targetTitle,
  kind,
  snapshot,
  busy,
  canSend,
  onKindChange,
  onBack,
  onTurn,
  quizDraft,
  onQuizAnswer,
  onQuizHint,
  onCitePage,
  speech,
  autoPlaySpeech,
}: TutorCheckpointPanelProps) {
  const checkpoint = snapshot.find(
    (entry) => entry.kind === kind && sameCheckpointTarget(entry.target, target),
  );
  const [pending, setPending] = useState<Pending>();
  const [sending, setSending] = useState(false);
  const [failedHint, setFailedHint] = useState<string>();
  const inFlight = useRef(false);
  const disabled = !canSend || busy || sending;
  const actionPending =
    pending?.kind === kind && !didApply(pending, checkpoint) ? pending : undefined;

  async function send(action: TutorCheckpointTurn) {
    if (disabled || inFlight.current) return false;
    inFlight.current = true;
    setSending(true);
    const next = { action, kind, priorId: checkpoint?.id };
    setPending(next);
    try {
      const accepted = await onTurn(action);
      if (!accepted)
        setPending({ ...next, error: "Cake did not accept the checkpoint action. Try again." });
      return accepted;
    } catch (error) {
      setPending({ ...next, error: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }
  async function citeQuiz(quiz: TutorQuiz, questionId: string, page: number) {
    if (!onCitePage) return;
    if (quiz.result) {
      onCitePage(target, page);
      return;
    }
    // Commit hint use before revealing its source or admitting a grade.
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setFailedHint(undefined);
    try {
      if (await onQuizHint(quiz.id, questionId)) onCitePage(target, page);
      else setFailedHint(quiz.id);
    } catch {
      setFailedHint(quiz.id);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const start = () => send({ _tag: "Start", target, kind });
  const error =
    actionPending?.error ??
    (!busy && !sending && actionPending
      ? "Tutor did not update this checkpoint. Try again or return to chat to see what happened."
      : null);
  return (
    <div data-slot="tutor-checkpoint-panel" className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline-subtle px-4 py-1.5">
        <Button variant="ghost" size="sm" onClick={() => onBack(checkpoint?.id)} autoFocus>
          <ArrowLeftIcon /> Back to Tutor Chat
        </Button>
        <SegmentedControlGroup size="sm" aria-label="Checkpoint type">
          {kinds.map((value) => (
            <SegmentedControlButton
              size="sm"
              key={value}
              active={value === kind}
              onClick={() => onKindChange(value)}
            >
              {names[value]}
            </SegmentedControlButton>
          ))}
        </SegmentedControlGroup>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl space-y-4 px-5 py-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="break-words font-display text-lg font-semibold">
                {checkpoint?.title ?? names[kind]}
              </h1>
              <p className="break-words text-xs text-muted-foreground">
                {checkpoint?.sourceLabel ?? targetTitle}
                {checkpoint && ` · Pass at ${checkpoint.passThresholdPct}%`}
              </p>
            </div>
            {checkpoint?.result && <Grade grade={checkpoint.result} />}
          </div>
          {!checkpoint && (
            <Button size="sm" disabled={disabled} onClick={() => void start()}>
              {kind === "quiz" ? "Start quiz" : "Start oral exam"}
            </Button>
          )}
          {actionPending && (busy || sending) && (
            <LoadingState
              label={
                actionPending.action._tag === "Start" ? "Preparing checkpoint" : "Waiting for Tutor"
              }
            />
          )}
          {error && (
            <p
              role="alert"
              className="rounded-md border border-hairline bg-muted/65 px-3 py-2 text-sm"
            >
              {error}
            </p>
          )}
          {checkpoint && failedHint === checkpoint.id && (
            <p role="alert" className="text-sm text-destructive">
              Could not open the hint. Try again.
            </p>
          )}
          {!canSend && !busy && (
            <p role="status" className="text-xs text-muted-foreground">
              Return to chat to clear or send your draft before continuing.
            </p>
          )}
          {checkpoint?.kind === "quiz" && (
            <>
              {checkpoint.result && (
                <p className="text-sm text-muted-foreground">{checkpoint.result.summaryNotes}</p>
              )}
              <QuizSheet
                key={checkpoint.id}
                quiz={checkpoint}
                disabled={disabled}
                answers={quizDraft}
                onAnswer={(id, answer) => onQuizAnswer(checkpoint.id, id, answer)}
                onGrade={(answers) =>
                  void send({ _tag: "QuizAnswers", checkpointId: checkpoint.id, answers })
                }
                onCitePage={onCitePage && ((id, page) => void citeQuiz(checkpoint, id, page))}
              />
            </>
          )}
          {checkpoint?.kind === "oral" && (
            <OralExamSheet
              key={checkpoint.id}
              exam={checkpoint}
              disabled={disabled}
              speech={speech}
              autoPlaySpeech={autoPlaySpeech}
              onDefense={(revision, answer) =>
                send({ _tag: "OralDefense", checkpointId: checkpoint.id, revision, answer })
              }
              onFinish={() => void send({ _tag: "FinishOral", checkpointId: checkpoint.id })}
            />
          )}
          {checkpoint?.result && (
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => void start()}>
              Start a new attempt
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
