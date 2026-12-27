import { batch, Store } from "r-state-tree";
import type { ChatMessage, ChatSubjectView } from "../../contracts/cake-chats/chat-memory";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

const pageSize = 50;

/** Reads the subjects of a permanent chat and their dialogue while its context is open. */
export class ChatSubjectsStore extends Store<{
  sessionId: string;
  linkedSessionId?: string;
  isPending(): boolean;
}> {
  redirectedSubjectId: string | undefined;
  subjects: readonly ChatSubjectView[] = [];
  more = false;
  selected: ChatSubjectView | undefined;
  messages: readonly ChatMessage[] = [];
  before: string | undefined;
  loading = false;
  error: string | undefined;
  /** The current or failed read adds to what is shown. */
  readingMore = false;
  private failed: (() => Promise<void>) | undefined;
  private limit = pageSize;
  private request: AbortController | undefined;

  get sessionId() {
    return this.props.sessionId;
  }

  private async load(read: (signal: AbortSignal) => Promise<() => void>) {
    this.request?.abort();
    // A chat without a message has no session, so there is nothing to read.
    if (this.signal.aborted || this.props.isPending()) return;
    const request = new AbortController();
    this.request = request;
    const signal = AbortSignal.any([this.signal, request.signal]);
    this.loading = true;
    this.error = undefined;
    try {
      const apply = await read(signal);
      if (!signal.aborted) batch(apply);
    } catch (error) {
      if (signal.aborted) return;
      this.error = describeError(error).message;
      this.failed = () => this.load(read);
    } finally {
      if (this.request === request) this.loading = false;
    }
  }

  private loadSubjects(limit: number) {
    this.readingMore = limit > this.limit;
    return this.load(async (signal) => {
      const { subjects, more } = await ClientContext.consume(this)!.sessionChats.chatSubjects(
        { sessionId: this.props.sessionId, limit },
        { signal },
      );
      return () => {
        this.limit = limit;
        this.subjects = subjects;
        this.more = more;
      };
    });
  }

  loadMessages(subjectId: ChatSubjectView["id"], before?: string) {
    this.readingMore = before !== undefined;
    return this.load(async (signal) => {
      const page = await ClientContext.consume(this)!.sessionChats.subjectMessages(
        {
          sessionId: this.props.sessionId,
          subjectId: this.redirectedSubjectId ?? subjectId,
          ...(this.props.linkedSessionId ? { linkedSessionId: this.props.linkedSessionId } : null),
          ...(before ? { before } : null),
        },
        { signal },
      );
      return () => {
        if (page.redirectedSubjectId) this.redirectedSubjectId = page.redirectedSubjectId;
        this.messages =
          before && !page.redirectedSubjectId
            ? [...page.messages, ...this.messages]
            : page.messages;
        this.before = page.before;
      };
    });
  }

  refresh() {
    return this.selected ? this.loadMessages(this.selected.id) : this.loadSubjects(this.limit);
  }
  retry() {
    return this.failed?.();
  }
  moreSubjects() {
    return this.loadSubjects(this.limit + pageSize);
  }
  olderMessages(subjectId = this.selected?.id) {
    return subjectId && this.before ? this.loadMessages(subjectId, this.before) : Promise.resolve();
  }

  select(subject: ChatSubjectView | undefined) {
    batch(() => {
      this.selected = subject;
      this.messages = [];
      this.before = undefined;
      this.error = undefined;
    });
    return this.refresh();
  }

  close() {
    this.request?.abort();
    this.request = undefined;
    batch(() => {
      this.subjects = [];
      this.more = false;
      this.selected = undefined;
      this.messages = [];
      this.before = undefined;
      this.loading = false;
      this.error = undefined;
      this.limit = pageSize;
    });
  }
}
