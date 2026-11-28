import { Store } from "r-state-tree";
import {
  encodeTutorCheckpointTurn,
  sameCheckpointTarget,
  type TutorCheckpointKind,
  type TutorCheckpointTarget,
  type TutorCheckpointTurn,
} from "../../contracts/tutor/tutor-checkpoint";
import {
  TUTOR_GENERATE_MIND_MAP,
  tutorMindMapDrillPrompt,
} from "../../contracts/tutor/tutor-mind-map";
import { tutorPageLabel, tutorPhysicalCitation } from "../../contracts/tutor/tutor-page-display";
import type { TutorPdfView } from "../../contracts/tutor/tutor-pdf-view";
import type { TutorCitation, TutorSelection } from "../../contracts/tutor/tutor-state";
import type { TutorLearning } from "../models/TutorLearning";
import type { CakeChatSessionStore } from "./CakeChatSessionStore";
import { ClientContext } from "./context/ClientContext";

type TutorCenter =
  | { kind: "mind-map"; scope: TutorCheckpointTarget }
  | { kind: "checkpoint"; target: TutorCheckpointTarget; assessment: TutorCheckpointKind };

export class TutorStore extends Store<{
  learning: TutorLearning;
  session(): CakeChatSessionStore | undefined;
  open(): void;
  revealLibrary(): void;
}> {
  tab: "library" | "skills" | "chapters" | "mind-map" | "pdf" = "library";
  private centerView: TutorCenter | undefined;
  private quizDrafts = new Map<string, ReadonlyMap<string, string>>();
  private inspectedNode: { scope: TutorCheckpointTarget; id: string } | undefined;
  citation: TutorCitation | undefined;
  pdfPosition: { bookId: string; sectionId: string | undefined; page: number } | undefined;
  pdfZoom: number | undefined;
  private renderedPdfPage: NonNullable<TutorPdfView> | undefined;
  private cachedPdf: { bookId: string; source: Blob } | undefined;
  importing = false;
  creating = false;
  title = "";
  pending = false;
  error: string | undefined;

  get active() {
    return this.props.learning.state?.active;
  }

  get book() {
    return this.active?.kind === "book" ? this.active : undefined;
  }

  get chapter() {
    return this.book?.chapters.find((chapter) => chapter.id === this.book?.activeChapterId);
  }

  get section() {
    return this.chapter?.sections.find((section) => section.id === this.book?.activeSectionId);
  }

  get activeScope(): TutorCheckpointTarget | undefined {
    const active = this.active;
    if (!active) return undefined;
    return active.kind === "book"
      ? { itemId: active.id, chapterId: active.activeChapterId }
      : { itemId: active.id };
  }

  get mindMap() {
    const scope = this.activeScope;
    const map = this.props.learning.state?.mindMap;
    return scope && map && sameCheckpointTarget(map, scope) ? map : null;
  }

  get mapSkills() {
    return this.active?.skills ?? [];
  }

  get selectedNodeId() {
    const node = this.inspectedNode;
    const map = this.mindMap;
    return node &&
      map &&
      sameCheckpointTarget(node.scope, map) &&
      map.nodes.some(({ id }) => id === node.id)
      ? node.id
      : (this.focusedNode?.id ?? null);
  }

  get focusedNode() {
    const id = this.props.learning.state?.focusedMindMapNodeId;
    return this.mindMap?.nodes.find((node) => node.id === id);
  }

  get center() {
    const view = this.centerView;
    if (!view) return undefined;
    if (view.kind === "checkpoint") return this.checkpointTitle(view.target) ? view : undefined;
    const scope = this.activeScope;
    return scope && sameCheckpointTarget(view.scope, scope) ? view : undefined;
  }

  checkpointTitle(target: TutorCheckpointTarget) {
    const active = this.active;
    if (!active || target.itemId !== active.id) return undefined;
    if (active.kind === "topic") return target.chapterId === undefined ? active.title : undefined;
    return active.chapters.find((chapter) => chapter.id === target.chapterId)?.title;
  }

  openCheckpoint(target: TutorCheckpointTarget, assessment: TutorCheckpointKind) {
    if (!this.checkpointTitle(target)) return;
    this.centerView = { kind: "checkpoint", target, assessment };
  }

  get currentQuizDraft() {
    const center = this.center;
    if (center?.kind !== "checkpoint" || center.assessment !== "quiz") return;
    const quiz = this.props.learning.state?.checkpoints.find(
      (entry) =>
        entry.kind === "quiz" && !entry.result && sameCheckpointTarget(entry.target, center.target),
    );
    return quiz && this.quizDrafts.get(quiz.id);
  }

  setQuizAnswer(checkpointId: string, questionId: string, answer: string) {
    const openQuizzes = this.props.learning.state?.checkpoints.filter(
      (checkpoint) => checkpoint.kind === "quiz" && !checkpoint.result,
    );
    if (!openQuizzes?.some((quiz) => quiz.id === checkpointId)) return;
    const drafts = new Map(
      openQuizzes.flatMap(({ id }) => {
        const draft = this.quizDrafts.get(id);
        return draft ? [[id, draft] as const] : [];
      }),
    );
    const draft = new Map(drafts.get(checkpointId));
    draft.set(questionId, answer);
    drafts.set(checkpointId, draft);
    this.quizDrafts = drafts;
  }

  async showQuizPage(checkpointId: string, questionId: string) {
    const quiz = this.props.learning.state?.checkpoints.find((entry) => entry.id === checkpointId);
    if (quiz?.kind !== "quiz") return false;
    const bookId = quiz.target.itemId;
    const page = quiz.questions.find(({ id }) => id === questionId)?.citation?.physicalPage;
    if (page === undefined || !this.physicalCitation(bookId, page)) return false;
    if (!quiz.result && !quiz.hintedQuestionIds?.includes(questionId)) {
      if (this.busy || this.book?.id !== bookId) return false;
      // Load the same bytes the viewer will use before durably marking the hint as used.
      await this.pdfBlob(bookId, this.signal);
      if (this.book?.id !== bookId || !this.physicalCitation(bookId, page)) return false;
      if (!(await this.select({ _tag: "UseQuizHint", checkpointId, questionId }))) return false;
    }
    return this.viewPhysicalPage(bookId, page);
  }

  async sendCheckpointTurn(turn: TutorCheckpointTurn) {
    return this.send(encodeTutorCheckpointTurn(turn));
  }

  backFromCheckpoint(checkpointId: string | undefined) {
    const center = this.center;
    if (center?.kind !== "checkpoint") return;
    this.showChat();
    if (checkpointId)
      void this.sendCheckpointTurn({ _tag: "ReturnToChat", target: center.target, checkpointId });
  }

  expandMindMap() {
    const scope = this.activeScope;
    if (scope && this.mindMap) this.centerView = { kind: "mind-map", scope };
  }

  showChat() {
    this.centerView = undefined;
  }

  selectNode(id: string) {
    const scope = this.activeScope;
    if (scope && this.mindMap?.nodes.some((node) => node.id === id))
      this.inspectedNode = { scope, id };
  }

  generateMindMap() {
    void this.send(TUTOR_GENERATE_MIND_MAP);
  }

  async drillNode(id: string) {
    const scope = this.activeScope;
    const node = this.mindMap?.nodes.find((node) => node.id === id);
    if (!scope || !node || !this.canSendCommand) return;
    const center = this.centerView;
    if (!(await this.select({ _tag: "FocusMindMapNode", ...scope, nodeId: id }))) return;
    const active = this.activeScope;
    if (!active || !sameCheckpointTarget(active, scope)) return;
    if ((await this.send(tutorMindMapDrillPrompt(node))) && this.centerView === center)
      this.showChat();
  }

  private physicalCitation(itemId: string, physicalPage: number): TutorCitation | undefined {
    const book = this.props.learning.state?.items.find((item) => item.id === itemId);
    return book?.kind === "book" ? tutorPhysicalCitation(book, physicalPage) : undefined;
  }

  viewPhysicalPage(itemId: string, physicalPage: number) {
    const citation = this.physicalCitation(itemId, physicalPage);
    if (!citation) return false;
    this.viewCitation(citation);
    return true;
  }

  get pdfBook() {
    const id = this.citation?.bookId ?? this.pdfPosition?.bookId ?? this.book?.id;
    const item = this.props.learning.state?.items.find((item) => item.id === id);
    return item?.kind === "book" ? item : undefined;
  }

  get pdfPage() {
    const viewed = this.pdfBook;
    if (viewed && viewed.id === this.citation?.bookId) return this.citation.physicalPage;
    if (
      viewed &&
      viewed.id === this.pdfPosition?.bookId &&
      this.pdfPosition.sectionId === this.book?.activeSectionId
    )
      return this.pdfPosition.page;
    return viewed?.id === this.book?.id ? (this.section?.startPage ?? 1) : 1;
  }

  get visiblePdfPage(): TutorPdfView {
    const rendered = this.renderedPdfPage;
    return this.tab === "pdf" &&
      rendered &&
      rendered.bookId === this.pdfBook?.id &&
      rendered.physicalPage === this.pdfPage
      ? rendered
      : null;
  }

  didRenderPdfPage(bookId: string, physicalPage: number) {
    if (this.tab === "pdf" && this.pdfBook?.id === bookId && this.pdfPage === physicalPage)
      this.renderedPdfPage = { bookId, physicalPage };
  }

  clearRenderedPdfPage(bookId: string, physicalPage: number) {
    if (
      this.renderedPdfPage?.bookId === bookId &&
      this.renderedPdfPage.physicalPage === physicalPage
    )
      this.renderedPdfPage = undefined;
  }

  get chat() {
    return this.props.session()?.conversationSessionStore.chatStore;
  }

  get busy() {
    return (
      this.pending ||
      this.importing ||
      Boolean(this.chat?.loading || this.chat?.queuedPrompts.length)
    );
  }

  get canSendCommand() {
    return Boolean(this.active && this.chat && !this.busy && !this.hasDraft);
  }

  open() {
    this.props.open();
    this.props.revealLibrary();
  }

  showLibrary() {
    this.tab = "library";
    this.props.revealLibrary();
  }

  show(tab: TutorStore["tab"]) {
    this.tab = tab;
    this.error = undefined;
    this.props.revealLibrary();
  }

  beginTopic() {
    this.creating = true;
    this.error = undefined;
  }

  cancelTopic() {
    this.creating = false;
    this.title = "";
    this.error = undefined;
  }

  async createTopic() {
    const title = this.title.trim();
    if (title && (await this.select({ _tag: "CreateTopic", title }))) this.cancelTopic();
  }

  private get hasDraft() {
    return Boolean(
      this.chat?.draft.trim() ||
      this.chat?.attachments.length ||
      this.chat?.annotations.length ||
      this.chat?.editingMessage,
    );
  }

  private canChangeLesson() {
    if (this.busy) return false;
    if (!this.hasDraft) return true;
    this.error = "Send or clear your draft before changing the active lesson.";
    return false;
  }

  resetPdfNavigation() {
    this.citation = undefined;
    this.pdfPosition = undefined;
  }

  viewCitation(citation: TutorCitation) {
    this.citation = citation;
    this.pdfPosition = undefined;
    this.show("pdf");
  }

  movePdfPage(page: number) {
    const book = this.pdfBook;
    if (!book || page < 1 || page > book.pageCount) return;
    this.citation = undefined;
    this.pdfPosition = { bookId: book.id, sectionId: this.book?.activeSectionId, page };
  }

  addPdfQuote(page: number, quote: string) {
    const book = this.book;
    const draft = this.props.session()?.conversationSessionStore.composerStore.draftStore;
    if (!book || book.id !== this.pdfBook?.id || !draft || this.pending || this.importing) return;
    const printedPage = tutorPageLabel(page, book.pageOneOffset);
    const existing = draft.attachments.findIndex((item) => item.kind === "tutor-quote");
    const attachment = {
      kind: "tutor-quote" as const,
      name: `PDF · p. ${printedPage}`,
      citation: { bookId: book.id, physicalPage: page, printedPage, quote },
    };
    if (existing >= 0) draft.attachments.splice(existing, 1, attachment);
    else draft.appendAttachments([attachment]);
    draft.requestFocus({ explicit: true });
  }

  async importPdf() {
    if (!this.canChangeLesson()) return;
    this.importing = true;
    this.error = undefined;
    try {
      const state = await ClientContext.consume(this)!.cakeChats.tutorImportPdf(
        {},
        { signal: this.signal },
      );
      if (state) {
        this.centerView = undefined;
        this.resetPdfNavigation();
        this.show("chapters");
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.importing = false;
    }
  }

  async pdfBlob(bookId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.cachedPdf?.bookId === bookId) return this.cachedPdf.source;
    // One immutable source per TutorStore. Reopening the PDF tab does not repeat its chunk RPCs.
    this.cachedPdf = undefined;
    const client = ClientContext.consume(this)!;
    const load = (offset: number) => client.cakeChats.tutorPdfChunk({ bookId, offset }, { signal });
    let { data, size } = await load(0);
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const chunk = Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0));
      if (!chunk.length || offset + chunk.length > size) throw new Error("Incomplete Tutor PDF");
      bytes.set(chunk, offset);
      offset += chunk.length;
      if (offset < size) {
        const next = await load(offset);
        if (next.size !== size) throw new Error("PDF changed during loading");
        data = next.data;
      }
    }
    signal.throwIfAborted();
    const source = new Blob([bytes], { type: "application/pdf" });
    if (this.pdfBook?.id === bookId || this.book?.id === bookId)
      this.cachedPdf = { bookId, source };
    return source;
  }

  async select(input: TutorSelection) {
    const preference = input._tag === "SetBookInverted" || input._tag === "SetBookPageOne";
    const changesLesson =
      !preference && input._tag !== "FocusMindMapNode" && input._tag !== "UseQuizHint";
    if (changesLesson ? !this.canChangeLesson() : this.busy) return false;
    this.pending = true;
    this.error = undefined;
    try {
      const state = await ClientContext.consume(this)!.cakeChats.tutorSelect(input, {
        signal: this.signal,
      });
      if (changesLesson) {
        this.centerView = undefined;
        this.resetPdfNavigation();
        if (input._tag === "SelectItem" && state.active?.kind === "book") this.show("chapters");
      }
      return true;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      this.pending = false;
    }
  }

  async send(command: string) {
    const chat = this.chat;
    if (!this.canSendCommand || !chat) return false;
    // Chat's admission checks the actual composer draft after staging this command.
    return chat.submit(command);
  }
}
