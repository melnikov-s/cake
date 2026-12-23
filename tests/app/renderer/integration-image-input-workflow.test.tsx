/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import type { ModelOption } from "../../../src/contracts/conversations/session-contract";
import { imageInputUnsupportedMessage } from "../../../src/contracts/models/model-input";
import type { Client } from "../../../src/renderer/client/Client";
import { renderChatSurface } from "./chat-surface-workflow-fixture";
import { configurationModel } from "./chat-configuration-workflow-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

const pi = { id: "pi", name: "Pi", builtin: true };
const plugin = {
  id: "scripted",
  name: "Scripted",
  builtin: false,
  capabilities: { attachments: true },
};
const textModel = configurationModel({ integration: plugin.id, id: "text", name: "Text model" });
const visionModel = configurationModel({
  integration: plugin.id,
  id: "vision",
  name: "Vision model",
  input: ["text", "image"],
});
const image = { kind: "image" as const, name: "shot.png", mimeType: "image/png", data: "cGl4" };
const notes = { kind: "text" as const, name: "notes.txt", text: "notes" };
const pasteImage = () =>
  fireEvent.paste(screen.getByRole("combobox"), {
    clipboardData: {
      getData: () => "",
      files: [new File(["pixels"], "shot.png", { type: "image/png" })],
      items: [],
    },
  });

function liveSession(
  model: ModelOption | undefined,
  capabilities: ConversationSnapshot["integrationCapabilities"],
  integration: string | null = plugin.id,
) {
  const turnId = TurnId.make("10000000-0000-4000-8000-000000000001");
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => turnId);
  const surface = renderChatSurface({
    snapshot: {
      ...(integration ? { integration, integrationCapabilities: capabilities } : null),
      ...(model ? { model: { provider: model.provider, id: model.id, name: model.name } } : null),
    },
    client: {
      integrationPlugins: { list: async () => [pi, plugin] },
      models: { list: async () => [textModel, visionModel] },
      sessionChats: { prompt },
    },
  });
  const conversation = surface.root.sessionRegistry.load("chat-surface", "/project");
  return {
    ...surface,
    prompt,
    config: conversation.conversationSessionStore.configurationStore,
    draft: conversation.conversationSessionStore.composerStore.draftStore,
  };
}

describe("integration model image input", () => {
  it("a text-only model keeps text and file attachments but refuses pasted and submitted images", async () => {
    using f = liveSession(textModel, plugin.capabilities);
    await act(() => f.root.modelCatalogStore.reload());
    expect(f.config.supportsAttachments).toBe(true);
    expect(f.config.supportsImageAttachments).toBe(false);
    expect(f.chat.canPasteText).toBe(true);
    expect(f.chat.canAnnotate).toBe(true);
    expect(f.chat.canPasteImages).toBe(false);

    pasteImage();
    expect(await screen.findByText(imageInputUnsupportedMessage)).toBeTruthy();
    expect(f.draft.attachments).toEqual([]);

    // Images from other entry points (screen capture, moved drafts) are refused before submit.
    act(() => f.draft.appendAttachments([notes, image]));
    await f.user.type(screen.getByRole("combobox"), "look");
    await f.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(f.draft.attachments.map((item) => item.kind)).toEqual(["text", "image"]),
    );
    expect(screen.getByText(imageInputUnsupportedMessage)).toBeTruthy();
    expect(f.prompt).not.toHaveBeenCalled();

    act(() => f.draft.removeAttachment(1));
    await f.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    expect(f.prompt.mock.calls[0]?.[0].attachments).toEqual([notes]);
  });

  it("an image model accepts pasted and submitted images", async () => {
    using f = liveSession(visionModel, plugin.capabilities);
    await act(() => f.root.modelCatalogStore.reload());
    expect(f.config.supportsImageAttachments).toBe(true);
    expect(f.chat.canPasteImages).toBe(true);
    pasteImage();
    await waitFor(() => expect(f.draft.attachments.map((item) => item.kind)).toEqual(["image"]));
    act(() => f.draft.appendAttachments([notes]));
    await f.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(f.prompt).toHaveBeenCalledOnce());
    expect(f.prompt.mock.calls[0]?.[0].attachments.map((item) => item.kind)).toEqual([
      "image",
      "text",
    ]);
  });

  it("without the attachments capability every attachment entry point stays closed", async () => {
    using f = liveSession(visionModel, {});
    await act(() => f.root.modelCatalogStore.reload());
    expect(f.config.supportsAttachments).toBe(false);
    expect(f.config.supportsImageAttachments).toBe(false);
    expect(f.chat.canPasteText).toBe(false);
    expect(f.chat.canPasteImages).toBe(false);
    expect(f.chat.rejectsPastedImages).toBe(false);
    expect(f.chat.canAnnotate).toBe(false);
  });

  it("built-in Pi keeps accepting images regardless of the integration catalog", async () => {
    using f = liveSession(configurationModel(), undefined, null);
    await act(() => f.root.modelCatalogStore.reload());
    expect(f.config.integration).toBe("pi");
    expect(f.config.supportsImageAttachments).toBe(true);
    expect(f.chat.canPasteImages).toBe(true);
    expect(f.chat.rejectsPastedImages).toBe(false);
  });

  it.each([
    ["the default model accepts images", visionModel.id, true],
    ["the default model is text-only", textModel.id, false],
    ["no default is declared and some models are text-only", undefined, false],
  ])("an unsent Integration default resolves image input when %s", async (_, modelId, accepts) => {
    const defaults = modelId ? { provider: visionModel.provider, modelId } : undefined;
    using f = createRendererStoreFixture({
      projects: [projectRecord({ path: "/project" })],
      client: {
        integrationPlugins: { list: async () => [pi, plugin] },
        models: {
          list: async () =>
            [textModel, visionModel].map((model) => (defaults ? { ...model, defaults } : model)),
        },
      },
    });
    await f.root.modelCatalogStore.ensureLoaded();
    const session = f.root.sessionRegistry.pendingSessions.prepareStaged("/project", "draft");
    const config = session.conversationSessionStore.configurationStore;
    await config.selectConfiguration({
      integration: plugin.id,
      provider: "",
      modelId: "",
      thinkingLevel: "off",
      fastMode: false,
    });
    expect(config.effectiveConfiguration).toMatchObject({
      integration: plugin.id,
      provider: "",
      modelId: "",
    });
    expect(config.supportsAttachments).toBe(true);
    expect(config.supportsImageAttachments).toBe(accepts);
    expect(session.conversationSessionStore.chatStore.canPasteImages).toBe(accepts);
  });
});
