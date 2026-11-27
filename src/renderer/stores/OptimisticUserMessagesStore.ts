import { widgetItemPart } from "../../utils/widget-item-parts";
import { Store, computed, observable, untracked } from "r-state-tree";
import type {
  Annotation,
  Attachment,
  UiPart,
} from "../../contracts/conversations/session-contract";
import type { TranscriptAttachmentImagesStore } from "./TranscriptAttachmentImagesStore";

interface PendingUserMessage {
  /** Also the sender's client id, which admission adopts as the stored input's turn id. */
  id: string;
  turnId?: string;
  canonicalPartCount: number;
  knownImageReferences: string[];
  expectedOccurrence: number;
  replacingEntryId?: string;
  text: string;
  attachments: Attachment[];
  parts: UiPart[];
}

export interface OptimisticQueuedUserMessage {
  id: string;
  text: string;
  attachments: Attachment[];
  renderUserMessageAsMarkdown: boolean;
  state: "queued" | "steering";
}

export interface OptimisticUserMessagesStoreProps {
  canonicalParts(): UiPart[];
  /** Receives a sent image's pixels under the saved reference that replaces it. */
  attachmentImages?(): TranscriptAttachmentImagesStore;
}

/** Owns optimistic user-message projection until the canonical transcript contains it. */
export class OptimisticUserMessagesStore extends Store<OptimisticUserMessagesStoreProps> {
  readonly pending: PendingUserMessage[] = observable([]);

  constructor(props: OptimisticUserMessagesStore["props"]) {
    super(props);
    this.effect(() => {
      const reconciled = this.pending.filter((message) => this.isReconciled(message));
      const claimed = new Set<string>();
      for (const message of reconciled) {
        untracked(() => this.handOffImages(message, claimed));
        this.remove(message.id);
      }
    });
  }

