import { useEffect, useRef } from "react";
import { observer } from "r-state-tree/react";
import { captureTime } from "../../contracts/desktop/capture-text";
import { cn } from "../lib/utils";
import {
  afterWord,
  beforeWord,
  type NarrationItem,
  type NarrationLine,
} from "../screen-capture/capture-narration";
import type { ScreenCaptureOverlayStore } from "../stores/ScreenCaptureOverlayStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { IconButton } from "./ui/icon-button";
import { CloseIcon, MicrophoneIcon, TrashIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";

const chip =
  "mx-0.5 inline-grid h-5 min-w-5 place-items-center rounded-full border border-border bg-card px-1 align-baseline text-xs font-semibold tabular-nums text-foreground shadow-2xs outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/25";

/** Every place in the words where a mark can stand, in order, as moments of the recording. */
const places = (lines: readonly NarrationLine[]) =>
  lines.flatMap(({ items }) => {
    const words = items.flatMap((item) => (item.kind === "word" ? [item.word] : []));
    return words[0] ? [beforeWord(words[0]), ...words.map(afterWord)] : [];
  });

/** What was said, with each mark beside its words, before anything reaches the message. */
export const CaptureReview = observer(function CaptureReview({
  store,
  canAttach,
}: {
  store: ScreenCaptureOverlayStore;
  canAttach: boolean;
}) {
  const { recording, narration, selectedMark } = store;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selectedMark === undefined) return;
    const selected = panel.current?.querySelector<HTMLElement>(`[data-mark="${selectedMark}"]`);
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView?.({ block: "nearest" });
  }, [selectedMark, narration]);
  const waiting = recording.recognizing || store.finishing;
  const disabled = store.busy || store.cancelled;
  const step = (direction: -1 | 1) => {
    const stops = places(narration);
    const mark = store.marks.find(({ number }) => number === selectedMark);
    if (!mark?.drawn) return;
    const at = mark.spokenAt ?? mark.drawn.start;
    const next =
      direction > 0 ? stops.find((stop) => stop > at) : stops.findLast((stop) => stop < at);
    if (next !== undefined) store.moveSelectedMark(next);
  };
  const notes = store.marks.filter((mark) => !mark.drawn);
  return (
    <section
      ref={panel}
      aria-label="Spoken notes"
      aria-busy={waiting}
      className="flex h-full w-full min-h-0 flex-col border-l border-border/75 bg-background text-sm"
      onKeyDown={(event) => {
        // Enter presses the focused button here. Elsewhere it attaches the screenshot.
        if (event.key === "Enter") event.stopPropagation();
        if (selectedMark === undefined) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          step(event.key === "ArrowLeft" ? -1 : 1);
        } else if (event.key === "Backspace" || event.key === "Delete") {
          event.preventDefault();
          store.deleteMark(selectedMark);
        }
      }}
    >
      <div
        className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border/65 px-4"
        role="status"
      >
        {waiting ? (
          <>
            <LoadingSpinner label="Recognizing" />
            <span className="text-muted-foreground">Finishing the last words…</span>
          </>
        ) : selectedMark !== undefined ? (
          <>
            <span className="min-w-0 flex-1">Click the words for mark {selectedMark}</span>
            <IconButton
              tooltip="Delete mark"
              disabled={disabled}
              onClick={() => store.deleteMark(selectedMark)}
            >
              <TrashIcon />
            </IconButton>
            <IconButton tooltip="Done" onClick={() => store.selectMark(undefined)}>
              <CloseIcon />
            </IconButton>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 font-medium">
              {store.marks.length === 1 ? "1 mark" : `${store.marks.length} marks`},{" "}
              {captureTime(recording.elapsedMs)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => store.startRecording()}
            >
              <MicrophoneIcon />
              Record more
            </Button>
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {recording.error && (
          <Callout variant="warning" className="mb-3">
            {recording.error}
          </Callout>
        )}
        {recording.recognitionError !== undefined && (
          <Callout variant="error" role="alert" className="mb-3">
            <p className="font-medium">Some words are missing</p>
            <p>{recording.recognitionError}</p>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={disabled}
              onClick={() => recording.retry()}
            >
              Try again
            </Button>
          </Callout>
        )}
        {recording.untimed && <p className="mb-3 whitespace-pre-wrap">{recording.untimed}</p>}
        {!waiting && !recording.hasSpeech && recording.recognitionError === undefined && (
          <p className="mb-3 text-muted-foreground">No speech was heard.</p>
        )}
        <ol className="flex flex-col gap-3">
          {narration.map((line, index) => (
            <li key={index} className="grid grid-cols-[2.5rem_minmax(0,1fr)] leading-6">
              <span className="text-xs leading-6 tabular-nums text-muted-foreground">
                {captureTime(line.at)}
              </span>
              <p>
                {line.items.map((item, position) => (
                  <NarrationPiece
                    key={item.kind === "mark" ? `mark-${item.mark.number}` : `word-${item.index}`}
                    item={item}
                    first={!line.items.slice(0, position).some(({ kind }) => kind === "word")}
                    selected={selectedMark}
                    disabled={disabled}
                    store={store}
                  />
                ))}
              </p>
            </li>
          ))}
          {notes.map((mark) => (
            <li key={mark.number} className="grid grid-cols-[2.5rem_minmax(0,1fr)] leading-6">
              <span>
                <span className={chip}>{mark.number}</span>
              </span>
              <p className={cn("whitespace-pre-wrap", !mark.label && "text-muted-foreground")}>
                {mark.label || "No text"}
              </p>
            </li>
          ))}
        </ol>
      </div>
      {store.confirmingDiscard ? (
        <div
          role="alertdialog"
          aria-label="Discard this recording?"
          className="flex shrink-0 items-center gap-2 border-t border-border/65 p-3"
        >
          <span className="min-w-0 flex-1 font-medium">Discard this recording?</span>
          <Button variant="outline" onClick={() => (store.confirmingDiscard = false)}>
            Keep
          </Button>
          <Button variant="destructive" autoFocus onClick={() => void store.cancel()}>
            Discard
          </Button>
        </div>
      ) : (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border/65 p-3">
          <Button
            variant="outline"
            disabled={disabled || !canAttach || store.finishing}
            onClick={() => void store.capture(undefined, false, true)}
          >
            Attach &amp; next
          </Button>
          <Button
            disabled={disabled || !canAttach || store.finishing}
            onClick={() => void store.capture()}
          >
            Attach
          </Button>
        </div>
      )}
    </section>
  );
});

