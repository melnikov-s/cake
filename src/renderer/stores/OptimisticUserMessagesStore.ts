import { widgetItemPart } from "../../utils/widget-item-parts";
import { Store, batch, computed, observable } from "r-state-tree";
import type { Attachment, UiPart } from "../../contracts/conversations/session-contract";
import type { MessageSubject } from "./ConversationDeliveryStore";
import { restoreOriginal, type OriginalInput } from "../../contracts/conversations/original-input";

interface PendingUserMessage {
  /** Also the sender's client id, which admission adopts as the stored input's turn id. */
  id: string;
  turnId?: string;
  canonicalPartCount: number;
  /** The transcript's rows when it was sent, which it stays below. */
  above: ReadonlySet<string>;
  /** Rows without a turn ID that belong to other messages. */
  otherRows: ReadonlySet<string>;
  preparation?: "waiting" | "processing";
  skipPausedQueue?: boolean;
  replacingEntryId?: string;
  text: string;
  attachments: Attachment[];
  original?: OriginalInput;
  parts: UiPart[];
}

export interface OptimisticQueuedUserMessage {
  id: string;
  turnId: string;
  processing?: boolean;
  unsent?: UnsentState;
  skipPausedQueue?: boolean;
  text: string;
  attachments: Attachment[];
  original?: OriginalInput;
  renderUserMessageAsMarkdown: boolean;
  state: "queued" | "steering";
}

/** Why a sent message is still on this device. */
type UnsentState = "waiting" | "taking-back";

export interface OptimisticUserMessagesStoreProps {
  unsentState?(id: string): UnsentState | undefined;
  canonicalParts(): UiPart[];
  /** The agent is done with this input, whether or not the transcript shows it. */
  isTurnSettled(turnId: string): boolean;
}

/** As the saved message will have it. */
function subjectLabel({ selectedTodoId, open }: MessageSubject = {}) {
  if (open?.kind === "topic")
    return { taskTodoId: null, topic: { id: open.id, title: open.title } };
  const taskTodoId = open ? open.id : selectedTodoId;
  return taskTodoId === undefined ? null : { taskTodoId };
}

/** Shows each sent message until its turn ID is in the transcript or queue, or its turn settles. */
export class OptimisticUserMessagesStore extends Store<OptimisticUserMessagesStoreProps> {
  readonly pending: PendingUserMessage[] = observable([]);

  constructor(props: OptimisticUserMessagesStore["props"]) {
    super(props);
    this.effect(() => {
      const reconciled = this.reconciled;
      if (reconciled.size === 0) return;
      // The saved row's opaque vault ID cannot be verified by optimistic text,
      // filename, or order. Render its pixels only after the authorized read.
      const taken = [...reconciled.values()].filter((row) => row !== undefined);
      batch(() =>
        this.pending.splice(
          0,
          this.pending.length,
          ...this.pending
            .filter((message) => !reconciled.has(message.id))
            .map((message) =>
              taken.length
                ? { ...message, otherRows: new Set([...message.otherRows, ...taken]) }
                : message,
            ),
        ),
      );
    });
  }

  @computed
  get parts(): UiPart[] {
    const canonical = this.props.canonicalParts();
    if (this.pending.length === 0) return canonical;
    const parts = [...canonical];
    let offset = 0;
    let position = 0;
    for (const pending of this.pending) {
      const unsent = this.props.unsentState?.(pending.id);
      const message = unsent
        ? {
            ...pending,
            parts: pending.parts.map((part) =>
              part.kind === "text" && part.deliveryState === "sending"
                ? { ...part, deliveryState: unsent }
                : part,
            ),
          }
        : pending;
      // Queue cards own the whole pending submission, not just its text. Emitting
      // its attachments here would put them in the transcript before Pi consumes it.
      if (
        this.reconciled.has(message.id) ||
        message.parts.some(
          (part) =>
            part.kind === "text" &&
            (part.deliveryState === "queued" || part.deliveryState === "steering"),
        )
      )
        continue;
      const replacementRange = message.replacingEntryId
        ? this.replacementRange(parts, message.replacingEntryId)
        : undefined;
      if (replacementRange) {
        parts.splice(
          replacementRange.start,
          replacementRange.end - replacementRange.start,
          ...message.parts,
        );
        offset += message.parts.length - (replacementRange.end - replacementRange.start);
        continue;
      }
      position = Math.max(position, this.position(message, canonical));
      parts.splice(Math.min(position + offset, parts.length), 0, ...message.parts);
      offset += message.parts.length;
    }
    return parts;
  }

