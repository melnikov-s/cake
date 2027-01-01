import {
  incomingPartAnchors,
  orderIncomingParts,
  type IncomingPartAnchor,
} from "../lib/incoming-part-order";
import type { EphemeralInstruction } from "../../contracts/cake-chats/ephemeral-instructions";
import type { BackgroundOutputTimes } from "../../contracts/conversations/background-work";
import type { PresetContext } from "../../contracts/model-presets/preset-context";
import { Model, child, computed, id, modelRef, observable, transient } from "r-state-tree";
import type {
  ConversationSnapshot,
  ThinkingLevel,
  UiPart,
} from "../../contracts/conversations/session-contract";
import { CompatibilityResource } from "./CompatibilityResource";
import { Message } from "./Message";
import { LlmModel } from "./LlmModel";
import type { ModelOption } from "./ModelOption";
import { ModelOptionCatalog } from "./ModelOptionCatalog";
import { ResourceDiagnostic } from "./ResourceDiagnostic";
import { SessionTreeEntry } from "./SessionTreeEntry";
import { ExtensionUi } from "./ExtensionUi";

/** Renderer projection of transcript and live Conversation display/runtime state. */
export class Conversation extends Model {
  @id sessionId = "";
  sessionFile = "";
  integration: string | undefined;
  @transient options: ConversationSnapshot["options"];
  @transient effectiveOptions: ConversationSnapshot["effectiveOptions"];
  integrationCapabilities: ConversationSnapshot["integrationCapabilities"];
  /** Window-local marker for an active, complete Conversation snapshot. */
  @transient observedSnapshotRevision = 0;
  /** At least one snapshot or preview from the current transcript subscription. */
  @transient transcriptCurrent = false;

  get readyForCommands() {
    return this.lifecycleObserved
      ? this.runtimeReady
      : !this.historyOnly && this.observedSnapshotRevision > 0;
  }
  /** Current command readiness comes from the lightweight lifecycle, not the transcript. */
  @transient runtimeReady = false;
  @transient lifecycleError: string | undefined;
  @transient lifecycleObserved = false;
  @transient transcriptReaders = 0;
  /** Counts the user's requests to read the transcript again. Each starts a new subscription. */
  @transient transcriptRequest = 0;

  retainTranscript() {
    ++this.transcriptReaders;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      --this.transcriptReaders;
    };
  }

  /** Persisted history can be visible before the live agent is assembled. */
  @transient historyOnly = false;
  /** Window-local observation failure; never persisted or owned by Pi. */
  @transient observationError: string | undefined;
  @child(Message) parts: Message[] = observable([]);
  historyCursor: string | undefined;
  /** Originals explicitly paged by the user, never persisted in window snapshots. */
  @transient readonly earlierParts: UiPart[] = observable([]);
  @transient transcriptSnapshotRevision = 0;
  @transient readonly incomingAnchors: IncomingPartAnchor[] = observable([]);
  /** Rebuilt from durable inbox state on observation/reconnect; never window-persisted. */
  @transient readonly incomingParts: UiPart[] = observable([]);

  reconcileIncomingOrder(parts: readonly UiPart[]) {
    const ids = new Set(parts.map((part) => part.id));
    for (let index = this.incomingParts.length - 1; index >= 0; index -= 1)
      if (ids.has(this.incomingParts[index]!.id)) this.incomingParts.splice(index, 1);
    const anchors = incomingPartAnchors([...parts, ...this.incomingParts], this.incomingAnchors);
    this.incomingAnchors.splice(0, this.incomingAnchors.length, ...anchors);
  }
  @modelRef(LlmModel) model: LlmModel | undefined;
  preset: PresetContext | undefined;
  fastMode = false;
  fastModeAvailable = false;
  /** Sessions with the same models share one catalog, owned by RootProjection. */
  @modelRef(ModelOptionCatalog) modelCatalog: ModelOptionCatalog | undefined;
  thinkingLevel: ThinkingLevel = "off";
  readonly availableThinkingLevels: readonly ThinkingLevel[] = observable([]);
  piSettings: ConversationSnapshot["piSettings"] = undefined;
  streaming = false;
  queuePaused = false;
  /** Whether the agent stops after this step. Undefined where it can’t. */
  stopsAfterStep: boolean | undefined = undefined;
  /** Pi-accepted turns bridge command acceptance to the first streaming event. */
  readonly activeTurnIds: string[] = observable([]);
  /** Window-local ordering marker for turn settlements observed after this Model was created. */
  @transient settledTurnRevision = 0;
  /** Bounded window-local acknowledgement projection for correlated coordination turns. */
  @transient
  readonly settledTurns: Array<{
    turnId: string;
    outcome: "complete" | "failed" | "aborted";
    stopped?: boolean;
  }> = observable([]);
  /** Skills and temporary instructions active in this permanent chat. Durable state is Cake's. */
  @transient ephemeralInstructions: readonly EphemeralInstruction[] = [];
  readonly diagnostics: string[] = observable([]);
  readonly commands: ConversationSnapshot["commands"] = observable([]);
  usage: ConversationSnapshot["usage"] = undefined;
  /** When each background job last wrote something. Which jobs there are is in the session list. */
  @transient backgroundOutput: BackgroundOutputTimes = {};
  @child(CompatibilityResource) resources: CompatibilityResource[] = observable([]);
  @child(ResourceDiagnostic) resourceDiagnostics: ResourceDiagnostic[] = observable([]);
  @child(SessionTreeEntry) tree: SessionTreeEntry[] = observable([]);
  @child(ExtensionUi) extensionUi = ExtensionUi.create();

  get modelOptions(): readonly ModelOption[] {
    return this.modelCatalog?.options ?? [];
  }

  get loaded() {
    return Boolean(this.sessionId);
  }

  @computed
  get uiParts(): UiPart[] {
    const current = this.parts.map((part) => part.value);
    const currentIds = new Set(current.map((part) => part.id));
    return orderIncomingParts(
      [
        ...this.earlierParts.filter((part) => !currentIds.has(part.id)),
        ...current,
        ...this.incomingParts.filter((part) => !currentIds.has(part.id)),
      ],
      this.incomingAnchors,
    );
  }

  get compatibility(): ConversationSnapshot["compatibility"] {
    return {
      resources: this.resources.map((item) => item.value),
      diagnostics: this.resourceDiagnostics.map((item) => item.value),
    };
  }
}
