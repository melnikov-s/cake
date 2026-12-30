import { Option, Schema } from "effect";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { observer } from "r-state-tree/react";
import type { InterviewStore } from "../stores/InterviewStore";
import type { InterviewField } from "../../contracts/interviews/interview";
import { listedOptions, multipleAnswer, type InterviewFormValue } from "../lib/interview-form";
import { useFormRecording } from "./form-recording";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CheckIcon } from "@/components/ui/icons";
import { StepProgress } from "@/components/ui/step-progress";
import { cn } from "@/lib/utils";
import type { JsonValue } from "../../contracts/serialization/json-contract";

const inputClassName =
  "w-full rounded-lg border border-border/75 bg-card/45 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const radioRowClassName = cn(
  "flex min-h-9 items-center gap-2.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/65",
  "has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-inset has-[input:focus-visible]:ring-ring",
);

const answersSchema = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Array(Schema.String)]),
);

function answersRecord(value: JsonValue | undefined): Record<string, InterviewFormValue> | null {
  const parsed = Schema.decodeUnknownOption(answersSchema)(value);
  return Option.isSome(parsed) ? { ...parsed.value } : null;
}

function answerText(field: InterviewField, value: InterviewFormValue | undefined) {
  if (field.type === "checkbox") return value ? "Yes" : "No";
  if (value === undefined || value === "" || Number.isNaN(value)) return undefined;
  const label = (chosen: string) =>
    listedOptions(field)?.find((option) => option.value === chosen)?.label ?? chosen;
  if (field.multiple) {
    const { options, other } = multipleAnswer(field, value);
    return [...options.map(label), other].filter(Boolean).join(", ") || undefined;
  }
  if (field.type === "select") return label(String(value));
  return String(value);
}

function OptionLabel({ option }: { option: NonNullable<InterviewField["options"]>[number] }) {
  return (
    <span className="grid gap-0.5">
      {option.label}
      {option.description && (
        <span className="font-normal text-muted-foreground">{option.description}</span>
      )}
    </span>
  );
}

/** The session-owned interview's stepped form.
 *  Select fields render listed options as radio rows plus one deterministic
 *  freeform "Other" row (discarding a redundant listed Other option). A select that takes
 *  several options shows checkboxes and recommends none.
 *  Multi-question forms step through one question at a time with Back/Next
 *  navigation and end on a review page, the only step that submits (the
 *  progress bar can jump there early); Skip is available on every step and
 *  nothing is sent until the user submits. Once an answer
 *  has been submitted the form shows every question disabled with the
 *  submitted values so it cannot be submitted again. Prose answers, including
 *  Other, use the shared dictation field; numeric choices stay keyboard-only. */