  /** Queue-card projection used until the runtime publishes its authoritative queue part. */
  @computed
  get queuedMessages(): OptimisticQueuedUserMessage[] {
    return this.pending.flatMap((message) => {
      if (this.reconciled.has(message.id)) return [];
      const textPart = message.parts.find(
        (part): part is Extract<UiPart, { kind: "text" }> => part.kind === "text",
      );
      if (
        !textPart ||
        (textPart.deliveryState !== "queued" && textPart.deliveryState !== "steering")
      )
        return [];
      return [
        {
          id: message.id,
          turnId: message.id,
          processing: message.preparation === "processing",
          unsent: this.props.unsentState?.(message.id),
          skipPausedQueue: message.skipPausedQueue,
          text: message.text,
          attachments: message.attachments.map((attachment) => ({ ...attachment })),
          ...(message.original ? { original: message.original } : null),
          renderUserMessageAsMarkdown: textPart.renderAs === "markdown",
          state: textPart.deliveryState,
        },
      ];
    });
  }

  add(
    id: string,
    text: string,
    attachments: Attachment[],
    deliveryState: NonNullable<Extract<UiPart, { kind: "text" }>["deliveryState"]>,
    renderUserMessageAsMarkdown: boolean,
    replacingEntryId?: string,
    options?: Pick<PendingUserMessage, "preparation" | "skipPausedQueue">,
    subject?: MessageSubject,
  ) {
    const attached = attachmentParts(id, attachments);
    const parts: UiPart[] = [
      ...(text || attached.length || deliveryState === "queued" || deliveryState === "steering"
        ? [
            {
              id: `optimistic-user-${id}`,
              kind: "text" as const,
              role: "user" as const,
              text,
              status: "complete" as const,
              renderAs: renderUserMessageAsMarkdown ? ("markdown" as const) : undefined,
              deliveryState,
              ...subjectLabel(subject),
            },
          ]
        : []),
      ...attached,
    ];
    const canonical = this.props.canonicalParts();
    this.pending.push({
      id,
      canonicalPartCount: canonical.length,
      above: new Set(canonical.flatMap((part) => (movesDown(part) ? [] : rowIds(part)))),
      otherRows: new Set(this.anonymousRows.map((row) => row.key)),
      replacingEntryId,
      ...options,
      text,
      attachments: attachments.map((attachment) => ({ ...attachment })),
      parts,
    });
    return id;
  }

  /** Reconcile the existing preview before sending its final text to the runtime. */
  finalize(
    id: string,
    { text, attachments, original }: Pick<PendingUserMessage, "text" | "attachments" | "original">,
    deliveryState: "sending" | "steering" | "queued",
  ) {
    const index = this.pending.findIndex((message) => message.id === id);
    const message = this.pending[index];
    if (!message) return;
    const parts = [
      ...message.parts.flatMap((part) =>
        part.kind === "text"
          ? [{ ...part, text, deliveryState, ...(original ? { original } : null) }]
          : [],
      ),
      ...attachmentParts(id, attachments),
    ];
    this.pending.splice(index, 1, {
      ...message,
      preparation: undefined,
      text,
      attachments,
      ...(original ? { original } : null),
      parts,
      otherRows: new Set(this.anonymousRows.map((row) => row.key)),
    });
  }

  /** Returns what the person said. */
  remove(id: string) {
    const index = this.pending.findIndex((message) => message.id === id);
    if (index < 0) return undefined;
    const [message] = this.pending.splice(index, 1);
    return message && restoreOriginal(message);
  }

  /** A new side chat takes over its first message once it has its own Store. */
  transferTo(target: OptimisticUserMessagesStore) {
    target.pending.push(...this.pending.splice(0));
  }

  clear() {
    this.pending.splice(0);
  }

  private replacementRange(parts: readonly UiPart[], entryId: string) {
    const start = parts.findIndex(
      (part) =>
        ((part.kind === "text" && part.role === "user") || part.kind === "skill") &&
        part.entryId === entryId,
    );
    if (start < 0) return undefined;
    let end = start + 1;
    while (end < parts.length) {
      const part = parts[end]!;
      if (
        (((part.kind === "text" && part.role === "user") || part.kind === "skill") &&
          part.entryId === entryId) ||
        part.kind === "attachment" ||
        part.kind === "annotation"
      ) {
        end += 1;
        continue;
      }
      break;
    }
    return { start, end };
  }

  /** Records the turn id admission returned; the sender's id is normally that same id. */
  confirm(id: string, turnId: string) {
    const index = this.pending.findIndex((candidate) => candidate.id === id);
    const message = this.pending[index];
    if (message && message.turnId !== turnId) this.pending.splice(index, 1, { ...message, turnId });
  }

