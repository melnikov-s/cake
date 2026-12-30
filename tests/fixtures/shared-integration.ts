import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CakeIntegration,
  IntegrationEvent,
  IntegrationInput,
  IntegrationMessage,
  IntegrationPart,
  IntegrationRun,
  IntegrationSender,
  IntegrationSnapshot,
} from "../../src/integration-sdk";

export const me: IntegrationSender = { isCurrentUser: true, name: "Ada", id: "ada@example.com" };
export const bob: IntegrationSender = {
  isCurrentUser: false,
  name: "Bob Lee",
  id: "bob@example.com",
};
export const carol: IntegrationSender = {
  isCurrentUser: false,
  name: "Carol Diaz",
  id: "carol@example.com",
};
const model = { provider: "fixture", modelId: "fixture-model" };
const page = 6;

/** One cloud conversation that several people write in. Only the user writes through Cake. */
export class Room {
  messages: IntegrationMessage[] = [];
  run: IntegrationRun | undefined;
  queue: IntegrationInput[] = [];
  /** Runs that were stopped, and what Cake passed each time. */
  readonly stops: { ended: string | undefined; asked: string | undefined }[] = [];
  /** The service moved on to another run, and Cake has not heard of it yet. */
  moveOn() {
    if (this.run) this.run = { ...this.run, id: `run-${++this.runs}` };
  }
  /** The room's own page. Like a real service, it has none until someone sets it. */
  webUrl: IntegrationSnapshot["webUrl"];
  /** Reports the page, `null` for none, or whatever a broken integration might send. */
  publish(webUrl: IntegrationSnapshot["webUrl"]) {
    this.webUrl = webUrl;
    this.changed();
  }
  /** Off for an integration that never says who its people are. */
  reportsPeople = true;
  private turns: string[] = [];
  private runs = 0;
  private readonly listeners = new Set<(event: IntegrationEvent) => void>();

  constructor(private readonly file?: string) {
    if (file && existsSync(file)) this.messages = JSON.parse(readFileSync(file, "utf8"));
  }

  /** Starts a run, or joins the one that is going. */
  say(from: IntegrationSender, text: string, turnId?: string) {
    this.messages.push({
      id: `message-${this.messages.length + 1}`,
      role: "user",
      text,
      timestamp: Date.now(),
      ...(turnId ? { turnId } : null),
      ...(this.reportsPeople ? { sender: from } : null),
    });
    if (turnId) this.turns.push(turnId);
    this.run = this.run
      ? { ...this.run, participants: [...(this.run.participants ?? []), from] }
      : { id: `run-${++this.runs}`, startedBy: from, participants: [from] };
    this.changed();
  }

  /** The agent answers everyone in the run. The next queued message then starts its own. */
  finish(text = "Done.") {
    const turnId = this.turns.at(-1);
    this.messages.push({
      id: `message-${this.messages.length + 1}`,
      role: "assistant",
      text,
      timestamp: Date.now(),
      ...(turnId ? { turnId } : null),
    });
    this.end("complete", text);
    const next = this.queue.shift();
    if (next) this.say(me, next.displayText ?? next.text, next.turnId);
  }

  private end(outcome: "complete" | "aborted", result?: string) {
    const ended = this.turns;
    this.turns = [];
    this.run = undefined;
    this.changed();
    for (const turnId of ended)
      this.emit({ type: "settled", turnId, outcome, ...(result ? { result } : null) });
  }

  private stop(asked: Pick<IntegrationRun, "id"> | undefined) {
    if (asked && asked.id !== this.run?.id) throw new Error("That run is over");
    this.stops.push({ ended: this.run?.id, asked: asked?.id });
    this.end("aborted");
  }

  private emit(event: IntegrationEvent) {
    for (const listener of this.listeners) listener(event);
  }
  private changed() {
    if (this.file) writeFileSync(this.file, JSON.stringify(this.messages));
    this.emit({ type: "snapshot", snapshot: this.snapshot() });
  }

  /** The newest messages, or the ones before `before`. */
  snapshot(before = this.messages.length): IntegrationSnapshot {
    const start = Math.max(0, before - page);
    const messages = this.messages.slice(start, before);
    return {
      messages,
      parts: messages.map((message): IntegrationPart => ({
        kind: "text",
        id: message.id,
        entryId: message.id,
        role: message.role === "assistant" ? "assistant" : "user",
        text: message.text,
        status: "complete",
        ...(message.sender ? { sender: message.sender } : null),
        ...(message.role === "assistant" && message.turnId
          ? { responseToTurnIds: [message.turnId] }
          : null),
      })),
      streaming: this.run !== undefined,
      activeTurnIds: [...this.turns],
      ...(this.run && this.reportsPeople ? { run: this.run } : null),
      ...(this.webUrl !== undefined ? { webUrl: this.webUrl } : null),
      ...(start > 0 ? { cursor: String(start) } : null),
    };
  }

  readonly integration: CakeIntegration = {
    id: "shared-fixture",
    name: "Shared",
    capabilities: { queue: true, steer: true, remoteWorkspace: true },
    models: {
      catalog: async () => ({
        providers: [{ id: model.provider, name: "Shared", authenticated: true }],
        models: [{ provider: model.provider, id: model.modelId, name: "Shared agent" }],
        defaults: model,
      }),
    },
    history: {
      inspect: async () => this.snapshot(),
      page: async (_binding, _directory, cursor) => this.snapshot(Number(cursor)),
    },
    open: async ({ emit }) => {
      this.listeners.add(emit);
      return {
        snapshot: async () => this.snapshot(),
        history: async (cursor) => this.snapshot(Number(cursor)),
        submit: async (input) => {
          if (this.run && input.delivery !== "steer")
            this.queue.push({ ...input, delivery: "follow-up" });
          else this.say(me, input.displayText ?? input.text, input.turnId);
        },
        stop: async (_reason, run) => this.stop(run),
        close: async () => void this.listeners.delete(emit),
        queue: {
          list: async () => [...this.queue],
          remove: async (turnId) => {
            this.queue = this.queue.filter((item) => item.turnId !== turnId);
            this.emit({ type: "settled", turnId, outcome: "aborted" });
          },
          sendNow: async (turnId, run) => {
            const next = this.queue.find((item) => item.turnId === turnId);
            if (!next) throw new Error("No such queued input");
            if (this.run) this.stop(run);
            this.queue = this.queue.filter((item) => item !== next);
            this.say(me, next.displayText ?? next.text, turnId);
          },
        },
      };
    },
  };
}

/**
 * The installed copy has no test in its process. A test writes what colleagues do to a file, one
 * JSON line each: `{"from":{…},"text":"…"}` to write a message, `{"finish":"…"}` to answer, or
 * `{"webUrl":"…"}` to give the room a page.
 */
function remoteRoom(directory: string) {
  const room = new Room(join(directory, "messages.json"));
  const inbox = join(directory, "colleagues.jsonl");
  const lines = () =>
    existsSync(inbox) ? readFileSync(inbox, "utf8").split("\n").slice(0, -1) : [];
  // After a restart, the room already has what colleagues did before.
  let read = lines().length;
  // test-time: process — Tail commands written by a second process into the shared integration log.
  setInterval(() => {
    for (const line of lines().slice(read)) {
      read += 1;
      const { from, text, finish, webUrl } = JSON.parse(line);
      if (webUrl) room.publish(webUrl);
      else if (finish) room.finish(finish);
      else room.say(from, text);
    }
  }, 50).unref();
  return room;
}

export default process.env.CAKE_SHARED_ROOM
  ? remoteRoom(process.env.CAKE_SHARED_ROOM).integration
  : new Room().integration;
