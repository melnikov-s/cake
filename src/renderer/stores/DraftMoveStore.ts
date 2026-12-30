import { batch, snapshot, Store } from "r-state-tree";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type {
  CaptureDestination,
  CapturePreferences,
} from "../../contracts/desktop/screen-capture-data";
import type { WindowConversationSelection } from "./AppShellStore";
import type { ComposerDraftStore } from "./ComposerDraftStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";
import type { CakeChatCollectionStore } from "./CakeChatCollectionStore";
import type { NavigationStore } from "./NavigationStore";
import { ToastContext } from "./context/ToastContext";

const capture = (draft: ComposerDraftStore) => {
  // Keep implicit editor context separate so Undo restores its ownership rather
  // than turning it into an explicit attachment.
  const attachments = draft.submissionAttachments;
  return {
    state: {
      text: draft.text,
      attachments: draft.attachments.slice(),
      annotations: draft.annotationDraft.annotations.slice(),
      editorContextAttachment: draft.editorContextAttachment,
    },
    text: draft.text,
    attachments,
  };
};
type DraftCheckpoint = ReturnType<typeof capture>;
type ForwardedDraft = { text: string; attachments: readonly Attachment[] };
type DraftMoveDestination =
  | CaptureDestination
  | { kind: "new-project-session"; projectPath: string };
const restore = (draft: ComposerDraftStore, checkpoint: DraftCheckpoint) => {
  draft.restore(checkpoint.state.text, checkpoint.state.attachments);
  draft.annotationDraft.append(checkpoint.state.annotations);
  draft.setEditorContextAttachment(checkpoint.state.editorContextAttachment);
};
const unchanged = (draft: ComposerDraftStore, checkpoint: DraftCheckpoint) =>
  !draft.signal.aborted &&
  !draft.pendingImageImports &&
  JSON.stringify(capture(draft).state) === JSON.stringify(checkpoint.state);
const joinText = (left: string, right: string) => [left, right].filter(Boolean).join("\n\n");
const checkLimits = (attachments: readonly Attachment[]) => {
  const annotations = attachments
    .filter((item) => item.kind === "annotation")
    .reduce((count, item) => count + item.annotations.length, 0);
  const count =
    attachments.filter((item) => item.kind !== "annotation").length + (annotations ? 1 : 0);
  if (count > 20 || annotations > 100)
    throw new Error(
      "The combined draft exceeds the 20 attachment or 100 annotation limit. Nothing was moved.",
    );
};

/** One window's move/Undo workflow. Unsent content stays in the existing composer
 * snapshot, also for a new session that has not been sent.
 * Every destructive step follows a successful save and rechecks both live drafts.
 */
