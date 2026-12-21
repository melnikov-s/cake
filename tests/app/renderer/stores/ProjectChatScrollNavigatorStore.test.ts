import { createStore, mount } from "r-state-tree";
import { expect, it } from "vitest";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import { Conversation } from "../../../../src/renderer/models/Conversation";
import { applyPartUpdate } from "../../../../src/renderer/reducers/SessionPartReducer";
import { ProjectChatScrollNavigatorStore } from "../../../../src/renderer/stores/ProjectChatScrollNavigatorStore";

const message = (entryId: string): Extract<UiPart, { kind: "text" }> => ({
  id: `entry-${entryId}-text`,
  entryId,
  kind: "text",
  role: "user",
  text: `Message ${entryId}`,
  status: "complete",
});

it("reports messages arriving beyond a detached window that had reached the end", () => {
  using model = Conversation.create({ sessionId: "project-chat:fixture" });
  using navigator = mount(createStore(ProjectChatScrollNavigatorStore, { model }));
  const olderSnapshot = message("22");
  const endOfWindow = message("23");
  navigator.window = { parts: [olderSnapshot, endOfWindow] };

  // A live snapshot can lag behind a history response. That is not a newer edge.
  applyPartUpdate(model.parts, olderSnapshot, model.sessionId);
  expect(navigator.hasNewer).toBe(false);
  applyPartUpdate(model.parts, endOfWindow, model.sessionId);
  expect(navigator.hasNewer).toBe(false);

  const incoming = message("24");
  applyPartUpdate(model.parts, { ...incoming, deliveryState: "queued" }, model.sessionId);
  expect(navigator.hasNewer).toBe(false);
  applyPartUpdate(model.parts, incoming, model.sessionId);
  expect(navigator.hasNewer).toBe(true);
  expect(navigator.window.parts.at(-1)).toEqual(endOfWindow);

  navigator.returnToRecent();
  expect(navigator.hasNewer).toBe(false);
});
