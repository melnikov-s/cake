import { Store } from "r-state-tree";
import type { TutorSelection } from "../../contracts/tutor/tutor-state";
import type { TutorLearning } from "../models/TutorLearning";
import type { CakeChatSessionStore } from "./CakeChatSessionStore";
import { ClientContext } from "./context/ClientContext";

export class TutorStore extends Store<{
  learning: TutorLearning;
  session(): CakeChatSessionStore | undefined;
  open(): void;
  revealLibrary(): void;
}> {
  tab: "library" | "skills" = "library";
  creating = false;
  title = "";
  pending = false;
  error: string | undefined;

  get active() {
    return this.props.learning.state?.active;
  }

  get chat() {
    return this.props.session()?.conversationSessionStore.chatStore;
  }

  get busy() {
    return this.pending || Boolean(this.chat?.loading || this.chat?.queuedPrompts.length);
  }

  get canSendCommand() {
    return Boolean(this.active && this.chat && !this.busy && !this.chat.draft.trim());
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

  async select(input: TutorSelection) {
    if (this.busy) return false;
    if (this.chat?.draft.trim() || this.chat?.attachments.length) {
      this.error = "Send or clear your draft before changing topics.";
      return false;
    }
    this.pending = true;
    this.error = undefined;
    try {
      await ClientContext.consume(this)!.cakeChats.tutorSelect(input, { signal: this.signal });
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
