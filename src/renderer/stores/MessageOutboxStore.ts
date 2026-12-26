import { Store, observable } from "r-state-tree";
import type { Attachment } from "../../contracts/conversations/session-contract";
import { TurnId, type MessageDelivery } from "../../contracts/conversations/conversation-data";
import type { DiscussionSessionAcceptedTurn } from "../../contracts/discussion-sessions/discussion-session-data";
import {
  hasContent,
  withoutContent,
  type MessageOperation,
  type OutboxStorage,
  type SavedMessage,
} from "../persistence/outbox-storage";
import type { HostConnection } from "./context/HostConnectionContext";

const RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;

/** What Cake answers once it has a message. An edit has no turn to name. */
export type MessageAnswer = TurnId | typeof DiscussionSessionAcceptedTurn.Type | void;

export interface OutgoingMessage {
  readonly operation: MessageOperation;
  /** The chat it belongs to. Messages of one chat are sent in order. */
  readonly sessionId: string;
  readonly input: {
    readonly clientId?: string | undefined;
    readonly text: string;
    readonly attachments?: readonly Attachment[] | undefined;
  };
}

/** The message was taken back before Cake received it. */
export class MessageTakenBack extends Error {
  constructor() {
    super("The message was taken back.");
    this.name = "MessageTakenBack";
  }
}

interface Entry {
  readonly id: string;
  readonly message: OutgoingMessage;
  readonly at: number;
  left: boolean;
  recalled: boolean;
  refusal?: string;
  /** Restored from storage, so nothing on this page waits for the answer yet. */
  restored: boolean;
  readonly answer: Promise<MessageAnswer>;
  resolve(value: MessageAnswer): void;
  reject(error: unknown): void;
}

export interface MessageOutboxStoreProps {
  connection: HostConnection;
  storage?: OutboxStorage;
  /** Sends one message under its ID, also if Cake may already have it. */
  send(id: string, message: OutgoingMessage): Promise<MessageAnswer>;
  check(sessionId: string, messageId: string): Promise<MessageDelivery>;
  withdraw(sessionId: string, messageId: string): Promise<MessageDelivery>;
  /** The connection ended before the answer, so it is unknown whether the request arrived. */
  connectionLost(error: unknown): boolean;
}

/**
 * Every message a person sends, from the moment they send it until Cake confirms it. A message
 * keeps one ID for its whole life. After a lost connection it is sent again under that ID, and
 * Cake recognises one it already has, so it arrives exactly once.
 *
 * An action can join by giving it an ID that the server remembers together with its result.
 */
export class MessageOutboxStore extends Store<MessageOutboxStoreProps> {
  private readonly entries: Entry[] = observable([]);
  /** Messages from before this page was loaded that Cake has now. What sent them is gone. */
  readonly sentAfterReload: OutgoingMessage[] = observable([]);
  private readonly lanes = observable(new Map<string, Promise<void>>());

  constructor(props: MessageOutboxStore["props"]) {
    super(props);
    for (const saved of props.storage?.load() ?? []) this.restore(saved);
  }

  /** Messages from before this page was loaded that no chat shows yet. */
  restoredFor(sessionId: string) {
    return this.entries
      .filter((entry) => entry.restored && entry.message.sessionId === sessionId)
      .map(({ id, message }) => ({ id, ...message }));
  }

  /** How a message that Cake has not confirmed is doing. */
  state(id: string): "sending" | "waiting" | "taking-back" | undefined {
    const entry = this.find(id);
    if (!entry || entry.refusal !== undefined) return undefined;
    if (entry.recalled) return "taking-back";
    return this.props.connection.connected ? "sending" : "waiting";
  }

  /**
   * Sends a message and settles with Cake's answer, however many connections that takes. Aborting
   * only stops waiting for the answer; `takeBack` stops the message.
   */
  deliver(message: OutgoingMessage, signal?: AbortSignal): Promise<MessageAnswer> {
    const id = message.input.clientId ?? crypto.randomUUID();
    const entry = this.add({ id, message, at: Date.now(), left: false, recalled: false });
    this.save();
    if (message.input.attachments?.some(hasContent))
      void this.props.storage
        ?.putFiles(id, message.input.attachments)
        // The message still goes out from this page; only a reload would lose the files.
        .catch(() => undefined);
    this.start(entry);
    return untilAborted(entry.answer, signal);
  }

  /** Lets a chat show a restored message and learn how it ends. */
  adopt(id: string): Promise<MessageAnswer> {
    const entry = this.find(id);
    if (!entry) return Promise.reject(new MessageTakenBack());
    entry.restored = false;
    if (entry.refusal !== undefined) {
      this.remove(entry);
      return Promise.reject(new Error(entry.refusal));
    }
    return entry.answer;
  }

  /** Stops a message unless Cake already has it. */
  async takeBack(id: string): Promise<MessageDelivery> {
    const entry = this.find(id);
    if (!entry) return "delivered";
    if (entry.left) {
      entry.recalled = true;
      this.save();
      const status = await this.withConnection(() =>
        this.props.withdraw(entry.message.sessionId, id),
      );
      if (status === "delivered") {
        entry.recalled = false;
        this.save();
        return status;
      }
    }
    this.settle(entry, () => entry.reject(new MessageTakenBack()));
    return "withdrawn";
  }

