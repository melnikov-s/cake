import { batch, computed, observable, Store, untracked } from "r-state-tree";
import type { ArtifactStableRef } from "../../contracts/artifacts/artifact-lineage";
import type { ConversationFileType } from "../../contracts/conversations/conversation-data";
import type { UiPart } from "../../contracts/conversations/session-contract";
import {
  artifactFileType,
  conversationFiles,
  type ConversationFile,
} from "../lib/conversation-files";
import type { ConversationHistoryStore } from "./ConversationHistoryStore";
import type { InlineArtifactPreviewStore } from "./InlineArtifactPreviewStore";

export type FileDirection = "previous" | "next";
const directions: readonly FileDirection[] = ["previous", "next"];

/** The file that the user opened in full screen. */
export interface OpenedFile {
  readonly id: string;
  readonly key: string;
  readonly type: ConversationFileType;
  /** Only these messages, for a view that shows a selection of the chat. */
  readonly parts?: () => readonly UiPart[];
  readonly artifacts?: Pick<InlineArtifactPreviewStore, "shownRevision" | "read">;
}

type Search =
  | { readonly kind: "found"; readonly file: ConversationFile }
  | { readonly kind: "read-artifact"; readonly reference: ArtifactStableRef }
  | { readonly kind: "read-messages"; readonly cursor: string }
  | { readonly kind: "end" };

/**
 * Goes through the files of a conversation that have the type of the opened one. The list is
 * derived from the messages. Where the loaded ones end, it reads only as far as the next file.
 */
