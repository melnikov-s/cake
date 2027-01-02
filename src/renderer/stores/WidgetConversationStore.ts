import { Store } from "r-state-tree";
import type { SpokenWord } from "../../contracts/dictation/dictation-data";
import type { TaskInputReference } from "../../contracts/conversations/task-input";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import {
  decodeWidgetChatMessage,
  widgetViewInputError,
  type EarlierPicture,
  type WidgetChatMessage,
} from "../../contracts/widgets/widget-view";
import { joinTurns, type WrittenTurn } from "../lib/join-widget-turns";
import type { ConversationTurns, SpokenStretch } from "./ConversationModeStore";
import type { WidgetViewChat } from "./WidgetViewStore";

/** Lifting the pen between two strokes of one mark, such as an arrow and its head, takes less. */
const PEN_RESTS_MS = 1_000;
/** Pictures of a large drawing take a moment. */
const TURN_LIMIT_MS = 20_000;
/** The widget can repeat pictures of this many turns. */
const REMEMBERED_TURNS = 10;
const left = "The widget left voice mode.";

type Stretches = readonly ({ readonly id: string } & SpokenStretch)[];

/** A turn that the widget was asked for. */
interface AskedTurn {
  readonly id: string;
  readonly stretches: Stretches;
  readonly written: Promise<WrittenTurn>;
}

interface DeliveredTurn {
  readonly turn: string;
  readonly messageId: string;
  /** Pictures of the message that have another name in this turn are left out. */
  readonly known?: ReadonlySet<string>;
}

type TurnAnswer =
  | { id: string; ok: true; message?: unknown }
  | { id: string; ok: false; error: string };

/**
 * One widget that has joined voice mode. Voice mode listens and decides when a turn is over; the
 * widget writes the message of the turn from the words and from what it knows.
 */
