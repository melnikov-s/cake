import type { OriginalInput } from "../../contracts/conversations/original-input";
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
import type { MessageReport } from "../../contracts/diagnostics/message-report";
import { messageWaits } from "../lib/message-waits";

const RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;

/** What Cake answers once it has a message. */
export type MessageAnswer = TurnId | typeof DiscussionSessionAcceptedTurn.Type;

export interface OutgoingMessage {
  readonly operation: MessageOperation;
  /** The chat it belongs to. Messages of one chat are sent in order. */
  readonly sessionId: string;
  readonly input: {
    readonly clientId?: string | undefined;
    readonly text: string;
    readonly attachments?: readonly Attachment[] | undefined;
    readonly original?: OriginalInput;
  };
}

const takenBack = "The message was taken back.";

/** The message was taken back before Cake received it. */
export class MessageTakenBack extends Error {
  constructor() {
    super(takenBack);
    this.name = "MessageTakenBack";
  }
}

/** This page no longer keeps the message: the person signed out, or another page sends it. */
export class MessageDropped extends Error {
  constructor() {
    super("The message is no longer kept by this page.");
    this.name = "MessageDropped";
  }
}

interface Entry {
  readonly id: string;
  message: OutgoingMessage;
  readonly at: number;
  left: boolean;
  recalled: boolean;
  refusal?: string;
  /**
   * The chat is still preparing it. If the page or the chat goes away first, "send" sends it as it
   * is and "return" gives it back to the person.
   */
  held?: "send" | "return";
  /** No chat waits for the answer: it came from storage, or its chat was closed. */
  unattended: boolean;
  /** Its files are being read from storage. */
  loading?: Promise<void>;
  filesMissing?: boolean;
  /** For the log: what it waited for, and how often it was sent. */
  readonly trace: {
    readonly waits: ReturnType<typeof messageWaits>;
    readonly afterReload: boolean;
    turnRunning: boolean;
    attempts: number;
    lostConnections: number;
    cancelledAt?: number;
    learnedFrom?: MessageReport["learnedFrom"];
  };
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
  /** Tells Cake's log how a message got there. */
  report?(report: MessageReport): void;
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
  /** Every ID this page has kept. One that is gone was sent, taken back or forgotten. One that Cake
   * refused is not here, so that whoever sent it can try again without a second copy arriving. */
  private readonly known = observable(new Set<string>());
  /** Those that must not be kept again: the person signed out, or another page has them. */
  private readonly forgotten = observable(new Set<string>());
  /** Messages Cake has now that no chat was waiting for. What sent them is gone. */
  readonly sentUnattended: OutgoingMessage[] = observable([]);
  private readonly lanes = observable(new Map<string, Promise<void>>());

  constructor(props: MessageOutboxStore["props"]) {
    super(props);
    props.storage?.connect({
      signal: this.signal,
      take: (messages) => messages.forEach((saved) => this.restore(saved)),
      drop: (id) => {
        const entry = this.find(id);
        if (entry) this.drop(entry);
      },
    });
  }

  /**
   * Messages that no chat shows yet, from before this page was loaded or from a closed chat. One
   * with a refusal belongs in its composer once the person can see it.
   */
  restoredFor(sessionId: string) {
    return this.entries
      .filter(
        (entry) => entry.unattended && !entry.loading && entry.message.sessionId === sessionId,
      )
      .map(({ id, message, filesMissing, refusal }) => ({
        id,
        ...message,
        refusal,
        input: filesMissing
          ? {
              ...message.input,
              attachments: message.input.attachments?.filter((item) => !hasContent(item)),
            }
          : message.input,
      }));
  }

  /** Whether a message for this session is still on its way. */
  keeps(sessionId: string) {
    return this.entries.some(
      (entry) => entry.message.sessionId === sessionId && entry.refusal === undefined,
    );
  }

  /** How many messages this browser keeps because Cake does not have them yet. */
  get waiting() {
    return Math.max(this.props.storage?.waiting() ?? 0, this.entries.length);
  }