export class FileViewerStore extends Store<{
  opened: OpenedFile;
  parts(): readonly UiPart[];
  cursors: { readonly [direction in FileDirection]?: string };
  read?: ConversationHistoryStore["readFiles"];
}> {
  private currentKey: string;
  /** The file to show, unless it is the opened one. */
  shown: ConversationFile | undefined;
  /** Once true, the full-screen view stays as it is and only its file changes. */
  moved = false;
  /** The user asked for it before it was found. */
  private wanted: FileDirection | undefined;
  private readonly found = observable<Record<FileDirection, readonly UiPart[]>>({
    previous: [],
    next: [],
  });
  private readonly cursors: { [direction in FileDirection]?: string };
  private readonly readCursors = observable(new Set<string>());
  private readonly unreadable = observable(new Set<ArtifactStableRef>());
  private readonly reading = observable<Partial<Record<FileDirection, boolean>>>({});
  private readonly failed = observable<Partial<Record<FileDirection, boolean>>>({});

  constructor(props: FileViewerStore["props"]) {
    super(props);
    this.currentKey = props.opened.key;
    this.cursors = observable({ ...props.cursors });
    this.effect(() => {
      for (const direction of directions) {
        const search = this.search[direction];
        if (search.kind === "end" && this.wanted === direction) this.wanted = undefined;
        if (search.kind === "found" && this.wanted === direction)
          untracked(() => this.show(search.file));
        if (
          (search.kind === "read-artifact" || search.kind === "read-messages") &&
          !this.reading[direction] &&
          !this.failed[direction]
        )
          untracked(() => void this.read(direction, search));
      }
    });
  }

  get type() {
    return this.props.opened.type;
  }

  @computed
  private get files(): readonly ConversationFile[] {
    const shown = (this.props.opened.parts ?? this.props.parts)();
    const ids = new Set(shown.map((part) => part.id));
    const unseen = (parts: readonly UiPart[]) =>
      parts.filter((part) => !ids.has(part.id) && ids.add(part.id));
    return conversationFiles([
      ...unseen(this.found.previous),
      ...shown,
      ...unseen(this.found.next),
    ]);
  }

  /** Null for anything but a file, undefined for an artifact that must be read to know. */
  private typeOf({ key, type, source }: ConversationFile): ConversationFileType | null | undefined {
    if (key === this.props.opened.key) return this.type;
    if (source.kind !== "artifact") return type ?? null;
    const { artifacts } = this.props.opened;
    if (!artifacts || this.unreadable.has(source.reference)) return null;
    const revision = artifacts.shownRevision(source.reference);
    if (!revision) return undefined;
    if (revision.record) return artifactFileType(revision.record.artifact) ?? null;
    const mayMatch =
      revision.kind === "file" ||
      revision.kind === "media" ||
      (revision.kind === "markdown" && this.type === "document");
    return mayMatch ? undefined : null;
  }

  @computed
  private get search() {
    const index = this.files.findIndex(({ key }) => key === this.currentKey);
    const look = (direction: FileDirection): Search => {
      if (index < 0) return { kind: "end" };
      const step = direction === "next" ? 1 : -1;
      for (let at = index + step; at >= 0 && at < this.files.length; at += step) {
        const file = this.files[at]!;
        const type = this.typeOf(file);
        if (type === this.type) return { kind: "found", file };
        if (type === undefined && file.source.kind === "artifact")
          return { kind: "read-artifact", reference: file.source.reference };
      }
      const cursor = this.cursors[direction];
      return cursor === undefined ? { kind: "end" } : { kind: "read-messages", cursor };
    };
    return { previous: look("previous"), next: look("next") };
  }

  /** False while there is nowhere to go, so a single file gets no controls. */
  get navigable() {
    return (
      this.shown !== undefined ||
      directions.some((direction) => this.search[direction].kind === "found")
    );
  }

  can(direction: FileDirection) {
    return this.search[direction].kind !== "end";
  }

  /** Known when nothing is left to read. */
  @computed
  get position(): { readonly number: number; readonly total: number } | undefined {
    if (directions.some((direction) => this.cursors[direction] !== undefined)) return undefined;
    const types = this.files.map((file) => this.typeOf(file));
    if (types.includes(undefined)) return undefined;
    const same = this.files.filter((_, index) => types[index] === this.type);
    const index = same.findIndex(({ key }) => key === this.currentKey);
    return index < 0 ? undefined : { number: index + 1, total: same.length };
  }

  go(direction: FileDirection) {
    const search = this.search[direction];
    if (search.kind === "found") this.show(search.file);
    else if (search.kind !== "end") {
      // Also tries again what could not be read.
      this.wanted = direction;
      this.failed[direction] = false;
    }
  }

  private show(file: ConversationFile) {
    batch(() => {
      this.wanted = undefined;
      this.currentKey = file.key;
      this.moved = true;
      this.shown = file.key === this.props.opened.key ? undefined : file;
    });
  }

  private async read(
    direction: FileDirection,
    search: Extract<Search, { kind: "read-artifact" | "read-messages" }>,
  ) {
    this.reading[direction] = true;
    try {
      if (search.kind === "read-artifact")
        await this.props.opened.artifacts!.read(search.reference, this.signal);
      else await this.readMessages(direction, search.cursor);
    } catch {
      if (this.signal.aborted) return;
      // Something that cannot be read must not block the way to the next one.
      if (search.kind === "read-artifact") this.unreadable.add(search.reference);
      else
        batch(() => {
          this.failed[direction] = true;
          if (this.wanted === direction) this.wanted = undefined;
        });
    } finally {
      if (!this.signal.aborted) this.reading[direction] = false;
    }
  }

  private async readMessages(direction: FileDirection, cursor: string) {
    this.readCursors.add(cursor);
    const page = await this.props.read?.({ cursor, direction, type: this.type }, this.signal);
    this.signal.throwIfAborted();
    const parts = page?.parts ?? [];
    batch(() => {
      this.found[direction] =
        direction === "previous"
          ? [...parts, ...this.found.previous]
          : [...this.found.next, ...parts];
      const next = page?.cursor;
      this.cursors[direction] = next && !this.readCursors.has(next) ? next : undefined;
    });
  }
}