export const InterviewForm = observer(function InterviewForm({ store }: { store: InterviewStore }) {
  const view = store.record.request.view;
  const fields = view.type === "form" ? view.fields : [];
  const { values, customRows, step, requested } = store;
  const recording = useFormRecording();
  const navigated = useRef(false);
  const stepContent = useRef<HTMLDivElement>(null);
  const otherInputs = useRef(new Map<string, HTMLTextAreaElement>());
  const group = useId();
  const answers = answersRecord(store.result?.value);
  const submitted = store.submitted;
  const disabled = submitted || store.responding;
  const shown = answers ?? values;
  const stepped = !submitted && fields.length > 1;
  const reviewing = stepped && step >= fields.length;
  const visibleFields = !stepped ? fields : reviewing ? [] : fields.slice(step, step + 1);
  const answered = (field: InterviewField) =>
    field.type === "checkbox"
      ? shown[field.id] !== undefined
      : answerText(field, shown[field.id]) !== undefined;
  const goTo = (next: number) =>
    recording.submit(() => {
      navigated.current = true;
      store.goTo(next);
    });
  useEffect(() => {
    // Keep keyboard flow on the new question, but never steal focus on mount.
    if (!navigated.current) return;
    stepContent.current
      ?.querySelector<HTMLElement>(
        "input:checked, input:not([type=radio]), textarea, [data-step-focus]",
      )
      ?.focus();
  }, [step]);
  const isCustomRow = (field: InterviewField) => {
    if (customRows.has(field.id)) return true;
    const text = String(shown[field.id] ?? "");
    return text !== "" && !listedOptions(field)?.some((option) => option.value === text);
  };
  const selectCustomRow = (field: InterviewField) => {
    store.selectCustomRow(field);
  };
  const submitAll = () => {
    if (disabled) return;
    recording.submit(() => void store.respond({ ...values }));
  };
  const advanceFromText = (event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    advance();
  };
  const advance = () => {
    if (disabled) return;
    if (stepped && !reviewing) goTo(step + 1);
    else submitAll();
  };
  // Live-request fallback can be inside the chat composer's native form. Own
  // navigation explicitly rather than nesting forms or submitting that composer.
  return (
    <div className="grid gap-3" role="form" aria-label={store.record.request.title}>
      {submitted && (
        <p className="flex items-center gap-1.5 text-sm font-medium text-foreground" role="status">
          <CheckIcon />
          Submitted
        </p>
      )}
      {stepped && (
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span aria-live="polite">
              {reviewing ? "Review answers" : `Question ${step + 1} of ${fields.length}`}
            </span>
            <span>
              {fields.filter(answered).length} of {fields.length} answered
            </span>
          </div>
          <StepProgress
            count={fields.length + 1}
            current={step}
            completed={(index) => index < fields.length && answered(fields[index]!)}
            label="Questions"
            stepLabel={(index) =>
              index === fields.length
                ? "Review answers"
                : `Question ${index + 1}: ${fields[index]!.label}`
            }
            onSelect={goTo}
          />
        </div>
      )}
      <div ref={stepContent} className="grid gap-3">
        {reviewing && (
          <dl className="grid gap-1.5" aria-label="Answers">
            {fields.map((field, index) => {
              const text = answerText(field, shown[field.id]);
              return (
                <div
                  key={field.id}
                  className="flex items-start gap-3 rounded-lg border border-border/75 bg-card/45 px-3 py-2"
                >
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
                    <dd
                      className={cn(
                        "break-words whitespace-pre-wrap text-xs",
                        text === undefined ? "italic text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {text ?? "No answer"}
                    </dd>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Edit ${field.label}`}
                    onClick={() => goTo(index)}
                  >
                    Edit
                  </Button>
                </div>
              );
            })}
          </dl>
        )}
        {visibleFields.map((field) =>
          field.type === "checkbox" ? (
            <label
              key={field.id}
              className={cn(
                radioRowClassName,
                "cursor-pointer",
                shown[field.id] ? "border-primary/50 bg-primary/10" : "border-border/75 bg-card/45",
              )}
            >
              <Input
                type="checkbox"
                className="h-auto w-auto shrink-0 rounded-none border-0 p-0 accent-primary"
                disabled={disabled}
                checked={Boolean(shown[field.id])}
                onChange={(event) => store.setValue(field.id, event.target.checked)}
                onKeyDown={advanceFromText}
              />
              {field.label}
            </label>
          ) : (
            <div key={field.id} className="grid gap-1.5">
              <label
                className={cn(
                  "font-medium",
                  stepped ? "text-xs text-foreground" : "text-xs text-muted-foreground",
                )}
                htmlFor={`${group}-${field.id}`}
              >
                {field.label}
              </label>
              {field.type === "textarea" ? (
                <Textarea
                  dictation
                  data-dictation-submission-owner={recording.owner}
                  id={`${group}-${field.id}`}
                  className={cn(inputClassName, "min-h-24 resize-y py-2")}
                  placeholder={field.placeholder}
                  disabled={disabled}
                  value={String(shown[field.id] ?? "")}
                  onChange={(event) => store.setValue(field.id, event.target.value)}
                />
              ) : field.type === "select" && field.multiple ? (
                <div aria-label={field.label} className="grid gap-1.5" role="group">
                  {listedOptions(field)?.map((option) => {
                    const checked = multipleAnswer(field, shown[field.id]).options.includes(
                      option.value,
                    );
                    return (
                      <label
                        key={option.value}
                        className={cn(
                          radioRowClassName,
                          "cursor-pointer",
                          checked
                            ? "border-primary/50 bg-primary/10"
                            : "border-border/75 bg-card/45",
                        )}
                      >
                        <Input
                          type="checkbox"
                          className="h-auto w-auto shrink-0 rounded-none border-0 p-0 accent-primary"
                          disabled={disabled}
                          checked={checked}
                          onChange={() => store.toggleOption(field, option.value)}
                          onKeyDown={advanceFromText}
                        />
                        <OptionLabel option={option} />
                      </label>
                    );
                  })}
                  <div className={cn(radioRowClassName, "border-border/75 bg-card/45")}>
                    <Textarea
                      dictation
                      data-dictation-submission-owner={recording.owner}
                      rows={1}
                      aria-label={`${field.label} other option`}
                      placeholder="Other…"
                      className="min-h-6 flex-1 resize-none border-0 bg-transparent px-0 py-0 text-xs font-normal shadow-none focus-visible:ring-0"
                      disabled={disabled}
                      value={multipleAnswer(field, shown[field.id]).other}
                      onChange={(event) => store.setMultipleOther(field, event.target.value)}
                      onKeyDown={advanceFromText}
                    />
                  </div>
                </div>
              ) : field.type === "select" ? (
                <div aria-label={field.label} className="grid gap-1.5" role="radiogroup">
                  {listedOptions(field)?.map((option) => (
                    <label
                      key={option.value}
                      className={cn(
                        radioRowClassName,
                        "cursor-pointer",
                        shown[field.id] === option.value
                          ? "border-primary/50 bg-primary/10"
                          : "border-border/75 bg-card/45",
                      )}
                    >
                      <Input
                        type="radio"
                        name={`${group}-${field.id}`}
                        className="h-auto w-auto shrink-0 rounded-none border-0 p-0 accent-primary outline-none"
                        value={option.value}
                        onKeyDown={advanceFromText}
                        disabled={disabled}
                        checked={shown[field.id] === option.value}
                        onChange={() => {
                          store.selectOption(field, option.value);
                        }}
                      />
                      <OptionLabel option={option} />
                    </label>
                  ))}
                  <div
                    className={cn(
                      radioRowClassName,
                      isCustomRow(field)
                        ? "border-primary/50 bg-primary/10"
                        : "border-border/75 bg-card/45",
                    )}
                  >
                    <Input
                      type="radio"
                      name={`${group}-${field.id}`}
                      className="h-auto w-auto shrink-0 rounded-none border-0 p-0 accent-primary outline-none"
                      aria-label="Other"
                      onKeyDown={advanceFromText}
                      disabled={disabled}
                      checked={isCustomRow(field)}
                      onChange={() => {
                        selectCustomRow(field);
                        otherInputs.current.get(field.id)?.focus();
                      }}
                    />
                    <Textarea
                      dictation
                      data-dictation-submission-owner={recording.owner}
                      rows={1}
                      aria-label={`${field.label} other option`}
                      placeholder="Other…"
                      className="min-h-6 flex-1 resize-none border-0 bg-transparent px-0 py-0 text-xs font-normal shadow-none focus-visible:ring-0"
                      disabled={disabled}
                      value={isCustomRow(field) ? String(shown[field.id] ?? "") : ""}
                      onFocus={() => selectCustomRow(field)}
                      onChange={(event) => {
                        selectCustomRow(field);
                        const value = event.target.value;
                        store.setValue(field.id, value);
                      }}
                      onKeyDown={advanceFromText}
                      ref={(element) => {
                        if (element) otherInputs.current.set(field.id, element);
                        else otherInputs.current.delete(field.id);
                      }}
                    />
                  </div>
                </div>
              ) : field.type === "text" ? (
                <Textarea
                  dictation
                  data-dictation-submission-owner={recording.owner}
                  rows={1}
                  id={`${group}-${field.id}`}
                  className={cn(inputClassName, "min-h-9 resize-none px-2.5")}
                  placeholder={field.placeholder}
                  disabled={disabled}
                  value={String(shown[field.id] ?? "")}
                  onChange={(event) => store.setValue(field.id, event.target.value)}
                  onKeyDown={advanceFromText}
                />
              ) : (
                <Input
                  id={`${group}-${field.id}`}
                  type="number"
                  className={cn(inputClassName, "h-9 px-2.5")}
                  placeholder={field.placeholder}
                  disabled={disabled}
                  value={String(shown[field.id] ?? "")}
                  onChange={(event) => store.setValue(field.id, event.target.valueAsNumber)}
                  onKeyDown={advanceFromText}
                />
              )}
            </div>
          ),
        )}
        {!submitted && (
          <div
            className={cn("flex items-center gap-2", stepped ? "justify-between" : "justify-end")}
          >
            {stepped && (
              <Button
                size="sm"
                variant="outline"
                disabled={step === 0}
                onClick={() => goTo(step - 1)}
              >
                Back
              </Button>
            )}
            <div className="flex gap-2">
              {requested && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={store.responding}
                  onClick={() => recording.leave(() => void store.respond(undefined, true))}
                >
                  Skip
                </Button>
              )}
              <Button size="sm" onClick={advance} disabled={store.responding} data-step-focus>
                {!stepped || reviewing ? "Submit" : step === fields.length - 1 ? "Review" : "Next"}
              </Button>
            </div>
          </div>
        )}
      </div>
      {recording.confirmation}
    </div>
  );
});