  /** The messages that no longer need their own row, with the anonymous row each one matched. */
  @computed
  private get reconciled(): ReadonlyMap<string, string | undefined> {
    const reconciled = new Map<string, string | undefined>();
    if (this.pending.length === 0) return reconciled;
    const canonical = this.props.canonicalParts();
    const shown = new Set(
      canonical.flatMap((part) =>
        part.kind === "text" && part.role === "user"
          ? [part.turnId, part.queuedInput?.turnId].filter((id) => id !== undefined)
          : [],
      ),
    );
    const taken = new Set<string>();
    for (const message of this.pending) {
      if (message.preparation) continue;
      const ids = message.turnId ? [message.id, message.turnId] : [message.id];
      if (ids.some((id) => shown.has(id) || this.props.isTurnSettled(id))) {
        reconciled.set(message.id, undefined);
        continue;
      }
      if (
        message.replacingEntryId &&
        canonical.some(
          (part) =>
            ((part.kind === "text" && part.role === "user") || part.kind === "skill") &&
            part.entryId === message.replacingEntryId,
        )
      )
        continue;
      const row = this.anonymousRows.find(
        ({ key, text }) => text === message.text && !message.otherRows.has(key) && !taken.has(key),
      );
      if (!row) continue;
      taken.add(row.key);
      reconciled.set(message.id, row.key);
    }
    return reconciled;
  }

  /** User rows that say nothing about their input: edits, and integrations that omit `turnId`. */
  @computed
  private get anonymousRows() {
    return this.props.canonicalParts().flatMap((part) =>
      part.kind === "text" &&
      part.role === "user" &&
      part.status === "complete" &&
      part.turnId === undefined &&
      part.queuedInput?.turnId === undefined &&
      // Someone else can send the same words.
      part.sender?.isCurrentUser !== false
        ? [{ key: part.renderKey ?? part.entryId ?? part.id, text: part.text }]
        : [],
    );
  }

  /** Below what was there when it was sent, even after a new session replaced the loaded rows. */
  private position(message: PendingUserMessage, canonical: readonly UiPart[]) {
    const last = canonical.findLastIndex((part) =>
      rowIds(part).some((id) => message.above.has(id)),
    );
    return last < 0 ? message.canonicalPartCount : last + 1;
  }
}

const attachmentParts = (id: string, attachments: readonly Attachment[]): UiPart[] => {
  return attachments.flatMap((attachment, index): UiPart[] => {
    if (attachment.kind === "text" || attachment.kind === "input" || attachment.kind === "file")
      return [
        {
          id: `optimistic-user-${id}-attachment-${index}`,
          kind: "attachment",
          name: attachment.name,
          mediaType: attachment.kind === "input" ? attachment.mimeType : "text/plain",
          attachmentKind: "file",
        },
      ];
    if (attachment.kind === "image")
      return [
        {
          id: `optimistic-user-${id}-attachment-${index}`,
          kind: "attachment",
          name: attachment.name,
          mediaType: attachment.mimeType,
          attachmentKind: "image",
          data: attachment.data,
        },
      ];
    if (attachment.kind === "source")
      return [
        {
          id: `optimistic-user-${id}-attachment-${index}`,
          kind: "attachment",
          name: attachment.name,
          mediaType: "text/plain",
          attachmentKind: "source",
          location: attachment.location,
          selectedText: attachment.selectedText,
          comment: attachment.comment,
        },
      ];
    if (attachment.kind === "browser")
      return [
        {
          id: `optimistic-user-${id}-attachment-${index}`,
          kind: "attachment",
          name: attachment.name,
          mediaType: "text/html",
          attachmentKind: "browser",
          url: attachment.url,
          tagName: attachment.tagName,
          selector: attachment.selector,
          outerHTML: attachment.outerHTML,
          browserText: attachment.text,
        },
      ];
    if (attachment.kind === "widget-item")
      return [widgetItemPart(`optimistic-user-${id}-attachment-${index}`, attachment)];
    if (attachment.kind === "annotation")
      return [
        {
          id: `optimistic-user-${id}-annotation-${index}`,
          kind: "annotation",
          annotations: attachment.annotations,
        },
      ];
    return [];
  });
};

/** A live row and its saved one can share only some of these. */
const rowIds = (part: UiPart) =>
  part.kind === "text" || part.kind === "skill"
    ? [part.id, part.entryId, part.renderKey].filter((id) => id !== undefined)
    : [part.id];

/** Queued messages and notices stay at the end, below what the agent does next. */
const movesDown = (part: UiPart) =>
  part.kind === "notice" || (part.kind === "text" && part.queuedInput !== undefined);
