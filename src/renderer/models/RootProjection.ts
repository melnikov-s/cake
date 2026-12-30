import { Model, child, computed, findModelById, observable, transient } from "r-state-tree";
import { LlmModel } from "./LlmModel";
import { ModelOptionCatalog } from "./ModelOptionCatalog";
import { AutomationCatalog } from "./AutomationCatalog";
import { ArtifactCatalog } from "./ArtifactCatalog";
import { Resource } from "./Resource";
import { CakeChatCatalog } from "./CakeChatCatalog";
import { ProjectCatalog } from "./ProjectCatalog";
import { Conversation } from "./Conversation";
import { SessionCatalog } from "./SessionCatalog";
import { WorktreeCatalog } from "./WorktreeCatalog";
import { MergeBatchCatalog } from "./MergeBatchCatalog";
import { MergeCheckLog } from "./MergeCheckLog";
import { WorktreeOperationCatalog } from "./WorktreeOperationCatalog";
import { DiscussionCatalog } from "./DiscussionCatalog";
import { SubagentCatalog } from "./SubagentCatalog";
import { ScheduledMessageCatalog } from "./ScheduledMessageCatalog";
import { WaitingMessages } from "./WaitingMessages";
import { CakeChatControls } from "./CakeChatControls";
import { CakeChatTodoList } from "./CakeChatTodoList";
import { DiscussedTodos } from "./DiscussedTodos";

/** Owns the authoritative data projections currently loaded in one renderer window. */
export class RootProjection extends Model {
  @child(LlmModel) llmModels: LlmModel[] = observable([]);
  @child(ModelOptionCatalog) modelCatalogs: ModelOptionCatalog[] = observable([]);
  @child(Resource) resources: Resource[] = observable([]);
  @child(ProjectCatalog) projects = ProjectCatalog.create();
  @child(CakeChatTodoList) cakeChatTodos = CakeChatTodoList.create();
  @child(DiscussedTodos) discussedTodos = DiscussedTodos.create();
  @child(SessionCatalog) sessionCatalog = SessionCatalog.create();
  @child(AutomationCatalog) automations = AutomationCatalog.create();
  @child(Conversation) automationConversations: Conversation[] = observable([]);
  @child(WorktreeCatalog) worktrees = WorktreeCatalog.create();
  @child(WorktreeOperationCatalog) worktreeOperations = WorktreeOperationCatalog.create();
  @child(MergeBatchCatalog) mergeBatches = MergeBatchCatalog.create();
  @child(MergeCheckLog) mergeCheckLog = MergeCheckLog.create();
  @child(CakeChatCatalog) cakeChatCatalog = CakeChatCatalog.create();
  @child(ArtifactCatalog) artifacts = ArtifactCatalog.create();
  @child(Conversation) projectConversations: Conversation[] = observable([]);
  @child(Conversation) cakeChatConversations: Conversation[] = observable([]);
  /** Window-scoped Discussion Session identities, keyed by their own Pi Session ID. */
  @child(Conversation) discussionConversations: Conversation[] = observable([]);
  @child(DiscussionCatalog) discussionCatalogs: DiscussionCatalog[] = observable([]);
  @child(SubagentCatalog) subagentCatalogs: SubagentCatalog[] = observable([]);
  @child(ScheduledMessageCatalog) scheduledMessageCatalogs: ScheduledMessageCatalog[] = observable(
    [],
  );
  @child(WaitingMessages) waitingMessages = WaitingMessages.create();
  @child(CakeChatControls) cakeChatControls: CakeChatControls[] = observable([]);
  @transient private readonly discussionConversationParents = observable(new Map<string, string>());

  /** Every Conversation of this window, whatever kind of session it belongs to. */
  get conversations(): readonly Conversation[] {
    return [
      ...this.projectConversations,
      ...this.cakeChatConversations,
      ...this.discussionConversations,
      ...this.automationConversations,
    ];
  }

  removeProjectSessionProjections(
    sessionId: string,
    options: { readonly retainDiscussionCatalog?: boolean } = {},
  ) {
    removeBySessionId(this.projectConversations, sessionId);
    removeBySessionId(this.subagentCatalogs, sessionId);
    removeBySessionId(this.scheduledMessageCatalogs, sessionId);
    if (!options.retainDiscussionCatalog) this.removeDiscussionProjections(sessionId);
  }

  // Each focused catalog type has one owning collection in this tree. Reuse
  // the tree's reactive ID index: scanning these arrays for every loaded Store
  // makes opening another (especially family-child) session quadratic.
  discussionCatalog(sessionId: string) {
    let model = this.findDiscussionCatalog(sessionId);
    if (!model) {
      model = DiscussionCatalog.create({ sessionId });
      this.discussionCatalogs.push(model);
    }
    return model;
  }

  findDiscussionCatalog(sessionId: string) {
    return this.discussionCatalogs.length === 0
      ? undefined
      : findModelById(this, DiscussionCatalog, sessionId);
  }

  findSubagentCatalog(sessionId: string) {
    return this.subagentCatalogs.length === 0
      ? undefined
      : findModelById(this, SubagentCatalog, sessionId);
  }

  subagentCatalog(sessionId: string) {
    let model = this.findSubagentCatalog(sessionId);
    if (!model) {
      model = SubagentCatalog.create({ sessionId });
      this.subagentCatalogs.push(model);
    }
    return model;
  }

