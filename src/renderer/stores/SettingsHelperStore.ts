import { Store, observable, untracked } from "r-state-tree";
import {
  HELPER_MESSAGE_LIMIT,
  HELPER_TURN_LIMIT,
  type SettingsHelperCall,
  type SettingsHelperCallResult,
  type SettingsHelperTurn,
} from "../../contracts/application/settings-helper";
import {
  HelperSettings,
  joinChanges,
  type ChangedSetting,
} from "../settings-helper/helper-settings";
import type { HelperPlace } from "../settings-helper/places";
import { ClientContext } from "./context/ClientContext";
import type { SettingsStore } from "./SettingsStore";

/** One change of his. Its settings go back together. */
export interface HelperChange {
  readonly id: string;
  readonly turnId: string;
  readonly settings: readonly ChangedSetting[];
  putBack: boolean;
  /** Why it could not go back. */
  problem: string | undefined;
}

export interface HelperTurn {
  readonly id: string;
  readonly role: "user" | "helper";
  readonly text: string;
}

/** The drawn character. Without one, for example in a test, he does his work where he stands. */
export interface HelperStage {
  /** Whether he stands at the control. Some controls only show in some situations. */
  goTo(place: HelperPlace): Promise<boolean>;
}

interface Asking {
  readonly id: string;
  readonly visit: number;
  readonly controller: AbortController;
  /** Settings that the model has seen in full. */
  readonly read: Set<string>;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
const promptValue = (text: string) => (text.length > 300 ? `${text.slice(0, 300)}…` : text);

/**
 * The little guy's conversation in one visit to Settings. It is never saved: leaving Settings
 * stops him and clears it, and what he changed stays.
 */
export class SettingsHelperStore extends Store<{
  visible(): boolean;
  settings(): SettingsStore;
  browserHost: boolean;
}> {
  open = false;
  draft = "";
  readonly turns: HelperTurn[] = observable([]);
  readonly changes: HelperChange[] = observable([]);
  /** He is at a setting, away from his conversation. */
  away = false;
  /** Controls on screen that show their change, with Undo. */
  private readonly marked = observable(new Map<string, number>());
  private asking: Asking | undefined;
  private visit = 0;
  private stage: HelperStage | undefined;
  private count = 0;

  constructor(props: SettingsHelperStore["props"]) {
    super(props);
    this.effect(() => {
      if (this.props.visible()) return;
      untracked(() => this.leave());
    });
    this.effect(() => () => this.asking?.controller.abort());
  }

  private get client() {
    return ClientContext.consume(this)!;
  }
  private get catalog() {
    return new HelperSettings(this.props.settings(), this.client, !this.props.browserHost);
  }

  get thinking() {
    return this.asking !== undefined;
  }

  /** What he changed for the last request that changed anything. */
  get latestChanges(): readonly HelperChange[] {
    const turnId = this.changes.at(-1)?.turnId;
    return this.changes.filter((change) => change.turnId === turnId && !change.putBack);
  }

  changeAt(targetId: string | undefined): HelperChange | undefined {
    return targetId === undefined
      ? undefined
      : this.latestChanges.findLast(({ settings }) =>
          settings.some(({ place }) => place?.targetId === targetId),
        );
  }

  /** Changes of the last request whose control is not on screen, so that Undo stays in reach. */
  get changesElsewhere(): readonly HelperChange[] {
    return this.latestChanges.filter(
      ({ settings }) => !settings.some(({ place }) => place && this.marked.has(place.targetId)),
    );
  }

  mark(targetId: string) {
    this.marked.set(targetId, (this.marked.get(targetId) ?? 0) + 1);
    return () => {
      const count = this.marked.get(targetId) ?? 0;
      if (count > 1) this.marked.set(targetId, count - 1);
      else this.marked.delete(targetId);
    };
  }

  attach(stage: HelperStage) {
    this.stage = stage;
    return () => {
      if (this.stage === stage) this.stage = undefined;
    };
  }

  setOpen(open: boolean) {
    this.open = open;
  }

  setDraft(draft: string) {
    this.draft = draft.slice(0, HELPER_MESSAGE_LIMIT);
  }

  stop() {
    this.asking?.controller.abort();
  }

  async ask() {
    const message = this.draft.trim();
    if (!message || this.asking || !this.props.visible()) return;
    const conversation = this.conversation();
    const asking: Asking = {
      id: crypto.randomUUID(),
      visit: this.visit,
      controller: new AbortController(),
      read: new Set(),
    };
    const { signal } = asking.controller;
    this.asking = asking;
    this.draft = "";
    this.turns.push({ id: `u${++this.count}`, role: "user", text: message });
    let reply: string;
    try {
      const settings = await this.catalog.rows(signal);
      const answer = await this.client.settingsHelper.ask(
        { askId: asking.id, message, conversation, settings },
        { signal },
      );
      if (answer._tag === "NoModel") {
        reply = `${answer.reason} You can choose one here.`;
        await this.goTo({ page: "models", targetId: "utility-model-title" }, signal);
      } else reply = answer.text;
    } catch (error) {
      reply = signal.aborted ? "Stopped." : `That didn't work: ${errorMessage(error)}`;
    }
    // Leaving Settings ended this conversation.
    if (this.asking !== asking) return;
    this.turns.push({ id: asking.id, role: "helper", text: reply });
    this.asking = undefined;
    this.away = false;
    // The answer is for the one who asked, also if they closed the conversation meanwhile.
    this.open = true;
  }

  /** Runs one tool of the request in progress. Anything else is refused. */
  async receive({
    callId,
    askId,
    call,
  }: {
    callId: string;
    askId: string;
    call: SettingsHelperCall;
  }) {
    const { asking } = this;
    const result: SettingsHelperCallResult =
      asking?.id === askId
        ? await this.run(call, asking).catch((error) => ({
            ok: false,
            text: errorMessage(error).slice(0, 2_000),
          }))
        : { ok: false, text: "The user left Settings." };
    await this.client.settingsHelper
      .respond({ callId, result }, { signal: this.signal })
      // A cancelled request has nobody left who waits for the result.
      .catch(() => undefined);
  }

  private async run(call: SettingsHelperCall, asking: Asking): Promise<SettingsHelperCallResult> {
    const { catalog } = this;
    const { signal } = asking.controller;
    switch (call.tool) {
      case "read_setting": {
        const text = JSON.stringify(await catalog.read(call.input.key, signal));
        asking.read.add(call.input.key);
        return { ok: true, text };
      }
      case "show_setting": {
        const { label, place } = await catalog.find(call.input.key, signal);
        if (!place) throw new Error(`${label} has no control in Settings. Only you can change it.`);
        const shown = await this.goTo(place, signal);
        return shown
          ? { ok: true, done: true, text: `The user sees ${label} now.` }
          : {
              ok: true,
              text: `The section is open, but ${label} doesn't show there at the moment. Tell the user what it may need first.`,
            };
      }
      case "change_setting": {
        const { key, value } = call.input;
        const { label, place, showOnly } = await catalog.find(key, signal);
        if (showOnly)
          throw new Error(`You can't change ${label} (${showOnly}). Use show_setting to open it.`);
        if (place) await this.goTo(place, signal);
        const changed = await catalog.change(key, value, { signal, read: asking.read });
        const [first, ...others] = changed;
        if (!first) return { ok: true, text: `${label} already was like that. Nothing changed.` };
        const change = this.record(changed, asking);
        const exact = JSON.stringify(first.after) === JSON.stringify(value);
        return {
          ok: true,
          // Then what he wanted to say may be wrong, so he has to look at the result first.
          done: first.key === key && others.length === 0 && exact,
          text: [
            `Change ${change.id}: ${describeChange(first)}.`,
            ...(others.length
              ? [`This changed too, tell the user: ${others.map(describeChange).join("; ")}.`]
              : []),
            ...(place ? [] : ["It has no control in Settings, so say what is different now."]),
          ].join(" "),
        };
      }
      case "change_word": {
        if (!this.props.browserHost)
          await this.goTo({ page: "voice", targetId: "setting-dictation-vocabulary" }, signal);
        const [changed] = await catalog.changeWord(call.input, signal);
        if (!changed)
          return { ok: true, text: "The vocabulary already was like that. Nothing changed." };
        const change = this.record([changed], asking);
        return {
          ok: true,
          done: catalog.vocabularyReady,
          text: `Change ${change.id}: ${describeChange(changed)}.${
            catalog.vocabularyReady
              ? ""
              : " It is saved. Say so, and that saved words start to work after the download at Custom vocabulary."
          }`,
        };
      }
      case "put_back": {
        const change = this.changes.find(({ id }) => id === call.input.change);
        if (!change) throw new Error(`There is no change ${call.input.change}.`);
        if (change.putBack) throw new Error(`${change.id} is put back already.`);
        const place = change.settings[0]?.place;
        if (place) await this.goTo(place, signal);
        await this.putBack(change, signal);
        if (change.problem) throw new Error(change.problem);
        const now = change.settings.map(({ label, beforeText, prose }) =>
          prose
            ? `${label} has its earlier text`
            : `${label} is ${JSON.stringify(promptValue(beforeText))}`,
        );
        return { ok: true, done: true, text: `Put back: ${now.join("; ")}.` };
      }
    }
  }

  /** A change that was already on its way when the user pressed Stop still gets its Undo. */
  private record(settings: readonly ChangedSetting[], asking: Asking): HelperChange {
    if (asking.visit !== this.visit) throw new Error("The user left Settings.");
    const change: HelperChange = observable({
      id: `c${this.changes.length + 1}`,
      turnId: asking.id,
      settings,
      putBack: false,
      problem: undefined,
    });
    this.changes.push(change);
    return change;
  }

  /** Undo by hand works at any time in the visit. */
  async undo(id: string) {
    const change = this.changes.find((candidate) => candidate.id === id);
    if (change && !change.putBack) await this.putBack(change, this.signal);
  }

  /** His later changes to the same settings go back with it, in one step. */
  private async putBack(change: HelperChange, signal: AbortSignal) {
    const keys = new Set(change.settings.map(({ key }) => key));
    const members = this.changes
      .slice(this.changes.indexOf(change))
      .filter(({ putBack, settings }) => !putBack && settings.some(({ key }) => keys.has(key)));
    change.problem = undefined;
    try {
      await this.catalog.restore(joinChanges(members.map(({ settings }) => settings)), signal);
      for (const member of members) member.putBack = true;
    } catch (error) {
      if (!signal.aborted) change.problem = errorMessage(error);
    }
  }

  private async goTo(place: HelperPlace, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    this.away = true;
    this.props.settings().requestTarget(place.page, place.targetId);
    const shown = (await this.stage?.goTo(place)) ?? true;
    signal.throwIfAborted();
    return shown;
  }

  private conversation(): SettingsHelperTurn[] {
    return this.turns.slice(-HELPER_TURN_LIMIT).map(({ id, role, text }) => {
      const changes = this.changes
        .filter(({ turnId }) => turnId === id)
        .map((change) =>
          `change ${change.id}${change.putBack ? ", put back since" : ""}: ${change.settings.map(describeChange).join("; ")}`.slice(
            0,
            1_000,
          ),
        );
      return {
        role,
        text: text.slice(0, HELPER_MESSAGE_LIMIT),
        ...(changes.length ? { changes: changes.slice(0, 50) } : null),
      };
    });
  }

  private leave() {
    this.visit++;
    this.asking?.controller.abort();
    this.asking = undefined;
    this.open = false;
    this.away = false;
    this.draft = "";
    this.turns.splice(0);
    this.changes.splice(0);
  }
}

const describeChange = ({ key, label, beforeText, afterText, prose }: ChangedSetting) =>
  prose
    ? `the text of ${label} (${key})`
    : `${label} (${key}) from ${JSON.stringify(promptValue(beforeText))} to ${JSON.stringify(promptValue(afterText))}`;