function NarrationPiece({
  item,
  first,
  selected,
  disabled,
  store,
}: {
  item: NarrationItem;
  /** No word stands before it on its line. */
  first: boolean;
  selected: number | undefined;
  disabled: boolean;
  store: ScreenCaptureOverlayStore;
}) {
  if (item.kind === "mark") {
    const { number } = item.mark;
    return (
      <>
        <button
          type="button"
          data-mark={number}
          aria-label={`Mark ${number}`}
          aria-pressed={selected === number}
          disabled={disabled}
          className={cn(
            chip,
            selected === number &&
              "border-primary bg-primary text-primary-foreground hover:bg-primary",
          )}
          onClick={() => store.selectMark(number)}
        >
          {number}
        </button>{" "}
      </>
    );
  }
  const { word } = item;
  if (selected === undefined) return <>{word.text} </>;
  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Move mark ${selected} to “${word.text}”`}
        disabled={disabled}
        className="cursor-pointer rounded-sm hover:bg-accent/20"
        onClick={(event) => {
          // The left half of a line's first word is the only place in front of it.
          const box = event.currentTarget.getBoundingClientRect();
          const before = first && event.clientX > 0 && event.clientX < box.left + box.width / 2;
          store.moveSelectedMark(before ? beforeWord(word) : afterWord(word));
        }}
      >
        {word.text}
      </button>{" "}
    </>
  );
}
