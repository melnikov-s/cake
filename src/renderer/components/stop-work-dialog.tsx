import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "./ui/button";
import {
  DialogBackdrop,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

/** Asks before something ends work that is running. */
export function StopWorkDialog({
  title,
  children,
  keep,
  stop,
  stopping = false,
  onKeep,
  onStop,
}: {
  title: string;
  children: ReactNode;
  /** What the two answers are called. */
  keep: string;
  stop: string;
  stopping?: boolean;
  onKeep(): void;
  onStop(): void;
}) {
  const id = useId();
  const keepButton = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() => document.activeElement);
  // The safe answer has focus, so a held or repeated key cannot stop anyone's work.
  useEffect(() => {
    keepButton.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-work`}
      onClose={onKeep}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onKeep();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle id={`${id}-title`}>{title}</DialogTitle>
        </DialogHeader>
        <div id={`${id}-work`} className="mt-3 grid gap-2 text-sm [overflow-wrap:anywhere]">
          {children}
        </div>
        <DialogFooter>
          <Button ref={keepButton} variant="outline" size="sm" onClick={onKeep}>
            {keep}
          </Button>
          <Button variant="destructive" size="sm" disabled={stopping} onClick={onStop}>
            {stop}
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
}
