import { useEffect, useRef, useState } from "react";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { observer, StoreProvider, useOptionalStore } from "r-state-tree/react";
import { CaptureDestinationPicker } from "./capture-destination-picker";
import { messageComments } from "../../contracts/conversations/original-input";
import { queuedMessageText, queuedPromptTitle, queuedQuotes } from "../lib/queued-prompts";
import { cn } from "../lib/utils";
import { Markdown } from "./ai-elements/markdown";
import { WidgetMessageBody } from "./widget-message";
import { useFormRecording } from "./form-recording";
import { SentAnnotation } from "./sent-annotations";
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";
import { IconButton } from "./ui/icon-button";
import { CloseIcon } from "./ui/icons";
import { PopoverContent } from "./ui/popover";
import { Textarea } from "./ui/textarea";
import { DictationStore } from "../stores/DictationStore";
import type { ChatStore, QueuedPrompt } from "../stores/ChatStore";

export const QueuedPromptPopover = observer(function QueuedPromptPopover({
  store,
  entry,
  initiallyEditing,
  onClose,
  onInteractionChange,
}: {
  store: ChatStore;
  entry: QueuedPrompt;
  initiallyEditing: boolean;
  onClose(): void;
  /** Until it is called without one, `dismiss` takes the place of closing the popover. */
  onInteractionChange(dismiss: (() => void) | undefined): void;
}) {
  const [editing, setEditing] = useState(initiallyEditing);
  const [draft, setDraft] = useState(entry.text);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const submitting = useRef(false);
  const forwardButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string>();
  const recording = useFormRecording();
  const close = () => recording.leave(onClose);
  const dismissal = useRef(close);
  dismissal.current = close;
  const interactionCallback = useRef(onInteractionChange);
  interactionCallback.current = onInteractionChange;
  useEffect(() => {
    interactionCallback.current(
      saving || forwarding
        ? () => {}
        : recording.active || recording.asking
          ? () => dismissal.current()
          : undefined,
    );
    return () => interactionCallback.current(undefined);
  }, [saving, forwarding, recording.active, recording.asking]);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const editable = entry.editable !== false && !entry.provenance && store.canEditQueuedPrompt;
  const available = store.isQueuedPromptAvailable(entry);
  const picker = store.draftMovePicker;
  const canForward = store.canForwardQueuedPrompt(entry);
  useEffect(() => {
    if (editing) {
      // Typed and dictated words continue the message instead of landing before it.
      const end = textarea.current?.value.length ?? 0;
      textarea.current?.setSelectionRange(end, end);
      textarea.current?.focus();
    } else editButton.current?.focus();
  }, [editing]);
  const dictation = useOptionalStore(DictationStore);
  const dictationOwner = recording.owner;
  /** The edited text once words still being recognized are in it; undefined if they never came. */
  const finishedDraft = async () => {
    const ticket = await dictation?.prepareSubmission(dictationOwner);
    const ready = ticket?.ready ?? true;
    dictation?.completeSubmission(ticket, ready);
    // Also refuses when the text was changed while it finished.
    if (!ready) {
      setError("Dictation didn't finish. Check the text and try again.");
      return;
    }
    return textarea.current?.value;
  };
  const finishEdit = () => {
    setEditing(false);
    setError(undefined);
  };
  const save = async () => {
    if (
      submitting.current ||
      !store.isQueuedPromptAvailable(entry) ||
      (!textarea.current?.value.trim() && !entry.attachments.length)
    )
      return;
    submitting.current = true;
    setError(undefined);
    try {
      const text = await finishedDraft();
      if (text === undefined) return;
      setSaving(true);
      if (await store.editQueuedPrompt(entry.id, text)) finishEdit();
      else setError("Couldn't save this queued message. Try again.");
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  const forward = async (destination: Parameters<ChatStore["forwardQueuedPrompt"]>[2]) => {
    if (submitting.current) return;
    submitting.current = true;
    setError(undefined);
    try {
      const text = await finishedDraft();
      if (text === undefined) return;
      setSaving(true);
      if (await store.forwardQueuedPrompt(entry, text, destination)) onClose();
      else setError("Another move is in progress. Try again.");
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  const empty = !draft.trim() && !recording.active && !entry.attachments.length;
  const text = queuedMessageText(entry);
  const quotes = queuedQuotes(entry.attachments);
  const quoteList = quotes.length > 0 && (
    <ul
      aria-label="Annotations"
      className={cn(
        "grid min-w-0 gap-3 whitespace-normal [overflow-wrap:anywhere]",
        editing && "max-h-32 shrink-0 overflow-y-auto overscroll-contain",
      )}
    >
      {quotes.map((quote, index) => (
        <SentAnnotation key={index} annotation={quote} />
      ))}
    </ul>
  );
  return (
    <PopoverContent
      side="top"
      align="start"
      initialFocusSelector={initiallyEditing ? "textarea" : undefined}
      aria-label={entry.state === "steering" ? "Steering message" : "Queued message"}
      className="flex max-h-[min(32rem,70dvh)] w-[32rem] flex-col gap-3 overflow-hidden p-3"
    >
      <div className="flex shrink-0 items-center gap-2">
        <span className={cn("min-w-0 flex-1 text-sm font-medium", !entry.source && "truncate")}>
          {entry.source ? (
            <Markdown>{`[${entry.source.sender.title.replace(/[\\`*_[\]]/g, "\\$&")}](${sessionLink(entry.source.sender.sessionId)})`}</Markdown>
          ) : entry.state === "steering" ? (
            "Steering message"
          ) : (
            "Queued message"
          )}
        </span>
        <CopyButton
          getText={async () =>
            editing
              ? draft
              : entry.text ||
                messageComments(entry.attachments)
                  .map(({ comment }) => comment)
                  .join("\n\n")
          }
          label="queued message"
        />
        {editable && (
          <Button
            ref={editButton}
            variant="ghost"
            size="sm"
            disabled={entry.pending || editing}
            onClick={() => {
              setDraft(entry.text);
              setEditing(true);
            }}
          >
            Edit
          </Button>
        )}
        <IconButton
          tooltip="Close"
          ariaLabel="Close queued message"
          disabled={saving}
          onClick={close}
        >
          <CloseIcon />
        </IconButton>
      </div>
      {editing && quoteList}
      {editing ? (
        <Textarea
          dictation
          ref={textarea}
          aria-label="Queued message text"
          data-dictation-submission-owner={dictationOwner}
          className="min-h-32 flex-1 resize-none overflow-y-auto text-sm"
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              recording.submit(() => void save());
            }
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain text-sm">
          {quoteList}
          {(text || !quoteList) && (
            <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {entry.widgetMessage ? (
                <WidgetMessageBody
                  text={entry.text}
                  message={entry.widgetMessage}
                  images={store.attachmentImages}
                  source={{ open: sourceOpen, onToggle: () => setSourceOpen(!sourceOpen) }}
                  inPopover
                />
              ) : text && entry.renderUserMessageAsMarkdown ? (
                <Markdown>{text}</Markdown>
              ) : (
                text || queuedPromptTitle(entry).label
              )}
            </div>
          )}
        </div>
      )}
      {!available && (
        <div role="status" className="text-xs text-muted-foreground">
          This message is no longer queued. Your edits are kept here for copying.
        </div>
      )}
      {forwarding && picker && (
        <StoreProvider store={picker}>
          <CaptureDestinationPicker
            disabled={saving || !available}
            ariaLabel="Forward to another session"
            anchorRef={forwardButton}
            open
            onOpenChange={setForwarding}
            onSelect={(destination) => {
              setForwarding(false);
              recording.submit(() => void forward(destination));
            }}
          />
        </StoreProvider>
      )}
      {error && (
        <div role="alert" className="text-xs text-destructive">
          {error}
        </div>
      )}
      {editing && (
        <div className="flex shrink-0 justify-end gap-2">
          {canForward && (
            <Button
              ref={forwardButton}
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={saving || !available || empty}
              onClick={() => setForwarding(true)}
            >
              Forward to another session
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => recording.leave(finishEdit)}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={saving || !available || entry.pending || empty}
            onClick={() => recording.submit(() => void save())}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      )}
      {recording.confirmation}
    </PopoverContent>
  );
});