  /** Messages that were not sent and that no chat on screen has taken back. */
  get returned() {
    return this.entries.flatMap(({ id, message, unattended, refusal }) =>
      unattended && refusal !== undefined ? [{ id, text: message.input.text, refusal }] : [],
    );
  }

  /** How a message that Cake has not confirmed is doing. */
  state(id: string): "sending" | "waiting" | "taking-back" | undefined {
    const entry = this.find(id);
    if (!entry || entry.held || entry.refusal !== undefined) return undefined;
    if (entry.recalled) return "taking-back";
    return this.props.connection.connected ? "sending" : "waiting";
  }

  /**
   * Keeps a message from the moment it leaves the composer, while its chat still prepares it.
   * `deliver` with the same ID sends it. Until then `release` forgets it.
   */
  hold(id: string, message: OutgoingMessage, held: "send" | "return", turnRunning = false) {
    const entry = this.add({ id, message, left: false, recalled: false, held });
    entry.trace.turnRunning = turnRunning;
    this.save(entry);
    this.keepFiles(id, message);
  }

  /** The chat did not send a message it held, and has it back or has discarded it. */
  release(id: string) {
    const entry = this.find(id);
    if (entry?.held && !this.signal.aborted)
      this.settle(entry, () => entry.reject(new MessageTakenBack()));
  }

  /** Its chat shows that the agent has this message. The answer may be late or lost. */
  confirm(id: string) {
    const entry = this.find(id);
    // Cancelling it can also end its turn, so then only Cake's answer to the cancel counts.
    if (entry?.left && !entry.recalled && entry.refusal === undefined)
      this.settleDelivered(entry, "chat");
  }

  /** Keeps a message that was not sent while nobody could see its chat. */
  refuse(id: string, message: OutgoingMessage, refusal: string) {
    if (this.signal.aborted || this.forgotten.has(id)) return;
    const entry = this.find(id) ?? this.add({ id, message, left: false, recalled: false });
    entry.message = message;
    entry.refusal = refusal;
    entry.unattended = true;
    delete entry.held;
    this.save(entry);
    this.keepFiles(id, message);
  }

  /** The chat was closed while it still prepared a message. */
  abandon(id: string) {
    const entry = this.find(id);
    // The page itself is closing. The next page continues from storage.
    if (!entry?.held || this.signal.aborted) return;
    this.continueUnattended(entry);
  }

