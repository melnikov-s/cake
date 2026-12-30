import { Store, child, createStore, observable, snapshot, untracked } from "r-state-tree";
import type {
  Annotation,
  Attachment,
  FileSuggestion,
} from "../../contracts/conversations/session-contract";
import { highestCaptureMark } from "../../contracts/desktop/capture-text";
import { describeError } from "../lib/error-details";
import { MAX_PASTED_TEXT_BYTES } from "../../contracts/conversations/task-input";
import { pastedImageAttachments } from "../lib/pasted-image-attachments";
import { AnnotationDraftStore } from "./AnnotationDraftStore";
import { ClientContext } from "./context/ClientContext";

/** Only UI reply actions supply attribution. This travels with the draft through
 * removal, snapshotting and failure recovery, never in the quote or attachment RPC. */
export type DraftAttachment = Attachment & {
  replyTodo?: { sessionId: string; id: string };
  /** The screenshot that this image is, or belongs to, by name, and its highest mark number. */
  capture?: { screenshot: string; lastMark: number };
};

export function outgoingAttachments(attachments: readonly DraftAttachment[]): Attachment[] {
  return attachments.map(({ replyTodo: _target, capture: _capture, ...attachment }) => attachment);
}

/** The first number that no mark in this draft has, in an image or in the text about it. */
export function nextCaptureMark(text: string, attachments: readonly DraftAttachment[]) {
  return (
    1 +
    Math.max(
      highestCaptureMark(text),
      ...attachments.map((attachment) => attachment.capture?.lastMark ?? 0),
    )
  );
}

export type ComposerDraftStoreProps = {
  sessionId?: string | undefined;
  projectPath?(): string | undefined;
};

/** Owns one coherent unsent composer draft, including text, context, and focus requests. */
export class ComposerDraftStore extends Store<ComposerDraftStoreProps> {
  @snapshot text = "";
  @snapshot private phoneCheckpoint = false;

  constructor(props: ComposerDraftStoreProps) {
    super(props);
    const { sessionId } = props;
    if (!sessionId) return;
    this.effect(() => {
      const storage = this.client.phoneDrafts;
      if (!storage) return;
      untracked(() => {
        try {
          // Once checkpointed, an absent key means sent or discarded, even if an older
          // presentation snapshot still contains the words.
          const saved = storage.read(sessionId);
          if (saved !== null || this.phoneCheckpoint) this.text = saved ?? "";
          else if (this.text) storage.write(sessionId, this.text);
          this.phoneCheckpoint = true;
        } catch (error) {
          this.reportError(error);
        }
      });
    });
    // Only text changes write: navigation or a stale tab closing cannot replay a draft.
    this.reaction(
      () => this.text,
      (text) => {
        try {
          this.client.phoneDrafts?.write(sessionId, text);
        } catch (error) {
          this.reportError(error);
        }
      },
    );
  }
  @snapshot readonly attachments: DraftAttachment[] = observable([]);
  @snapshot private readonly annotations: Annotation[] = observable([]);
  @snapshot editorContextAttachment: Extract<Attachment, { kind: "source" }> | undefined;
  /** Runtime-only boundary: undo must never cross submission or draft restoration. */
  inputHistoryRevision = 0;
  focusRequestRevision = 0;
  focusRequestIsExplicit = false;
  pendingImageImports = 0;
  error: string | undefined;
  errorDetails: string | undefined;

  @child
  get annotationDraft(): AnnotationDraftStore {
    return createStore(AnnotationDraftStore, {
      annotations: this.annotations,
      onLimitReached: () =>
        this.reportError(new Error("A message can include at most 100 annotations")),
    });
  }

  get client() {
    return ClientContext.consume(this)!;
  }

  get hasContent() {
    return Boolean(this.text.trim() || this.attachments.length || this.annotations.length);
  }

  /** The implicit editor context yields to an explicit attachment covering the same location. */
  private get editorContextVisible() {
    const context = this.editorContextAttachment;
    return (
      context !== undefined &&
      !this.attachments.some((attachment) => sameSourceAttachment(attachment, context))
    );
  }

  get visibleAttachments(): Attachment[] {
    const explicit = this.attachments.filter((attachment) => attachment.kind !== "annotation");
    return this.editorContextVisible ? [this.editorContextAttachment!, ...explicit] : explicit;
  }

  get submissionAttachments(): Attachment[] {
    return [
      ...this.visibleAttachments,
      ...(this.annotations.length
        ? [{ kind: "annotation" as const, annotations: this.annotations.slice() }]
        : []),
    ];
  }

  /** A phone reload prefers its text record to the tab snapshot. Never clear the
   * other draft when that record is missing, stale, or inaccessible. */
  verifyPhoneCheckpoint(previousText?: string) {
    const storage = this.client.phoneDrafts;
    const { sessionId } = this.props;
    if (!storage || !sessionId) return;
    const current = storage.read(sessionId) ?? "";
    // A failed write can leave the previous value intact. Rollback may restore
    // that value, but must not replace a third value from another tab.
    if (current !== this.text && current !== previousText)
      throw new Error("The phone draft could not be saved.");
  }

  setText(value: string) {
    this.text = value;
  }

  requestFocus({ explicit = false }: { explicit?: boolean } = {}) {
    this.focusRequestIsExplicit = explicit;
    this.focusRequestRevision += 1;
  }

  setEditorContextAttachment(attachment: Extract<Attachment, { kind: "source" }> | undefined) {
    this.editorContextAttachment = attachment;
  }