  private find(id: string) {
    return this.entries.find((entry) => entry.id === id);
  }

  private add(values: Omit<Entry, "answer" | "resolve" | "reject" | "restored">, restored = false) {
    let resolve: Entry["resolve"] = () => {};
    let reject: Entry["reject"] = () => {};
    const answer = new Promise<MessageAnswer>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    answer.catch(() => undefined);
    const entry: Entry = observable({ ...values, restored, answer, resolve, reject });
    this.entries.push(entry);
    return entry;
  }

  private restore({ files, input, sessionId, operation, ...saved }: SavedMessage) {
    // SAFETY: `save` wrote this input from an OutgoingMessage.
    const message: OutgoingMessage = {
      operation,
      sessionId,
      input: input as OutgoingMessage["input"],
    };
    const entry = this.add({ ...saved, message }, true);
    if (saved.refusal !== undefined) return;
    void entry.answer.then(
      () => this.sentAfterReload.push(message),
      () => undefined,
    );
    this.start(
      entry,
      files
        ? this.props.storage
            ?.restoreFiles(entry.id, message.input.attachments ?? [])
            .catch(() => undefined)
            .then((attachments) => {
              if (!attachments)
                throw new Error(
                  "The page was reloaded before the attachment was saved. Add it again.",
                );
              return { ...message, input: { ...message.input, attachments } };
            })
        : undefined,
    );
    if (saved.recalled) void this.takeBack(entry.id).catch(() => undefined);
  }

  private start(entry: Entry, loading?: Promise<OutgoingMessage>) {
    const { operation, sessionId } = entry.message;
    // A new side chat does not wait for messages of the chat it branches from.
    const lane = startsSideChat(operation) ? entry.id : sessionId;
    const work = (this.lanes.get(lane) ?? Promise.resolve())
      .then(() => this.transmit(entry, loading))
      .catch(() => undefined)
      .finally(() => {
        if (this.lanes.get(lane) === work) this.lanes.delete(lane);
      });
    this.lanes.set(lane, work);
  }

  private async transmit(entry: Entry, loading?: Promise<OutgoingMessage>) {
    try {
      const message = (await loading) ?? entry.message;
      const result = await this.withConnection(async () => {
        if (!this.find(entry.id)) return undefined;
        // `takeBack` asks the server first. It then settles this message, or clears the flag.
        if (entry.recalled) throw new WaitForTakeBack();
        const { sessionId, input } = message;
        // Ask before uploading its files a second time. Only a new side chat's own answer names it.
        if (
          entry.left &&
          !startsSideChat(message.operation) &&
          input.attachments?.some(hasContent) &&
          (await this.props.check(sessionId, entry.id)) === "delivered"
        )
          return TurnId.make(entry.id);
        if (!entry.left) {
          entry.left = true;
          this.save();
        }
        return await this.props.send(entry.id, message).catch((error: unknown) => {
          // Taking it back also ends a delivery that is still running.
          throw entry.recalled ? new WaitForTakeBack() : error;
        });
      });
      this.settle(entry, () => entry.resolve(result));
    } catch (error) {
      if (this.signal.aborted) return;
      if (!entry.restored) return this.settle(entry, () => entry.reject(error));
      // Nobody is looking at this chat yet. Keep the message until it opens.
      entry.refusal = error instanceof Error ? error.message : String(error);
      this.save();
      entry.reject(error);
    }
  }

  /** Repeats a request that is safe to repeat until an answer arrives. */
  private async withConnection<Value>(request: () => Promise<Value>): Promise<Value> {
    for (let attempt = 0; ; attempt += 1) {
      await this.props.connection.whenConnected(this.signal);
      try {
        return await request();
      } catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof WaitForTakeBack) && !this.props.connectionLost(error)) throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(RETRY_MS * 2 ** attempt, MAX_RETRY_MS)),
      );
    }
  }

  private settle(entry: Entry, answer: () => void) {
    if (!this.find(entry.id)) return;
    this.remove(entry);
    answer();
  }

  private remove(entry: Entry) {
    this.entries.splice(this.entries.indexOf(entry), 1);
    this.save();
    if (entry.message.input.attachments?.some(hasContent))
      void this.props.storage?.removeFiles(entry.id).catch(() => undefined);
  }

  private save() {
    this.props.storage?.save(
      this.entries.map(({ id, at, left, recalled, refusal, message }) => {
        const { attachments } = message.input;
        return {
          id,
          at,
          left,
          recalled,
          operation: message.operation,
          sessionId: message.sessionId,
          files: attachments?.some(hasContent) ?? false,
          input: {
            ...message.input,
            ...(attachments ? { attachments: attachments.map(withoutContent) } : null),
          },
          ...(refusal === undefined ? null : { refusal }),
        };
      }),
    );
  }
}

const startsSideChat = (operation: MessageOperation) =>
  operation === "discussionSessions.start" || operation === "cakeChats.startSideChat";

class WaitForTakeBack extends Error {}

const untilAborted = <Value>(answer: Promise<Value>, signal: AbortSignal | undefined) =>
  signal
    ? new Promise<Value>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        void answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      })
    : answer;