  /**
   * Sends a message and settles with Cake's answer, however many connections that takes. Aborting
   * only stops waiting for the answer; `takeBack` stops the message.
   */
  deliver(message: OutgoingMessage, signal?: AbortSignal): Promise<MessageAnswer> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = message.input.clientId ?? crypto.randomUUID();
    let entry = this.find(id);
    if (entry?.held) {
      entry.message = message;
      delete entry.held;
      entry.trace.waits.waitFor("earlierMessage");
    } else if (this.known.has(id)) {
      // It was forgotten or taken back while its chat still prepared it.
      return Promise.reject(new MessageDropped());
    } else {
      entry = this.add({ id, message, left: false, recalled: false });
      this.keepFiles(id, message);
    }
    this.save(entry);
    this.start(entry);
    return signal ? this.whileOpen(entry, signal) : entry.answer;
  }

  /** Lets a chat show a restored message and learn how it ends. */
  adopt(id: string, signal: AbortSignal): Promise<MessageAnswer> {
    const entry = this.find(id);
    if (!entry) return Promise.reject(new MessageDropped());
    entry.unattended = false;
    if (entry.refusal !== undefined) {
      this.remove(entry);
      return Promise.reject(
        entry.refusal === takenBack ? new MessageTakenBack() : new Error(entry.refusal),
      );
    }
    return this.whileOpen(entry, signal);
  }

  /** The person has read a returned message and does not need it anymore. */
  discard(id: string) {
    const entry = this.find(id);
    if (entry?.refusal !== undefined) this.remove(entry);
  }

  /** Forgets every waiting message of this browser, for a person who signs out. */
  async clear() {
    for (const entry of this.entries.slice()) this.drop(entry);
    await this.props.storage?.clear();
  }

  /**
   * Takes back a message that Cake has confirmed, and that may still wait for the agent. It is kept
   * again until Cake says what became of it, also across a reload.
   */
  recall(id: string, message: OutgoingMessage): Promise<MessageDelivery> {
    if (!this.find(id)) {
      const entry = this.add({ id, message, left: true, recalled: true });
      entry.unattended = true;
      this.save(entry);
      this.keepFiles(id, message);
      // If it cannot be taken back, this asks again and learns that Cake has it.
      this.start(entry);
    }
    return this.takeBack(id);
  }

  /** Stops a message, or removes it from its chat's queue, unless the agent already has it. */
  async takeBack(id: string): Promise<MessageDelivery> {
    const entry = this.find(id);
    if (!entry) return "delivered";
    entry.trace.cancelledAt ??= Date.now();
    if (entry.left) {
      const recall = (recalled: boolean) => {
        entry.recalled = recalled;
        this.save(entry);
      };
      recall(true);
      try {
        const status = await Promise.race([
          this.withConnection(
            entry,
            () => this.props.withdraw(entry.message.sessionId, id),
            () => this.find(id) === entry,
          ),
          // Something else can end it first, such as signing out.
          entry.answer.then(() => "delivered" as const),
        ]);
        if (status === undefined || status === "delivered") {
          recall(false);
          this.settleDelivered(entry, "cancel");
          return "delivered";
        }
      } catch (error) {
        // It could not be taken back, so it continues. After a closed page it is taken back later.
        if (!this.signal.aborted) recall(false);
        throw error;
      }
    }
    if (entry.unattended) {
      // No chat has its text, so it waits for one.
      entry.recalled = false;
      entry.reject(new MessageTakenBack());
      this.refuse(id, entry.message, takenBack);
      this.report(entry, "cancelled");
    } else {
      this.report(entry, "cancelled");
      this.settle(entry, () => entry.reject(new MessageTakenBack()));
    }
    return "withdrawn";
  }

  private find(id: string) {
    return this.entries.find((entry) => entry.id === id);
  }

  /** False once it was sent, dropped or returned. */
  private sending(entry: Entry) {
    return !this.signal.aborted && this.find(entry.id) === entry && entry.refusal === undefined;
  }

  private add(
    values: Omit<Entry, "answer" | "resolve" | "reject" | "unattended" | "at" | "trace"> & {
      at?: number;
    },
  ) {
    let resolve: Entry["resolve"] = () => {};
    let reject: Entry["reject"] = () => {};
    const answer = new Promise<MessageAnswer>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    answer.catch(() => undefined);
    // The time also orders the messages of a chat, so no two may share it.
    const at = values.at ?? Math.max(Date.now(), (this.entries.at(-1)?.at ?? 0) + 1);
    const trace = {
      waits: messageWaits(values.held ? "preparing" : "earlierMessage"),
      afterReload: values.at !== undefined,
      turnRunning: false,
      attempts: 0,
      lostConnections: 0,
    };
    const entry: Entry = observable({
      ...values,
      at,
      unattended: false,
      trace,
      answer,
      resolve,
      reject,
    });
    this.entries.push(entry);
    this.known.add(values.id);
    // A page that takes a message over again keeps it again.
    this.forgotten.delete(values.id);
    return entry;
  }

  private keepFiles(id: string, { input }: OutgoingMessage) {
    if (!input.attachments?.some(hasContent)) return;
    void this.props.storage
      ?.putFiles(id, input.attachments)
      // The message still goes out from this page; only a reload would lose the files.
      .catch(() => undefined);
  }

  private restore({ files, input, sessionId, operation, ...saved }: SavedMessage) {
    // SAFETY: `save` wrote this input from an OutgoingMessage.
    const message: OutgoingMessage = {
      operation,
      sessionId,
      input: input as OutgoingMessage["input"],
    };
    const entry = this.add({ ...saved, message });
    if (files)
      entry.loading = this.props
        .storage!.restoreFiles(entry.id, message.input.attachments ?? [])
        .catch(() => undefined)
        .then((attachments) => {
          if (attachments) entry.message = { ...message, input: { ...message.input, attachments } };
          else entry.filesMissing = true;
          delete entry.loading;
        });
    this.continueUnattended(entry);
    if (saved.recalled) void this.takeBack(entry.id).catch(() => undefined);
  }

  private continueUnattended(entry: Entry) {
    entry.unattended = true;
    if (entry.held === "return")
      entry.refusal = "The page was closed before this message could be sent.";
    if (entry.held) entry.trace.waits.waitFor("earlierMessage");
    delete entry.held;
    this.save(entry);
    if (entry.refusal !== undefined) return;
    this.reportSent(entry);
    this.start(entry);
  }

  private reportSent(entry: Entry) {
    void entry.answer.then(
      () => this.sentUnattended.push(entry.message),
      () => undefined,
    );
  }

  /** Settles with the answer while the chat is open. A closed chat may show the message again. */
  private whileOpen(entry: Entry, signal: AbortSignal) {
    return new Promise<MessageAnswer>((resolve, reject) => {
      const close = () => {
        if (this.find(entry.id)) {
          entry.unattended = true;
          this.reportSent(entry);
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", close, { once: true });
      void entry.answer
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", close));
    });
  }

  private start(entry: Entry) {
    const { operation, sessionId } = entry.message;
    // A new side chat does not wait for messages of the chat it branches from.
    const lane = startsSideChat(operation) ? entry.id : sessionId;
    const work = (this.lanes.get(lane) ?? Promise.resolve())
      // The chat can show that it arrived, or the person can cancel it, before its answer comes.
      .then(() => Promise.race([this.transmit(entry), entry.answer.catch(() => undefined)]))
      .then(() => undefined)
      .finally(() => {
        if (this.lanes.get(lane) === work) this.lanes.delete(lane);
      });
    this.lanes.set(lane, work);
  }

  private async transmit(entry: Entry) {
    try {
      const answer = await this.withConnection(
        entry,
        async () => {
          const answer = await this.attempt(entry);
          // Cake has it, but it can still wait there. The cancel decides what becomes of it.
          if (answer && entry.recalled) throw new WaitForTakeBack();
          return answer;
        },
        () => this.sending(entry),
      );
      if (this.signal.aborted || !answer || !this.find(entry.id)) return;
      this.report(entry, "delivered");
      this.settle(entry, () => entry.resolve(answer));
    } catch (error) {
      if (this.signal.aborted || !this.sending(entry)) return;
      this.report(entry, "refused");
      if (!entry.unattended) {
        this.known.delete(entry.id);
        return this.settle(entry, () => entry.reject(error));
      }
      // Nobody is looking at this chat. Keep the message until it opens.
      entry.refusal = error instanceof Error ? error.message : String(error);
      this.save(entry);
      entry.reject(error);
    }
  }

  /** Sends a message once. Undefined if it was taken back or dropped in the meantime. */
  private async attempt(entry: Entry): Promise<MessageAnswer | undefined> {
    await entry.loading;
    if (!this.sending(entry)) return undefined;
    // `takeBack` asks the server first. It then settles this message, or clears the flag.
    if (entry.recalled) throw new WaitForTakeBack();
    let { message } = entry;
    if (entry.left && message.input.attachments?.some(hasContent)) {
      // Ask before its files are needed: Cake may have the message, and they may be gone here.
      if ((await this.props.check(message.sessionId, entry.id)) === "delivered") {
        if (!startsSideChat(message.operation)) return TurnId.make(entry.id);
        // Only the recorded answer names the new side chat. Cake does not read the request again.
        const { attachments: _files, ...input } = message.input;
        message = { ...message, input };
      }
      if (!this.sending(entry)) return undefined;
    }
    if (entry.filesMissing && message.input.attachments?.some(hasContent))
      throw new Error("The page was reloaded before the attachment was saved. Add it again.");
    if (!entry.left) {
      entry.left = true;
      this.save(entry);
    }
    entry.trace.attempts += 1;
    return await this.props.send(entry.id, message).catch((error: unknown) => {
      // Taking it back also ends a delivery that is still running.
      throw entry.recalled ? new WaitForTakeBack() : error;
    });
  }

  /** Repeats a request that is safe to repeat until an answer arrives, or nobody needs it. */
  private async withConnection<Value>(
    { trace }: Entry,
    request: () => Promise<Value>,
    needed: () => boolean,
  ): Promise<Value | undefined> {
    const { connection } = this.props;
    for (let attempt = 0; ; attempt += 1) {
      this.signal.throwIfAborted();
      if (!connection.connected) trace.waits.waitFor("noConnection");
      await connection.whenConnected(this.signal);
      this.signal.throwIfAborted();
      if (!needed()) return undefined;
      trace.waits.waitFor("answer");
      // The page may not have noticed yet that the connection is gone.
      connection.confirm?.();
      try {
        const result = await request();
        this.signal.throwIfAborted();
        return result;
      } catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof WaitForTakeBack)) {
          if (!this.props.connectionLost(error)) throw error;
          trace.lostConnections += 1;
          trace.waits.waitFor("noConnection");
        }
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, Math.min(RETRY_MS * 2 ** attempt, MAX_RETRY_MS));
        this.signal.addEventListener("abort", finish, { once: true });
      });
    }
  }

  /** Without the answer itself. Only that names a new side chat, so such a message goes on. */
  private settleDelivered(entry: Entry, learnedFrom: "chat" | "cancel") {
    if (!this.find(entry.id) || startsSideChat(entry.message.operation)) return;
    entry.trace.learnedFrom = learnedFrom;
    this.report(entry, "delivered");
    this.settle(entry, () => entry.resolve(TurnId.make(entry.id)));
  }

  private report(entry: Entry, outcome: MessageReport["outcome"]) {
    const { waits, learnedFrom, cancelledAt, ...trace } = entry.trace;
    const now = Date.now();
    this.props.report?.({
      messageId: entry.id,
      sessionId: entry.message.sessionId,
      operation: entry.message.operation,
      outcome,
      totalMs: Math.max(0, now - entry.at),
      waitedMs: waits.totals,
      ...trace,
      ...(learnedFrom ? { learnedFrom } : null),
      ...(cancelledAt === undefined
        ? null
        : {
            cancel: {
              afterMs: Math.max(0, cancelledAt - entry.at),
              tookMs: Math.max(0, now - cancelledAt),
            },
          }),
    });
  }

  private settle(entry: Entry, answer: () => void) {
    if (!this.find(entry.id)) return;
    this.remove(entry);
    answer();
  }

  private remove(entry: Entry) {
    this.entries.splice(this.entries.indexOf(entry), 1);
    this.props.storage?.remove(entry.id);
    if (entry.message.input.attachments?.some(hasContent))
      void this.props.storage?.removeFiles(entry.id).catch(() => undefined);
  }

  /** Forgets a message here, but leaves its storage to whoever has it now. */
  private drop(entry: Entry) {
    this.forgotten.add(entry.id);
    this.entries.splice(this.entries.indexOf(entry), 1);
    entry.reject(new MessageDropped());
  }

  private save({ id, at, left, recalled, refusal, held, message }: Entry) {
    if (!this.find(id)) return;
    const { attachments } = message.input;
    this.props.storage?.put({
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
      ...(held === undefined ? null : { held }),
    });
  }
}

const startsSideChat = (operation: MessageOperation) =>
  operation === "discussionSessions.start" || operation === "cakeChats.startSideChat";

class WaitForTakeBack extends Error {}
