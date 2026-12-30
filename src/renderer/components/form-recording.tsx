import { useEffect, useId, useRef, useState } from "react";
import { useOptionalStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { DialogBackdrop, DialogContent, DialogFooter, DialogTitle } from "./ui/dialog";

export type FormRecording = ReturnType<typeof useFormRecording>;

/**
 * Keeps a form from reading or closing its field while words recorded in the browser app are not
 * in it yet. The field carries `owner` as `data-dictation-submission-owner`. Without a recording,
 * as always in the desktop app, `submit` and `leave` act at once.
 */
export function useFormRecording() {
  const dictation = useOptionalStore(RootStore)?.recordedDictationStore;
  const owner = useId();
  /** The submit that waits for the words. Leaving, a later submit or unmounting withdraws it. */
  const waiting = useRef<object | undefined>(undefined);
  const [leaving, setLeaving] = useState<{ run(): void }>();
  useEffect(
    () => () => {
      waiting.current = undefined;
    },
    [],
  );
  const active = () => !!dictation?.isRecordingFor(owner);
  const withdraw = () => {
    waiting.current = undefined;
  };
  const discard = () => {
    withdraw();
    if (active()) dictation?.cancel();
  };
  return {
    owner,
    /** Words are still to come, so an empty field is no reason to refuse a submit. */
    get active() {
      return active();
    },
    asking: leaving !== undefined,
    /**
     * Runs once the words are in the field, and not at all if none came: the field then says why.
     * `run` must read the text when it is called, not from the render that started it.
     */
    submit(run: () => void) {
      if (!dictation || !active()) return run();
      const submit = {};
      waiting.current = submit;
      void dictation.finishFor(owner).then((inserted) => {
        if (inserted && waiting.current === submit) run();
      });
    },
    /** Asks first if that would drop a recording. */
    leave(run: () => void) {
      if (leaving) return;
      withdraw();
      if (active()) setLeaving({ run });
      else run();
    },
    withdraw,
    discard,
    confirmation: leaving && (
      <DiscardRecordingDialog
        onKeep={() => setLeaving(undefined)}
        onDiscard={() => {
          discard();
          setLeaving(undefined);
          leaving.run();
        }}
      />
    ),
  };
}

function DiscardRecordingDialog({ onKeep, onDiscard }: { onKeep(): void; onDiscard(): void }) {
  const titleId = useId();
  const keep = useRef(onKeep);
  keep.current = onKeep;
  useEffect(() => {
    // The tap that asked can still move the focus, and Escape would then close the form below.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      keep.current();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, []);
  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby={titleId}
      className="z-[100]"
      onClose={onKeep}
    >
      <DialogContent className="max-w-sm">
        <DialogTitle id={titleId}>Discard dictation?</DialogTitle>
        <p className="mt-3 text-xs text-muted-foreground">
          What you said is not in the text yet. Keep editing to add it.
        </p>
        <DialogFooter>
          <Button size="sm" variant="outline" autoFocus onClick={onKeep}>
            Keep editing
          </Button>
          <Button size="sm" variant="destructive" onClick={onDiscard}>
            Discard
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
}
