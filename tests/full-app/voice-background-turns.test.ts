import { waitFor } from "@testing-library/react";
import { createStore, mount } from "r-state-tree";
import { expect, it, onTestFinished, vi } from "vitest";
import type { SpeechOutputCommands } from "../../src/renderer/client/Client";
import type { Conversation } from "../../src/renderer/models/Conversation";
import type * as ConversationReducer from "../../src/renderer/reducers/ConversationReducer";
import {
  conversationModeTarget,
  ConversationModeStore,
} from "../../src/renderer/stores/ConversationModeStore";
import { defaultSpeechInputPreferences } from "../../src/utils/speech-input-settings";
import { speechOutputSettings } from "../helpers/speech-output";
import { composer, launch, received, run, shows, showsInBackground } from "./harness/memory";
import { openProjectChat } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

/** The conversations of the window, as its observers fill them from the backend. */
const models = vi.hoisted(() => new Map<string, Conversation>());
vi.mock(
  import("../../src/renderer/reducers/ConversationReducer"),
  async (load): Promise<typeof ConversationReducer> => {
    const reducer = await load();
    return {
      ...reducer,
      applyConversationUpdate(model, update) {
        models.set(model.sessionId, model);
        reducer.applyConversationUpdate(model, update);
      },
    };
  },
);

/**
 * Voice mode on a chat that the backend streams. Only the microphone, the speech engine and the
 * speaker are stand-ins, because this Cake has none.
 */
async function listenTo(model: Conversation) {
  const spoken: string[] = [];
  const speech: Pick<SpeechOutputCommands, "synthesize" | "trace"> = {
    synthesize: async ({ text }, consume) => {
      spoken.push(text);
      await consume({ encoding: "pcm_s16le", sampleRate: 24000, pcm: "AAA=" });
    },
    trace: async () => {},
  };
  const store = mount(
    createStore(ConversationModeStore, {
      preferences: { values: defaultSpeechInputPreferences },
      speech,
      hearing: {
        backlogSamples: 128_000,
        prepare: async () => {},
        release: async () => {},
        recognize: async () => ({ text: "" }),
        open: async () => ({
          stop: () => {},
          finish: async () => {},
          discardPending: async () => {},
          unheard: 0,
          takeUnheard: () => [],
          undecided: false,
        }),
      },
      playback: {
        start: async () => {},
        enqueue: async () => {},
        drain: async () => {},
        stop: () => {},
      },
      postProcess: async (text) => text,
      speechEnd: {
        enabled: () => false,
        judge: async () => {
          throw new Error("No model judges speech here");
        },
        onPaused: () => {},
      },
      textProcessingMode: () => "raw",
      settings: () => speechOutputSettings(),
      enabled: () => true,
      onError: (message) => {
        throw new Error(message);
      },
      activeSessionId: () => model.sessionId,
      suspendDictation: async () => {},
      canReleaseRecognition: () => true,
    }),
  );
  onTestFinished(() => store[Symbol.dispose]());
  const target = conversationModeTarget({
    sessionId: model.sessionId,
    parts: () => model.uiParts,
    busy: () => model.streaming || model.activeTurnIds.length > 0,
    composer: () => ({ draft: "", setDraft: () => {}, submit: async () => false }),
    canEnter: () => true,
  });
  expect(await store.enter(target)).toBe(true);
  return spoken;
}

it("speaks what the chat shows and nothing of a background turn that it minimizes", async () => {
  const cake = await startCake();
  await openProjectChat(cake);
  const field = await composer("Message Project Chat");
  const model = await waitFor(() => {
    const chat = [...models.values()].find(({ sessionId }) => sessionId.startsWith("project-chat"));
    expect(chat?.transcriptCurrent).toBe(true);
    return chat!;
  });
  const spoken = await listenTo(model);
  /** Until the window has this text while the agent still writes. */
  const streams = (text: string) =>
    waitFor(() =>
      expect(model.uiParts).toContainEqual(
        expect.objectContaining({ role: "assistant", text: expect.stringContaining(text) }),
      ),
    );

  await cake.user.type(field, "Inspect the mosaic{Enter}");
  const task = "Count mosaic tiles.";
  const first = await cake.model.nextTurn();
  first.say("[[cake:ack]] I'll have the tiles counted.\n");
  const start = await run(cake, first, "memory.set-subject", { newTopic: "Inspect the mosaic" });
  const topicId = /\btopic-[a-z0-9]+\b/.exec(received(start))?.[0];
  const { parent, worker } = await launch(cake, start, "subagents.start", { task }, task);
  parent.say("[[cake:display]] The count is running.").end();
  await shows("The count is running.");
  const lead = ["I'll have the tiles counted."];
  await waitFor(() => expect(spoken).toEqual(lead));

  worker.say("Seven mosaic tiles.").end();
  const report = await cake.model.nextTurn();
  expect(received(report)).toContain("Seven mosaic tiles.");
  report.say("I read the report. It has a number. ");
  await streams("It has a number.");
  const listed = await run(cake, report, "projects.list", {});
  listed.say("[[cake:answer]] The count is filed. ");
  await streams("The count is filed.");
  listed.say("Nothing else is open.").end();

  // The agent neither showed nor flagged the report, so Cake asks once.
  const reminder = await cake.model.nextTurn();
  expect(received(reminder)).toContain("No user message and no new report");
  expect(spoken).toEqual(lead);
  reminder.say("I'll show it. ");
  await streams("I'll show it.");
  const shown = await run(cake, reminder, "messages.show-result", { topicId });
  shown.say("[[cake:result]] The mosaic has seven tiles. All are blue.\nCounted twice.");
  await streams("Counted twice.");
  expect(spoken).toEqual(lead);
  shown.end();
  const result = [...lead, "The mosaic has seven tiles. All are blue."];
  await waitFor(() => expect(spoken).toEqual(result));
  await showsInBackground(cake, "I read the report. It has a number.");

  await cake.user.type(await composer("Message Project Chat"), "Thanks{Enter}");
  (await cake.model.nextTurn()).say("You're welcome.").end();
  await waitFor(() => expect(spoken).toEqual([...result, "You're welcome."]));
});
