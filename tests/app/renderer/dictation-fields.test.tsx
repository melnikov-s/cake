/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it } from "vitest";
import { ProjectSettingsDialog } from "../../../src/renderer/components/project-settings-dialog";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import type { DictationStore } from "../../../src/renderer/stores/DictationStore";
import { defaultLocalMcpConfiguration } from "../../../src/contracts/mcp/local-mcp";
import { installedDictationState } from "../../helpers/dictation";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

/** Focuses and clicks every field on screen; returns all of them and those dictation wrote to. */
function visitFields(dictation: DictationStore) {
  const fields = [...document.querySelectorAll<HTMLElement>("input, textarea")];
  const name = (field: HTMLElement) =>
    field.getAttribute("aria-label") ??
    (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? field.labels?.[0]?.textContent
      : undefined) ??
    field.id;
  const dictated = fields.filter((field) => {
    act(() => field.focus());
    // Clicking a switch or radio would change the page; text fields may wait for a click.
    if (!field.matches("[type=checkbox], [type=radio]")) fireEvent.click(field);
    const target = dictation.activeTargetId;
    if (target) act(() => dictation.releaseTarget(target));
    return target !== undefined;
  });
  return { visited: fields.map(name), dictated: dictated.map(name) };
}

it("has no dictation in Settings except where the microphone is tested", async () => {
  using fixture = createRendererStoreFixture({
    client: {
      dictation: {
        listVoices: async () => ({ voices: [] }),
        listVocabulary: async () => ({ revision: 0, entries: [], total: 0, nextOffset: null }),
      },
      models: { list: async () => [] },
      nonChatModels: { list: async () => [] },
      integrationPlugins: { list: async () => [{ id: "pi", name: "Pi", builtin: true }] },
      modelPresets: { list: async () => ({ presets: [] }) },
      mcpSettings: {
        get: async () => ({ scope: {}, revision: "initial", entries: [] }),
        serverGet: async () => ({
          configuration: defaultLocalMcpConfiguration(),
          runtime: { status: "disabled" },
        }),
      },
    },
  });
  const { settingsStore, dictationStore } = fixture.root;
  dictationStore.applyState(installedDictationState);
  fixture.root.appShellStore.showSettings();
  render(
    <StoreProvider store={dictationStore}>
      <SettingsPage settings={settingsStore} />
    </StoreProvider>,
  );
  const visited = new Set<string>();
  const dictated = new Set<string>();
  const pages = screen.getByLabelText<HTMLSelectElement>("Settings section");
  for (const { value } of [...pages.options]) {
    fireEvent.change(pages, { target: { value } });
    await act(async () => {});
    const result = visitFields(dictationStore);
    for (const field of result.visited) visited.add(field);
    for (const field of result.dictated) dictated.add(field);
  }
  expect([...dictated]).toEqual(["Try dictation"]);
  expect(visited.size).toBeGreaterThan(15);
  expect(visited).toContain("Search settings");
});

it("has no dictation in a project's settings, including its instructions", () => {
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/work/cake", name: "Cake" })],
  });
  const { projectSettingsStore, dictationStore } = fixture.root;
  projectSettingsStore.open("/work/cake");
  render(
    <StoreProvider store={dictationStore}>
      <ProjectSettingsDialog store={projectSettingsStore} />
    </StoreProvider>,
  );
  const { visited, dictated } = visitFields(dictationStore);
  expect(visited).toContain("Project Chat instructions");
  expect(dictated).toEqual([]);
});