export class DraftMoveStore extends Store<{
  registry: SessionRegistryStore;
  active(): WindowConversationSelection | undefined;
  cakeChats(): CakeChatCollectionStore;
  navigation(): NavigationStore;
  routing(): Omit<CapturePreferences, "defaultDestination">;
  persist(): Promise<void>;
  /** Adds an unsent session without opening it. */
  createSession(projectPath: string): string;
  workingDirectory(sessionId: string): string | undefined;
}> {
  busy = false;

  destinations(sourceId: string) {
    const routing = this.props.routing();
    return {
      ...routing,
      cakeChats: routing.cakeChats.filter((item) => item.sessionId !== sourceId),
      projects: routing.projects.map((project) => ({
        ...project,
        ...(project.chatSessionId === sourceId ? { chatSessionId: undefined } : null),
        sessions: project.sessions.filter((item) => item.sessionId !== sourceId),
      })),
    };
  }

  private available(destination: CaptureDestination, sourceId: string) {
    const routing = this.destinations(sourceId);
    return destination.kind === "cake-chat"
      ? routing.cakeChats.some((item) => item.sessionId === destination.sessionId)
      : routing.projects.some((project) =>
          project.sessions.some((item) => item.sessionId === destination.sessionId),
        );
  }

  private load(destination: CaptureDestination) {
    if (destination.kind === "cake-chat")
      return this.props.cakeChats().registry.load(destination.sessionId).conversationSessionStore;
    const loaded = this.props.registry.findSession(destination.sessionId);
    if (loaded) return loaded.conversationSessionStore;
    const directory = this.props.workingDirectory(destination.sessionId);
    if (!directory) throw new Error("The destination session is no longer editable.");
    return this.props.registry.load(destination.sessionId, directory).conversationSessionStore;
  }

  /** The queue and window aren't a transaction. Checkpoint a manual recovery
   * copy before withdrawal. Never replay an interrupted withdrawal or send. */
  @snapshot private recovery: ForwardedDraft | undefined;

  private current(destination: CaptureDestination) {
    return destination.kind === "cake-chat"
      ? this.props.cakeChats().registry.find(destination.sessionId)?.conversationSessionStore
      : this.props.registry.peekSession(destination.sessionId)?.conversationSessionStore;
  }

  private checkTarget(
    destination: CaptureDestination,
    attachments: readonly Attachment[],
    sourceId: string,
  ) {
    if (!this.available(destination, sourceId)) throw new Error("Choose another editable session.");
    const composer = this.current(destination)?.composerStore;
    if (!composer || composer.signal.aborted)
      throw new Error("The destination session is no longer editable.");
    if (composer.editingMessage)
      throw new Error("Finish editing the destination message before moving a draft.");
    const target = composer.draftStore;
    if (target.pendingImageImports)
      throw new Error("Wait for the destination images to finish loading, then try again.");
    target.verifyPhoneCheckpoint();
    checkLimits([...target.submissionAttachments, ...attachments]);
    return target;
  }

  offerRecovery(
    reason = "Forwarding was interrupted. Check the queue and destination before restoring a copy.",
  ) {
    const content = this.recovery;
    if (!content || this.signal.aborted) return;
    ToastContext.consume(this)!.show({
      title: "Recover forwarded message",
      tone: "warning",
      coalesceKey: "recover-forward",
      message: reason + " Open an editable conversation to restore it as a draft.",
      action: {
        label: "Restore here",
        run: async () => {
          if (this.busy || this.recovery !== content) return;
          const active = this.props.active();
          if (!active || active.kind === "automation-session") return this.offerRecovery();
          try {
            const target = this.checkTarget(active, content.attachments, "");
            this.busy = true;
            await this.accept(active, target, content);
          } catch (error) {
            this.offerRecovery(error instanceof Error ? error.message : String(error));
          } finally {
            this.busy = false;
          }
        },
      },
    });
  }

  private async accept(
    destination: CaptureDestination,
    target: ComposerDraftStore,
    content: ForwardedDraft,
    sourceId = "",
  ) {
    // Leave this Store action (and any enclosing toast action) before the
    // explicit batch. Phone text is written by a reaction when that batch ends.
    await Promise.resolve();
    if (this.signal.aborted) return false;
    try {
      if (this.checkTarget(destination, content.attachments, sourceId) !== target)
        throw new Error("The destination changed.");
    } catch (error) {
      this.offerRecovery(error instanceof Error ? error.message : String(error));
      return false;
    }
    const before = capture(target);
    // One snapshot transition: a reload sees the recovery copy or the draft, never both.
    const after = batch(() => {
      target.setText(joinText(target.text, content.text));
      target.appendAttachments(content.attachments);
      this.recovery = undefined;
      return capture(target);
    });
    try {
      target.verifyPhoneCheckpoint();
    } catch {
      this.recoverPhoneDraft(target, before, after, content, before.text);
      return false;
    }
    // A shutdown snapshot can overtake this save. If retirement removes the
    // destination first, transfer ownership back before the next capture.
    const retired = () => {
      if (!this.signal.aborted) this.recovery = content;
    };
    target.signal.addEventListener("abort", retired, { once: true });
    let saved = true;
    try {
      await this.props.persist();
    } catch (error) {
      saved = false;
      if (!this.signal.aborted && !target.signal.aborted) {
        if (target.client.phoneDrafts) {
          this.recoverPhoneDraft(target, before, after, content);
          return false;
        }
        this.notify(
          `Message kept in the destination draft, but could not be saved: ${error instanceof Error ? error.message : String(error)}. Keep this window open and save the draft before closing.`,
          "warning",
        );
      }
    } finally {
      target.signal.removeEventListener("abort", retired);
    }
    if (
      !this.signal.aborted &&
      (target.signal.aborted || this.current(destination)?.composerStore.draftStore !== target)
    ) {
      this.recovery = content;
      this.offerRecovery();
      return false;
    }
    return saved;
  }

  private recoverPhoneDraft(
    target: ComposerDraftStore,
    before: DraftCheckpoint,
    after: DraftCheckpoint,
    content: ForwardedDraft,
    previousText?: string,
  ) {
    this.recovery = content;
    // A tab save may fail after the shared text was written. Only roll back
    // our own change, never later edits here or in another phone tab.
    try {
      if (unchanged(target, after)) {
        target.verifyPhoneCheckpoint(previousText);
        restore(target, before);
        this.offerRecovery("The phone draft could not be saved.");
        return;
      }
    } catch {
      // The shared record changed or is no longer readable. Leave it alone.
    }
    this.offerRecovery(
      "The phone draft could not be verified. Check the destination before restoring.",
    );
  }

  async forwardQueued(
    sourceId: string,
    content: ForwardedDraft,
    destination: CaptureDestination,
    source: AbortSignal,
    verifySource: () => void,
    withdraw: () => Promise<void>,
  ): Promise<boolean> {
    if (this.busy) return false;
    if (this.recovery) {
      this.offerRecovery();
      return false;
    }
    this.busy = true;
    try {
      if (!this.available(destination, sourceId))
        throw new Error("Choose another editable session.");
      this.load(destination);
      const target = this.checkTarget(destination, content.attachments, sourceId);
      this.recovery = content;
      try {
        await this.props.persist();
        this.signal.throwIfAborted();
        source.throwIfAborted();
        if (this.checkTarget(destination, content.attachments, sourceId) !== target)
          throw new Error("The destination changed. Nothing was moved.");
        verifySource();
      } catch (error) {
        if (!this.signal.aborted) this.recovery = undefined;
        throw error;
      }
      try {
        await withdraw();
      } catch (error) {
        // Even a domain rejection may follow a successful Pi removal when
        // writing recovery metadata fails. Only pre-dispatch failures are safe.
        this.offerRecovery();
        throw error;
      }
      const saved = await this.accept(destination, target, content, sourceId);
      if (this.signal.aborted || this.recovery) return true;
      try {
        await this.open(destination);
        if (!target.signal.aborted) target.requestFocus({ explicit: true });
        if (saved) this.notify("Open in the destination for review. Nothing was sent.", "info");
      } catch {
        this.notify(
          "Message removed from the source queue and kept in the destination draft. Open that session to review it. Nothing was sent.",
          "warning",
        );
      }
      return true;
    } finally {
      this.busy = false;
    }
  }

  private async open(destination: CaptureDestination) {
    if (destination.kind === "cake-chat") {
      await this.props.navigation().openCakeChat(destination.sessionId);
      return this.props.cakeChats().registry.find(destination.sessionId)?.conversationSessionStore;
    }
    const loaded = this.props.registry.findSession(destination.sessionId);
    if (loaded) {
      const draft = loaded.conversationSessionStore.composerStore.draftStore;
      const context = draft.editorContextAttachment;
      this.props.navigation().showLoadedProjectSession(destination.sessionId);
      // Leaving an embedded editor suspends its selection context. A move must
      // retain the destination's existing draft, including that context.
      if (context) draft.setEditorContextAttachment(context);
    } else if (!(await this.props.navigation().openSession(destination.sessionId)))
      return undefined;
    return this.props.registry.findSession(destination.sessionId)?.conversationSessionStore;
  }

  private notify(message: string, tone: "info" | "warning" | "error" = "error") {
    ToastContext.consume(this)!.show({ title: "Move draft", message, tone });
  }

  async move(sourceId: string, source: ComposerDraftStore, selection: DraftMoveDestination) {
    if (this.busy || !source.hasContent) return;
    if (source.pendingImageImports) {
      this.notify("Wait for the draft images to finish loading, then try again.");
      return;
    }
    this.busy = true;
    const from = capture(source);
    let createdSessionId: string | undefined;
    try {
      let destination: CaptureDestination;
      if (selection.kind === "new-project-session") {
        if (
          !this.props.routing().projects.some((project) => project.path === selection.projectPath)
        )
          throw new Error("The destination project is no longer available.");
        checkLimits(from.attachments);
        createdSessionId = this.props.createSession(selection.projectPath);
        destination = { kind: "project-session", sessionId: createdSessionId };
      } else {
        destination = selection;
        if (!this.available(destination, sourceId))
          throw new Error("Choose another editable session.");
      }
      // A new session opens only after its draft is saved, so a failure leaves nothing behind.
      const conversation =
        createdSessionId === undefined ? await this.open(destination) : this.load(destination);
      if (!conversation || !this.available(destination, sourceId))
        throw new Error("The destination session is no longer editable.");
      if (!unchanged(source, from))
        throw new Error("The source draft changed. Nothing was moved; try again.");
      const composer = conversation.composerStore;
      if (composer.editingMessage)
        throw new Error("Finish editing the destination message before moving a draft.");
      const target = composer.draftStore;
      if (target.pendingImageImports)
        throw new Error("Wait for the destination images to finish loading, then try again.");
      if (target === source) throw new Error("Choose another session.");
      const before = capture(target);
      source.verifyPhoneCheckpoint();
      target.verifyPhoneCheckpoint();
      // Append via the ordinary attachment owner, including annotation bundles.
      checkLimits([...before.attachments, ...from.attachments]);
      target.setText(joinText(before.text, from.text));
      target.appendAttachments(from.attachments);
      const after = capture(target);
      let written = false;
      try {
        target.verifyPhoneCheckpoint();
        written = true;
        await this.props.persist();
      } catch (error) {
        if (unchanged(target, after)) {
          source.verifyPhoneCheckpoint();
          target.verifyPhoneCheckpoint(written ? undefined : before.text);
          restore(target, before);
        }
        throw error;
      }
      if (createdSessionId !== undefined) {
        createdSessionId = undefined;
        await this.open(destination);
      }
      const destinationUnchanged = () =>
        this.available(destination, sourceId) &&
        this.current(destination)?.composerStore === composer &&
        !composer.editingMessage &&
        unchanged(target, after);
      if (!unchanged(source, from) || !destinationUnchanged()) {
        this.notify(
          "A draft changed while saving. The destination was saved and the source was kept; review both drafts.",
          "warning",
        );
        return;
      }
      source.verifyPhoneCheckpoint();
      target.verifyPhoneCheckpoint();
      source.clearForSubmit();
      const cleared = capture(source);
      let cleanupFailed = false;
      try {
        source.verifyPhoneCheckpoint();
        await this.props.persist();
      } catch {
        // Destination is durable. A failed source cleanup may leave a duplicate
        // after reload, never the only copy erased before its destination exists.
        cleanupFailed = true;
      }
      target.requestFocus({ explicit: true });
      ToastContext.consume(this)!.show({
        title: "Draft moved",
        message: cleanupFailed
          ? "Destination saved. Source cleanup could not be saved; a copy may remain after reload."
          : "Open in the destination for review. Nothing was sent.",
        tone: cleanupFailed ? "warning" : "info",
        action: {
          label: "Undo",
          run: async () => {
            if (this.busy) return;
            this.busy = true;
            try {
              // Phone writes react to text at the end of the toast action batch.
              await Promise.resolve();
              if (!unchanged(source, cleared) || !destinationUnchanged())
                throw new Error(
                  "Cannot undo because a draft changed. Both drafts were left untouched.",
                );
              // Restore and save the source FIRST. If this fails, retain destination.
              source.verifyPhoneCheckpoint();
              target.verifyPhoneCheckpoint();
              restore(source, from);
              const restored = capture(source);
              source.verifyPhoneCheckpoint();
              await this.props.persist();
              if (!unchanged(source, restored) || !destinationUnchanged())
                throw new Error(
                  "A draft changed during Undo. The source copy was restored; the destination was kept.",
                );
              source.verifyPhoneCheckpoint();
              target.verifyPhoneCheckpoint();
              restore(target, before);
              target.verifyPhoneCheckpoint();
              await this.props.persist();
              source.requestFocus({ explicit: true });
              this.notify("Draft restored. Nothing was sent.", "info");
            } catch (error) {
              this.notify(error instanceof Error ? error.message : String(error));
            } finally {
              this.busy = false;
            }
          },
        },
      });
    } catch (error) {
      if (createdSessionId !== undefined) this.props.registry.removeSession(createdSessionId);
      this.notify(error instanceof Error ? error.message : String(error));
    } finally {
      this.busy = false;
    }
  }
}
