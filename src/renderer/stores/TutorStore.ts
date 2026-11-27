import { Store } from "r-state-tree";
import { tutorPageLabel } from "../../contracts/tutor/tutor-page-display";
import type { TutorCitation, TutorSelection } from "../../contracts/tutor/tutor-state";
import type { TutorLearning } from "../models/TutorLearning";
import type { CakeChatSessionStore } from "./CakeChatSessionStore";
import { ClientContext } from "./context/ClientContext";

export class TutorStore extends Store<{
  learning: TutorLearning;
  session(): CakeChatSessionStore | undefined;
  open(): void;
  revealLibrary(): void;
}> {
  tab: "library" | "skills" | "chapters" | "pdf" = "library";
  citation: TutorCitation | undefined;
  pdfPosition: { bookId: string; sectionId: string | undefined; page: number } | undefined;
  pdfZoom: number | undefined;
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
      this.chat?.draft.trim() || this.chat?.attachments.length || this.chat?.annotations.length,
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
    return new Blob([bytes], { type: "application/pdf" });
  }

  async select(input: TutorSelection) {
    const preference = input._tag === "SetBookInverted" || input._tag === "SetBookPageOne";
    if (preference ? this.busy : !this.canChangeLesson()) return false;
    this.pending = true;
    this.error = undefined;
    try {
      const state = await ClientContext.consume(this)!.cakeChats.tutorSelect(input, {
        signal: this.signal,
      });
      if (!preference) {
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

  send(command: string) {
    if (this.canSendCommand) void this.chat?.submit(command);
  }
}
