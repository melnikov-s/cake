import { expect, it } from "vitest";
import type { ConversationSnapshot } from "../../../../src/contracts/conversations/conversation-data";
import { RootProjection } from "../../../../src/renderer/models/RootProjection";
import {
  applyConversationSnapshot,
  unloadTranscript,
} from "../../../../src/renderer/reducers/ConversationReducer";
import { configurationModel, configurationSnapshot } from "../chat-configuration-workflow-fixture";

const listed = [configurationModel(), configurationModel({ id: "other", name: "Other" })];
const renamed = [listed[0]!, { ...listed[1]!, name: "Renamed" }];

function setup() {
  const projection = RootProjection.create();
  const session = (id: string) => projection.projectConversation(id, "/project");
  const publish = (id: string, models: ConversationSnapshot["models"]) =>
    applyConversationSnapshot(session(id), {
      ...configurationSnapshot(id, []),
      models: structuredClone(models),
    });
  const names = (id: string) => session(id).modelOptions.map(({ name }) => name);
  return { projection, session, publish, names };
}

it("shares one catalog between sessions with equal models, whatever kind of session", () => {
  const { projection, session, publish } = setup();
  using _projection = projection;
  publish("first", listed);
  const { modelOptions } = session("first");
  for (let index = 0; index < 20; index += 1) publish(`session-${index}`, listed);
  applyConversationSnapshot(projection.discussionConversation("side", "/project"), {
    ...configurationSnapshot("side", []),
    models: listed,
  });
  expect(projection.modelCatalogs).toHaveLength(1);
  expect(session("session-19").modelOptions).toBe(modelOptions);
  expect(projection.findDiscussionConversation("side")!.modelOptions).toBe(modelOptions);
  expect(modelOptions.map(({ provider, modelId }) => `${provider}/${modelId}`)).toEqual([
    "openai/gpt-5",
    "openai/other",
  ]);
});

it("keeps differing catalogs apart and rejoins sessions whose models become equal", () => {
  const { projection, session, publish, names } = setup();
  using _projection = projection;
  publish("first", listed);
  publish("second", listed);
  publish("second", renamed);
  expect(names("first")).toEqual(["GPT-5", "Other"]);
  expect(names("second")).toEqual(["GPT-5", "Renamed"]);
  expect(projection.modelCatalogs).toHaveLength(2);

  publish("first", renamed);
  expect(session("first").modelOptions).toBe(session("second").modelOptions);

  // The first list has no session left, so the next new one replaces it.
  publish("second", [listed[0]!]);
  expect(projection.modelCatalogs).toHaveLength(2);
  expect(names("first")).toEqual(["GPT-5", "Renamed"]);
  expect(names("second")).toEqual(["GPT-5"]);
});

it("updates a catalog in place while one session uses it", () => {
  const { projection, session, publish, names } = setup();
  using _projection = projection;
  publish("first", listed);
  const options = [...session("first").modelOptions];
  publish("first", renamed);
  expect(names("first")).toEqual(["GPT-5", "Renamed"]);
  expect(session("first").modelOptions.every((option, index) => option === options[index])).toBe(
    true,
  );
});

it("lets an unloaded session go without its models and find them again", () => {
  const { projection, session, publish } = setup();
  using _projection = projection;
  publish("first", listed);
  const { modelOptions } = session("first");
  unloadTranscript(session("first"));
  expect(session("first").modelOptions).toEqual([]);
  publish("first", listed);
  expect(session("first").modelOptions).toBe(modelOptions);
});

it("offers a model once when an integration lists it twice, and still loads the chat", () => {
  const { projection, publish, names } = setup();
  using _projection = projection;
  publish("first", [listed[0]!, listed[1]!, { ...listed[0]!, name: "Again" }]);
  expect(names("first")).toEqual(["GPT-5", "Other"]);
});