  @computed
  get parts(): UiPart[] {
    const canonical = this.props.canonicalParts();
    if (this.pending.length === 0) return canonical;
    const parts = [...canonical];
    let offset = 0;
    for (const message of this.pending) {
      // Queue cards own the whole pending submission, not just its text. Emitting
      // its attachments here would put them in the transcript before Pi consumes it.
      if (
        this.isReconciled(message) ||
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
      parts.splice(
        Math.min(message.canonicalPartCount + offset, parts.length),
        0,
        ...message.parts,
      );
      offset += message.parts.length;
    }
    return parts;
  }

  /** Queue-card projection used until the runtime publishes its authoritative queue part. */
  @computed
  get queuedMessages(): OptimisticQueuedUserMessage[] {
    return this.pending.flatMap((message) => {
      if (this.isReconciled(message)) return [];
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
          text: message.text,
          attachments: message.attachments.map((attachment) => ({ ...attachment })),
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
    deliveryState: "sending" | "steering" | "queued",
    renderUserMessageAsMarkdown: boolean,
    replacingEntryId?: string,
  ) {
    const attachmentParts = attachments.flatMap((attachment, index): UiPart[] => {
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
    const parts: UiPart[] = [
      ...(text ||
      attachmentParts.length ||
      deliveryState === "queued" ||
      deliveryState === "steering"
        ? [
            {
              id: `optimistic-user-${id}`,
              kind: "text" as const,
              role: "user" as const,
              text,
              status: "complete" as const,
              renderAs: renderUserMessageAsMarkdown ? ("markdown" as const) : undefined,
              deliveryState,
            },
          ]
        : []),
      ...attachmentParts,
    ];
    const canonical = this.props.canonicalParts();
    const replacedPartIndex = replacingEntryId
      ? canonical.findIndex(
          (part) =>
            ((part.kind === "text" && part.role === "user") || part.kind === "skill") &&
            part.entryId === replacingEntryId,
        )
      : -1;
    const earlierPendingCount = this.pending.filter(
      (message) => message.text === text && this.sameNonTextIdentity(message.parts, parts),
    ).length;
    this.pending.push({
      id,
      canonicalPartCount: canonical.length,
      knownImageReferences: attachments.some((attachment) => attachment.kind === "image")
        ? canonical.flatMap((part) =>
            part.kind === "attachment" && part.inputReference?.mimeType.startsWith("image/")
              ? [part.inputReference.id]
              : [],
          )
        : [],
      expectedOccurrence:
        this.occurrenceCount(
          text,
          parts,
          replacedPartIndex < 0 ? canonical : canonical.slice(0, replacedPartIndex),
        ) +
        earlierPendingCount +
        1,
      replacingEntryId,
      text,
      attachments: attachments.map((attachment) => ({ ...attachment })),
      parts,
    });
    return id;
  }

  remove(id: string) {
    const index = this.pending.findIndex((message) => message.id === id);
    if (index < 0) return undefined;
    const [message] = this.pending.splice(index, 1);
    return message
      ? {
          text: message.text,
          attachments: message.attachments.map((attachment) => ({ ...attachment })),
        }
      : undefined;
  }

  /** Preserve occurrence correlation when a new side chat acquires its own Store. */
  transferTo(target: OptimisticUserMessagesStore) {
    target.pending.push(...this.pending.splice(0));
  }

  clear() {
    this.pending.splice(0);
  }

  /** Cake Chat saves an image as a named vault reference without pixels. Hand the
   * sent pixels to that reference so the image stays visible across reconciliation. */
  private handOffImages(message: PendingUserMessage, claimed: Set<string>) {
    const images = this.props.attachmentImages?.();
    if (!images) return;
    const canonical = this.props.canonicalParts();
    // A cache miss is not evidence of a new reference: historic same-name
    // images may have been evicted while this message was pending.
    const known = new Set(message.knownImageReferences);
    for (const attachment of message.attachments) {
      if (attachment.kind !== "image") continue;
      const candidates = canonical.flatMap((part, index) =>
        part.kind === "attachment" &&
        !part.data &&
        part.inputReference?.name === attachment.name &&
        part.inputReference.mimeType === attachment.mimeType &&
        !known.has(part.inputReference.id) &&
        !claimed.has(part.inputReference.id)
          ? [{ index, id: part.inputReference.id }]
          : [],
      );
      const match =
        candidates.find(({ index }) => index >= message.canonicalPartCount) ?? candidates.at(-1);
      if (match) {
        claimed.add(match.id);
        if (images.image(match.id)?.status !== "ready")
          images.remember(match.id, attachment.mimeType, attachment.data);
      }
    }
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

  private isReconciled(message: PendingUserMessage) {
    const canonical = this.props.canonicalParts();
    // A queue row carries its stored input's turn id: the sender's id, or the id admission
    // returned. Text matching only remains for consumed transcript messages.
    if (
      canonical.some(
        (part) =>
          part.kind === "text" &&
          part.queuedInput?.turnId !== undefined &&
          (part.queuedInput.turnId === message.id || part.queuedInput.turnId === message.turnId),
      )
    )
      return true;
    if (
      message.replacingEntryId &&
      canonical.some(
        (part) =>
          ((part.kind === "text" && part.role === "user") || part.kind === "skill") &&
          part.entryId === message.replacingEntryId,
      )
    )
      return false;
    return (
      this.occurrenceCount(message.text, message.parts, canonical) >= message.expectedOccurrence
    );
  }

  private occurrenceCount(
    text: string,
    parts: UiPart[],
    canonical: readonly UiPart[] = this.props.canonicalParts(),
  ) {
    if (text)
      return canonical.filter(
        (part) =>
          part.kind === "text" &&
          part.role === "user" &&
          part.status === "complete" &&
          part.text === text,
      ).length;
    const annotation = parts.find(
      (part): part is Extract<UiPart, { kind: "annotation" }> => part.kind === "annotation",
    );
    if (annotation) {
      const ids = annotation.annotations.map((item: Annotation) => item.id).join("\u0000");
      return canonical.filter(
        (part) =>
          (part.kind === "annotation" &&
            part.annotations.map((item) => item.id).join("\u0000") === ids) ||
          (part.kind === "text" &&
            part.queuedInput?.text === "" &&
            part.queuedInput.attachments.some(
              (item) =>
                item.kind === "annotation" &&
                item.annotations.map((annotation) => annotation.id).join("\u0000") === ids,
            )),
      ).length;
    }
    const attachment = parts.find(
      (part): part is Extract<UiPart, { kind: "attachment" }> => part.kind === "attachment",
    );
    // Text-less sends match by image bytes or, for pasted text and files, by the
    // durable input reference Cake stores under the same name.
    return attachment
      ? canonical.filter(
          (part) =>
            (attachment.data !== undefined &&
              part.kind === "attachment" &&
              part.attachmentKind === attachment.attachmentKind &&
              part.data === attachment.data) ||
            isInputReference(part, attachment.name),
        ).length
      : 0;
  }

  private sameNonTextIdentity(left: UiPart[], right: UiPart[]) {
    if (left.some((part) => part.kind === "text" && part.text)) return true;
    const leftAnnotation = left.find(
      (part): part is Extract<UiPart, { kind: "annotation" }> => part.kind === "annotation",
    );
    const rightAnnotation = right.find(
      (part): part is Extract<UiPart, { kind: "annotation" }> => part.kind === "annotation",
    );
    if (leftAnnotation || rightAnnotation)
      return (
        leftAnnotation?.annotations.map((item) => item.id).join("\u0000") ===
        rightAnnotation?.annotations.map((item) => item.id).join("\u0000")
      );
    const leftAttachment = left.find(
      (part): part is Extract<UiPart, { kind: "attachment" }> => part.kind === "attachment",
    );
    const rightAttachment = right.find(
      (part): part is Extract<UiPart, { kind: "attachment" }> => part.kind === "attachment",
    );
    return (
      leftAttachment?.attachmentKind === rightAttachment?.attachmentKind &&
      leftAttachment?.data === rightAttachment?.data &&
      (leftAttachment?.data !== undefined || leftAttachment?.name === rightAttachment?.name)
    );
  }
}

/** Cake Chat admits images as opaque input references, so an image-only
 * message reappears canonically as a named reference, not its pixels. */
const isInputReference = (part: UiPart, name: string) =>
  (part.kind === "attachment" && part.inputReference?.name === name) ||
  (part.kind === "text" &&
    part.queuedInput?.text === "" &&
    part.queuedInput.attachments.some((item) => "name" in item && item.name === name));
