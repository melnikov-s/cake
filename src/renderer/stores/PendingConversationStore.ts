import { Store, snapshot } from "r-state-tree";
import {
  SESSION_TITLE_MAX_LENGTH,
  type ChatConfiguration,
} from "../../contracts/conversations/session-contract";

export interface PendingConversationStoreProps {
  sessionId: string;
}

/** Owns unsaved Project conversation data and local pending Cake Chat data. */
export class PendingConversationStore extends Store<PendingConversationStoreProps> {
  @snapshot name: string | undefined;
  @snapshot configuration: ChatConfiguration | undefined;
  @snapshot labelIds: readonly string[] = [];
  @snapshot fallbackTitle: string | undefined;
  @snapshot createdAt = new Date().toISOString();
  @snapshot modifiedAt = this.createdAt;
  @snapshot messageCount = 0;

  get sessionId() {
    return this.props.sessionId;
  }

  get title() {
    return this.name?.slice(0, SESSION_TITLE_MAX_LENGTH) ?? this.fallbackTitle ?? "New chat";
  }

  setConfiguration(configuration: ChatConfiguration) {
    this.configuration = configuration;
  }

  setName(name: string) {
    this.name = name.trim().slice(0, SESSION_TITLE_MAX_LENGTH);
    this.touch();
  }

  setFallbackTitle(title: string) {
    this.fallbackTitle = title.trim().slice(0, SESSION_TITLE_MAX_LENGTH) || "New chat";
    this.touch();
  }

  setLabels(labelIds: readonly string[]) {
    this.labelIds = [...new Set(labelIds)];
    this.touch();
  }

  markMaterialized() {
    this.configuration = undefined;
    this.messageCount = Math.max(1, this.messageCount);
    this.touch();
  }

  touch() {
    this.modifiedAt = new Date().toISOString();
  }
}