  findScheduledMessageCatalog(sessionId: string) {
    return this.scheduledMessageCatalogs.length === 0
      ? undefined
      : findModelById(this, ScheduledMessageCatalog, sessionId);
  }

  scheduledMessageCatalog(sessionId: string) {
    let model = this.findScheduledMessageCatalog(sessionId);
    if (!model) {
      model = ScheduledMessageCatalog.create({ sessionId });
      this.scheduledMessageCatalogs.push(model);
    }
    return model;
  }

  controlsForCakeChat(sessionId: string) {
    let model = this.cakeChatControls.find((item) => item.sessionId === sessionId);
    if (!model) {
      model = CakeChatControls.create({ sessionId });
      this.cakeChatControls.push(model);
    }
    return model;
  }

  projectConversation(sessionId: string, _workingDirectory: string) {
    void _workingDirectory;
    const existing = this.findProjectConversation(sessionId);
    if (existing) return existing;
    const session = Conversation.create({ sessionId });
    this.projectConversations.push(session);
    return session;
  }

  /** Membership scopes the tree's ID index to Project (not Cake Chat or Discussion) Conversations. */
  @computed
  private get projectConversationMembers(): ReadonlySet<Conversation> {
    return new Set(this.projectConversations);
  }

  findProjectConversation(sessionId: string) {
    // Track the empty-to-first-child transition before the tree has an ID bucket.
    if (this.projectConversations.length === 0) return undefined;
    const model = findModelById(this, Conversation, sessionId);
    return model && this.projectConversationMembers.has(model) ? model : undefined;
  }

  /** Only the load and hydration boundaries create these. Keyed children read them. */
  loadedCakeChat(sessionId: string) {
    const model = this.findCakeChatConversation(sessionId);
    const controls = this.cakeChatControls.find((item) => item.sessionId === sessionId);
    const subagentCatalog = this.findSubagentCatalog(sessionId);
    const scheduledMessageCatalog = this.findScheduledMessageCatalog(sessionId);
    const discussionCatalog = this.findDiscussionCatalog(sessionId);
    if (!model || !controls || !subagentCatalog || !scheduledMessageCatalog || !discussionCatalog)
      throw new Error("Cake Chat models missing for loaded session " + sessionId);
    return { model, controls, subagentCatalog, scheduledMessageCatalog, discussionCatalog };
  }

  ensureCakeChat(sessionId: string) {
    this.cakeChatConversation(sessionId);
    this.controlsForCakeChat(sessionId);
    this.subagentCatalog(sessionId);
    this.scheduledMessageCatalog(sessionId);
    this.discussionCatalog(sessionId);
  }

  findCakeChatConversation(sessionId: string) {
    return this.cakeChatConversations.find((session) => session.sessionId === sessionId);
  }

  cakeChatConversation(sessionId: string) {
    const existing = this.findCakeChatConversation(sessionId);
    if (existing) return existing;
    const session = Conversation.create({ sessionId });
    this.cakeChatConversations.push(session);
    return session;
  }

  automationConversation(sessionId: string) {
    const existing = this.automationConversations.find(
      (session) => session.sessionId === sessionId,
    );
    if (existing) return existing;
    const conversation = Conversation.create({ sessionId });
    this.automationConversations.push(conversation);
    return conversation;
  }

  removeAutomationProjections(sessionId: string) {
    removeBySessionId(this.automationConversations, sessionId);
  }

  removeCakeChatProjections(sessionId: string) {
    removeBySessionId(this.cakeChatConversations, sessionId);
    removeBySessionId(this.cakeChatControls, sessionId);
    removeBySessionId(this.scheduledMessageCatalogs, sessionId);
    this.removeDiscussionProjections(sessionId);
  }

  /** Removes a parent's Discussion catalog and the side chat conversations it owns. */
  private removeDiscussionProjections(parentSessionId: string) {
    removeBySessionId(this.discussionCatalogs, parentSessionId);
    for (const [sidecarSessionId, parent] of this.discussionConversationParents) {
      if (parent !== parentSessionId) continue;
      removeBySessionId(this.discussionConversations, sidecarSessionId);
      this.discussionConversationParents.delete(sidecarSessionId);
    }
  }

  discussionConversation(sessionId: string, _workingDirectory: string, parentSessionId?: string) {
    void _workingDirectory;
    const registeredParent = this.discussionConversationParents.get(sessionId);
    if (registeredParent && parentSessionId && registeredParent !== parentSessionId)
      throw new Error(`Discussion Conversation parent identity collision: ${sessionId}`);
    if (parentSessionId) this.discussionConversationParents.set(sessionId, parentSessionId);
    const existing = this.findDiscussionConversation(sessionId);
    if (existing) return existing;
    const session = Conversation.create({ sessionId });
    this.discussionConversations.push(session);
    return session;
  }

  findDiscussionConversation(sessionId: string) {
    return this.discussionConversations.find((session) => session.sessionId === sessionId);
  }
}

const removeBySessionId = <Value extends { readonly sessionId: string }>(
  values: Value[],
  sessionId: string,
) => {
  const index = values.findIndex((value) => value.sessionId === sessionId);
  if (index >= 0) values.splice(index, 1);
};