export class WidgetConversationStore
  extends Store<{
    id: string;
    chat: WidgetViewChat;
    /** Asks the document in the frame for the message of one turn. */
    ask(turn: JsonValue): void;
    /** The user threw away what was not sent. The widget was asked for `turn`, which is not sent either. */
    cleared(turn: string | null): void;
    /** Resolves with the ID that the message has in the chat. */
    deliver(message: WidgetChatMessage, repeated: readonly TaskInputReference[]): Promise<string>;
    /** The pictures that the agent got with this message, if the chat still shows it. */
    pictures(messageId: string): readonly TaskInputReference[];
    /** The chat did not take these words, and the widget has left meanwhile. */
    undelivered(words: string): void;
    /** The user let go long enough ago. */
    releasedLate(): void;
  }>
  implements ConversationTurns
{
  /** The 0:00 of every time that the widget gets. */
  readonly startedAt = performance.now();
  private stretches: Stretches = [];
  private holding = false;
  private releasedAt = Number.NEGATIVE_INFINITY;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private asked: { readonly id: string; settle(answer: TurnAnswer): void } | undefined;
  private turn = 0;
  /**
   * The turns whose messages are not on their way yet. The widget gave its marks away with them, so a
   * turn that is cancelled stays here and goes out with the next one.
   */
  private unsentTurns: readonly AskedTurn[] = [];
  private delivered: readonly DeliveredTurn[] = [];

  constructor(props: WidgetConversationStore["props"]) {
    super(props);
    this.effect(() => () => clearTimeout(this.releaseTimer));
  }

  get held() {
    return this.holding || performance.now() - this.releasedAt < PEN_RESTS_MS;
  }
  hold(active: boolean) {
    if (this.holding === active) return;
    this.holding = active;
    clearTimeout(this.releaseTimer);
    if (active) return;
    this.releasedAt = performance.now();
    this.releaseTimer = setTimeout(() => this.props.releasedLate(), PEN_RESTS_MS);
  }

  get unsent() {
    return this.stretches.map(({ text }) => text).join(" ");
  }
  get words(): readonly SpokenWord[] {
    return this.timed(this.stretches);
  }
  private timed(stretches: Stretches) {
    return stretches.flatMap(({ words = [] }) =>
      words.map(({ text, startMs, endMs }) => ({
        text,
        startMs: Math.max(0, startMs - this.startedAt),
        endMs: Math.max(0, endMs - this.startedAt),
      })),
    );
  }
  heard(id: string, speech: SpokenStretch) {
    const others = this.stretches.filter((stretch) => stretch.id !== id);
    this.stretches = speech.text ? [...others, { id, ...speech }] : others;
  }

  clear() {
    const turns = this.unsentTurns;
    this.stretches = [];
    this.unsentTurns = [];
    for (const turn of turns.length ? turns : [null]) this.props.cleared(turn?.id ?? null);
  }

  async submit(cancel: AbortSignal, open: ReadonlySet<string>) {
    const taken = this.stretches.filter((stretch) => !open.has(stretch.id));
    if (!taken.length) return false;
    const { deliver, undelivered } = this.props;
    const cancelled = new Promise<void>((resolve) => {
      cancel.addEventListener("abort", () => resolve(), { once: true });
    });
    const goesOn = async (work: Promise<unknown>) => {
      await Promise.race([work, cancelled]);
      // The widget can leave while it writes. Then the words are the user's again.
      if (this.signal.aborted) throw new Error(left);
      // A mute cancels the automatic send even if the user unmuted before the widget replied.
      return !cancel.aborted;
    };
    // The widget writes one message at a time.
    if (!(await goesOn(Promise.allSettled(this.unsentTurns.map(({ written }) => written)))))
      return false;
    const asked = new Set(this.unsentTurns.flatMap(({ stretches }) => stretches));
    const rest = taken.filter((stretch) => !asked.has(stretch));
    if (rest.length && !(await goesOn(this.askFor(rest)))) return false;
    const turns = this.unsentTurns;
    const { message, repeated, known } = joinTurns(
      await Promise.all(turns.map(({ written }) => written)),
    );
    // What the user says from here on belongs to the next turn.
    this.stretches = this.stretches.filter((stretch) => !taken.includes(stretch));
    this.unsentTurns = [];
    try {
      const messageId = await deliver(message, repeated);
      this.delivered = [...this.delivered, { turn: message.id, messageId, known }].slice(
        -REMEMBERED_TURNS,
      );
      return true;
    } catch (error) {
      if (this.signal.aborted) undelivered(taken.map(({ text }) => text).join(" "));
      else this.stretches = [...taken, ...this.stretches];
      throw error;
    }
  }
  private askFor(stretches: Stretches) {
    const id = `live-${this.props.id}-${++this.turn}`;
    const written = this.messageOf(id, stretches);
    this.unsentTurns = [...this.unsentTurns, { id, stretches, written }];
    // Without a message, the widget is asked for these words again.
    written.catch(() => {
      this.unsentTurns = this.unsentTurns.filter((turn) => turn.id !== id);
    });
    return written;
  }
  private async messageOf(id: string, stretches: Stretches): Promise<WrittenTurn> {
    const earlier = this.delivered.flatMap(({ turn, messageId, known }) =>
      this.props
        .pictures(messageId)
        .filter(({ name }) => !known || known.has(name))
        .map((reference) => ({ turn, reference })),
    );
    const referenceOf = ({ turn, name }: EarlierPicture) => {
      const found = earlier.find((item) => item.turn === turn && item.reference.name === name);
      if (!found) throw new Error(`The chat has no picture ${name} of the turn ${turn}.`);
      return found.reference;
    };
    const { promise, resolve } = Promise.withResolvers<TurnAnswer>();
    this.asked = { id, settle: resolve };
    const timer = setTimeout(
      () => resolve({ id, ok: false, error: "The widget did not answer in time." }),
      TURN_LIMIT_MS,
    );
    const ended = () => resolve({ id, ok: false, error: left });
    this.signal.addEventListener("abort", ended, { once: true });
    this.props.ask({
      id,
      text: stretches.map(({ text }) => text).join(" "),
      words: this.timed(stretches),
      spokenUntilMs: Math.max(0, ...stretches.map(({ endMs }) => endMs - this.startedAt)),
      untimed: stretches.flatMap(({ text, words }) => (words ? [] : [text])).join(" "),
      earlierImages: earlier.map(({ turn, reference: { name } }) => ({ turn, name })),
    });
    try {
      const answer = await promise;
      if (!answer.ok) throw new Error(answer.error || "The widget gave no reason.");
      const decoded = decodeWidgetChatMessage({ ...Object(answer.message), id });
      if (decoded._tag === "Failure")
        throw new Error(widgetViewInputError("message", decoded.failure));
      const message = decoded.success;
      return { message, repeated: (message.repeatImages ?? []).map(referenceOf) };
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener("abort", ended);
    }
  }
  turnAnswered(answer: TurnAnswer) {
    if (this.asked?.id !== answer.id) return;
    this.asked.settle(answer);
    this.asked = undefined;
  }
}
