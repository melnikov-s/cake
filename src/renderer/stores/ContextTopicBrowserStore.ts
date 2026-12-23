import { batch, Store } from "r-state-tree";
import {
  decodeProjectTopicBrowse,
  type ProjectTopicBrowseRequest,
  type ProjectTopicBrowseResult,
  type ProjectTopicLabel,
  type ProjectTopicPassage,
} from "../../contracts/cake-chats/project-topic-browse";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

type History = Extract<ProjectTopicBrowseResult, { _tag: "History" }>;

/** Temporary reader state only. No composer, turn, or persistence APIs. */
export class ContextTopicBrowserStore extends Store<{ sessionId: string; isPending(): boolean }> {
  state: ProjectTopicLabel["state"] = "active";
  current: ProjectTopicLabel | null = null;
  topics: readonly ProjectTopicLabel[] = [];
  nextBefore: number | null = null;
  selected: ProjectTopicLabel | undefined;
  passages: readonly ProjectTopicPassage[] = [];
  nextAfter: History["nextAfter"] = null;
  originalRef: string | undefined;
  original: ProjectTopicPassage | null | undefined;
  loading: ProjectTopicBrowseRequest["_tag"] | undefined;
  failure: { request: ProjectTopicBrowseRequest; message: string } | undefined;
  changing = false;
  changeError: string | undefined;
  private stale = false;
  private controller: AbortController | undefined;

  private cancel() {
    this.controller?.abort();
    this.controller = undefined;
    this.loading = undefined;
    this.failure = undefined;
  }

  private clearHistory() {
    this.changeError = undefined;
    this.passages = [];
    this.nextAfter = null;
    this.originalRef = undefined;
    this.original = undefined;
  }

  close() {
    batch(() => {
      this.cancel();
      this.clearHistory();
      this.state = "active";
      this.current = null;
      this.topics = [];
      this.nextBefore = null;
      this.selected = undefined;
    });
  }

  get sessionId() {
    return this.props.sessionId;
  }

  refresh(state = this.state) {
    if (this.selected && state === this.state) return this.openTopic(this.selected);
    batch(() => {
      this.resetSelection();
      this.state = state;
      this.current = null;
      this.topics = [];
      this.nextBefore = null;
      this.stale = false;
    });
    return this.read({ _tag: "List", state });
  }

  moreTopics() {
    if (this.nextBefore !== null && !this.loading)
      return this.read({ _tag: "List", state: this.state, before: this.nextBefore });
  }

  openTopic(topic: ProjectTopicLabel) {
    batch(() => {
      this.clearHistory();
      this.selected = topic;
    });
    return this.read({ _tag: "History", topicId: topic.id });
  }

  /** Close or reopen the topic being read. Its dialogue stays exactly where it is. */
  async setSelectedState(state: ProjectTopicLabel["state"]) {
    const topic = this.selected;
    if (!topic || this.changing || this.signal.aborted) return;
    this.changing = true;
    this.changeError = undefined;
    try {
      await ClientContext.consume(this)!.sessionChats.setTopicState(
        { sessionId: this.props.sessionId, topicId: topic.id, state },
        { signal: this.signal },
      );
      if (this.signal.aborted) return;
      batch(() => {
        // The topic moved to the other list. "All topics" reads that list again.
        if (this.selected?.id === topic.id) this.selected = { ...topic, state };
        if (this.current?.id === topic.id) this.current = null;
        this.stale = true;
      });
    } catch (error) {
      if (!this.signal.aborted) this.changeError = describeError(error).message;
    } finally {
      this.changing = false;
    }
  }

  showAll() {
    this.resetSelection();
    if (this.stale) return this.refresh();
  }

  resetSelection() {
    batch(() => {
      this.cancel();
      this.clearHistory();
      this.selected = undefined;
    });
  }

  moreHistory() {
    if (this.selected && this.nextAfter && !this.loading)
      return this.read({ _tag: "History", topicId: this.selected.id, after: this.nextAfter });
  }

  openOriginal(ref: string, offset = 0) {
    if (!this.selected) return;
    batch(() => {
      if (this.originalRef !== ref) this.original = undefined;
      this.originalRef = ref;
    });
    return this.read({ _tag: "Original", topicId: this.selected.id, ref, offset });
  }

  closeOriginal() {
    batch(() => {
      if (this.loading === "Original" || this.failure?.request._tag === "Original") this.cancel();
      this.originalRef = undefined;
      this.original = undefined;
    });
  }

  retry() {
    if (this.failure) return this.read(this.failure.request);
  }

  private async read(request: ProjectTopicBrowseRequest) {
    this.cancel();
    // Same pending-chat guard as the model context reader. Browsing cannot materialize a chat.
    if (this.signal.aborted || this.props.isPending()) return;
    this.controller = new AbortController();
    const signal = AbortSignal.any([this.signal, this.controller.signal]);
    this.loading = request._tag;
    try {
      const result = decodeProjectTopicBrowse(
        await ClientContext.consume(this)!.sessionChats.inspect(
          { sessionId: this.props.sessionId, kind: "topic-memory", topicMemory: request },
          { signal },
        ),
      );
      if (signal.aborted) return;
      if (result._tag !== request._tag)
        throw new Error("The topic reader returned a different view.");
      batch(() => {
        switch (result._tag) {
          case "List":
            this.current = result.current;
            this.topics = [...this.topics, ...result.topics];
            this.nextBefore = result.nextBefore;
            break;
          case "History":
            this.passages = [...this.passages, ...result.passages];
            this.nextAfter = result.nextAfter;
            break;
          case "Original":
            this.original = result.passage;
            break;
        }
      });
    } catch (error) {
      if (!signal.aborted) this.failure = { request, message: describeError(error).message };
    } finally {
      if (!signal.aborted) this.loading = undefined;
    }
  }
}