  /** Adds an explicit source attachment; annotating the same range again replaces its note. */
  addSourceAttachment(attachment: Extract<Attachment, { kind: "source" }>) {
    const existing = this.attachments.findIndex((current) =>
      sameSourceAttachment(current, attachment),
    );
    if (existing >= 0) this.attachments.splice(existing, 1, attachment);
    else this.attachments.push(attachment);
    this.requestFocus();
  }

  addPastedText(text: string) {
    // Paste already owns the input's focus and selection. A convenience focus request
    // can park it for dictation or take focus back after the user has moved elsewhere.
    this.addTextAttachment(text, `Pasted text · ${text.split("\n").length} lines`);
  }

  /** Text selected in another app, carried in by the drop-down Cake Chat. Repeating the same
   * selection does not stack duplicate chips. */
  addSelectedText(text: string, application?: string) {
    if (
      this.attachments.some((attachment) => attachment.kind === "text" && attachment.text === text)
    )
      return;
    const lines = text.split("\n").length;
    if (
      this.addTextAttachment(
        text,
        `Selected text${application ? ` from ${application}` : ""} · ${lines} ${lines === 1 ? "line" : "lines"}`,
      )
    )
      this.requestFocus();
  }

  /** Message and to-do replies share the ordinary attachment lifecycle. */
  addReplyContext(name: string, text: string, replyTodo?: DraftAttachment["replyTodo"]) {
    if (this.addTextAttachment(text, name, replyTodo)) this.requestFocus();
  }

  private addTextAttachment(text: string, name: string, replyTodo?: DraftAttachment["replyTodo"]) {
    this.clearError();
    if (
      this.attachments.length >= 20 ||
      new TextEncoder().encode(text).byteLength > MAX_PASTED_TEXT_BYTES
    ) {
      this.reportError(new Error("Pasted text exceeds the 8 MiB or 20 attachment limit"));
      return;
    }
    this.attachments.push({
      kind: "text",
      name: name.slice(0, 512),
      text,
      ...(replyTodo ? { replyTodo } : null),
    });
    return true;
  }

  async addPastedImages(files: readonly File[]) {
    this.clearError();
    this.pendingImageImports += 1;
    try {
      const attachments = await pastedImageAttachments(files, 20 - this.attachments.length);
      if (!this.signal.aborted) this.attachments.push(...attachments);
    } catch (error) {
      if (!this.signal.aborted) this.reportError(error);
    } finally {
      this.pendingImageImports -= 1;
    }
  }

  suggestFiles(prefix: string): Promise<ReadonlyArray<FileSuggestion>> {
    const projectPath = this.props.projectPath?.();
    return projectPath
      ? this.client.filesystem.suggestFiles(projectPath, prefix, { signal: this.signal })
      : Promise.resolve([]);
  }

  removeAttachment(index: number) {
    if (this.editorContextVisible) {
      if (index === 0) {
        this.editorContextAttachment = undefined;
        return;
      }
      index -= 1;
    }
    const [removed] = this.attachments.splice(index, 1);
    const screenshot = removed?.capture?.screenshot;
    // Close-ups say nothing without their screenshot.
    if (removed?.kind === "image" && removed.name === screenshot)
      for (let other = this.attachments.length - 1; other >= 0; other--)
        if (this.attachments[other]!.capture?.screenshot === screenshot)
          this.attachments.splice(other, 1);
  }

  /** Consume the draft's editor context without changing the selection in VS Code. */
  clearForSubmit() {
    this.inputHistoryRevision += 1;
    this.text = "";
    this.attachments.splice(0);
    this.annotationDraft.clear();
    this.editorContextAttachment = undefined;
  }

  clear() {
    this.clearForSubmit();
    this.editorContextAttachment = undefined;
  }

  restore(text: string, attachments: readonly Attachment[]) {
    this.inputHistoryRevision += 1;
    this.text = text;
    this.attachments.splice(0);
    this.annotationDraft.clear();
    this.editorContextAttachment = undefined;
    this.appendAttachments(attachments);
  }

  /** Below what the person already typed. */
  addText(text: string) {
    this.inputHistoryRevision += 1;
    this.text = this.text.trim() ? `${this.text.trimEnd()}\n\n${text}` : text;
  }

  restoreAfterFailure(text: string, attachments: readonly Attachment[]) {
    // Several messages can come back, also to a composer the person already types in.
    if (text) this.addText(text);
    for (const attachment of attachments) {
      if (attachment.kind === "annotation") this.annotationDraft.append(attachment.annotations);
      else if (!sameSourceAttachment(attachment, this.editorContextAttachment))
        this.attachments.push({ ...attachment });
    }
  }

  appendAttachments(attachments: readonly DraftAttachment[]) {
    for (const attachment of attachments) {
      if (attachment.kind === "annotation") this.annotationDraft.append(attachment.annotations);
      else this.attachments.push({ ...attachment });
    }
  }

  clearError() {
    this.error = undefined;
    this.errorDetails = undefined;
  }

  reportError(error: unknown) {
    const described = describeError(error);
    this.error = described.message;
    this.errorDetails = described.details;
  }
}

const sameSourceAttachment = (
  left: Attachment | undefined,
  right: Extract<Attachment, { kind: "source" }> | undefined,
) =>
  left?.kind === "source" &&
  right?.kind === "source" &&
  left.location.path === right.location.path &&
  left.document?.uri === right.document?.uri &&
  left.document?.side === right.document?.side &&
  JSON.stringify(left.document?.range) === JSON.stringify(right.document?.range) &&
  JSON.stringify(left.location.range) === JSON.stringify(right.location.range);
