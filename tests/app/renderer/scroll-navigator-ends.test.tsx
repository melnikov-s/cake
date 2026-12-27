/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import type { LegendListRef } from "@legendapp/list/react";
import { afterEach, expect, it } from "vitest";
import { ScrollNavigator } from "../../../src/renderer/components/scroll-navigator";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

it.each([
  [0, "Start of conversation."],
  [40, "More conversation above."],
])("follows what is really scrolled away above (%i pixels)", (scrollTop, start) => {
  using fixture = createRendererStoreFixture({});
  const { todos, projectChatScrollNavigator } = fixture.root.cakeChatCollectionStore.registry.load(
    `project-chat:${"a".repeat(64)}`,
  );
  const scroller = document.createElement("div");
  scroller.innerHTML =
    '<div class="transcript-content"><div data-slot="transcript-footer"></div></div>';
  scroller.scrollTop = scrollTop;
  // Rows added above move the list's own offset, even when everything fits and nothing scrolls.
  // SAFETY: the navigator only reads the list's state and listens to it.
  const list = {
    getState: () => ({
      activeStickyIndex: 0,
      isAtStart: false,
      isAtEnd: true,
      listen: () => () => undefined,
    }),
  } as unknown as LegendListRef;
  render(
    <ScrollNavigator
      indexed={[]}
      indexedCount={0}
      local={[{ anchor: "m1", newest: "m1", todoId: undefined, title: "Topic" }]}
      activeRows={[{ rowIndex: 0, index: 0 }]}
      todos={todos}
      navigator={projectChatScrollNavigator}
      listRef={{ current: list }}
      scroller={scroller}
      lastItemKey="m1"
      lastStickyIndex={0}
      hasEarlier={false}
      hasNewer={false}
      onReaderScroll={{ current: undefined }}
      onJump={() => undefined}
    />,
  );
  expect(
    screen.getByRole("navigation", { name: "Scroll Navigator" }).getAttribute("aria-description"),
  ).toContain(start);
});
