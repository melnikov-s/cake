import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Locator } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { createSessionInProject } from "./fixtures/workspace-navigation";
import { chooseNextNativeMenuItem, chosenNativeMenuLabels } from "./fixtures/native-menu";
import type { ComposerInputElement } from "../../src/renderer/lib/composer-input-element";
import { readStateDocument } from "../helpers/state-document";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("shared model and session reference pickers preserve composer input and focus", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-model-picker-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "model-picker-session";
  const timestamp = new Date(0).toISOString();
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
  ]);
  await writeFile(join(userData, "window-state.json"), windowState({ project, sessionId }));
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: project,
          name: "project",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
      modelPresets: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Fixture preset",
          provider: "picker-fixture-provider",
          modelId: "fixture-model",
          thinkingLevel: "off",
          fastMode: false,
        },
      ],
    }),
  );
  const model = {
    id: "fixture-model",
    name: "Fixture model",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32000,
    maxTokens: 1024,
  };
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "picker-fixture-provider": {
          baseUrl: "http://127.0.0.1:1/v1",
          apiKey: "fixture-key",
          api: "openai-completions",
          models: [model],
        },
        "picker-locked-provider": {
          baseUrl: "http://127.0.0.1:1/v1",
          api: "openai-completions",
          models: [{ ...model, name: "Locked fixture model" }],
        },
      },
    }),
  );

  // Restore a loaded conversation rather than racing the empty project's
  // staged-session initialization and its deferred composer-focus request.
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      { type: "session_info", id: "source-name", parentId: null, timestamp, name: "Picker source" },
      {
        type: "model_change",
        id: "fixture-model",
        parentId: null,
        timestamp,
        provider: "picker-fixture-provider",
        modelId: "fixture-model",
      },
      {
        type: "message",
        id: "fixture-prompt",
        parentId: "fixture-model",
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Model picker fixture ready" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );

  const moveDestination = "move-draft-destination";
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${moveDestination}.jsonl`),
    [
      { type: "session", version: 3, id: moveDestination, timestamp, cwd: project },
      {
        type: "session_info",
        id: "destination-name",
        parentId: null,
        timestamp,
        name: "Draft destination",
      },
      {
        type: "message",
        id: "destination-prompt",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Draft destination fixture" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );

  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    // This fixture owns reference behavior, not startup navigation restoration.
    const openSession = async (title: string) => {
      await page.getByRole("button", { name: "Search sessions", exact: true }).click();
      const search = page.getByRole("dialog", { name: "Search sessions" });
      await search.getByRole("combobox").pressSequentially(title);
      await search.getByRole("option", { name: new RegExp(title) }).click();
    };
    await openSession("Picker source");
    const originalPrompt = page
      .getByRole("article")
      .getByText("Model picker fixture ready", { exact: true });
    await expect(originalPrompt).toBeVisible();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    const composerValue = () => composer.evaluate((element: ComposerInputElement) => element.value);
    // Real keyboard input only: replace the draft by selecting all and typing, and select
    // with Shift+Arrow before a real right-click opens the native menu.
    const typeDraft = async (text: string) => {
      // Click the composer's empty end, never a reference chip inside the draft.
      const box = (await composer.boundingBox())!;
      await composer.click({ position: { x: box.width - 12, y: box.height / 2 } });
      await expect(composer).toBeFocused();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
      if (text) await page.keyboard.type(text);
      await expect.poll(composerValue).toBe(text);
    };
    const selectInDraft = async (draft: string, start: number, end: number) => {
      for (let index = draft.length; index > end; index -= 1)
        await page.keyboard.press("ArrowLeft");
      for (let index = end; index > start; index -= 1) await page.keyboard.press("Shift+ArrowLeft");
    };
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await expect(composer).toBeFocused();
    // Shared slash completion must still restore a writable, correctly placed caret.
    await composer.pressSequentially("/mod");
    await expect(page.getByRole("listbox", { name: "Slash commands" })).toBeVisible();
    await composer.press("Tab");
    await expect(composer).toHaveValue("/model ");
    await expect(composer).toBeFocused();
    await page.keyboard.type("fixture");
    await expect(composer).toHaveValue("/model fixture");
    const preview = page.locator('[data-chat-picker-preview][aria-label="Model reference"]');
    await typeDraft("Keep this draft");
    await selectInDraft("Keep this draft", 5, 9);
    await page.keyboard.press("Shift+Digit3");
    await expect(preview).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Keep # draft");
    await page.keyboard.press("t");
    await expect(preview).toBeHidden();
    await page.keyboard.press("a");
    await page.keyboard.press("g");
    await expect(composer).toHaveValue("Keep #tag draft");
    await expect(composer).toBeFocused();

    await typeDraft("Keep # and selection");
    await selectInDraft("Keep # and selection", 11, 20);
    await page.keyboard.press("Shift+Digit3");
    await expect(preview).toBeVisible();
    await page.keyboard.down("Shift");
    await page.keyboard.up("Shift");
    await expect(preview).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("model-shortcut-preview.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Tab");
    const shortcutSearch = page.getByLabel("Search presets and models");
    await expect(shortcutSearch).toBeFocused();
    await expect(composer).toHaveValue("Keep # and selection");
    await page.keyboard.press("Escape");
    await expect(shortcutSearch).toBeHidden();
    await expect(composer).toBeFocused();
    await expect
      .poll(() =>
        composer.evaluate((element: ComposerInputElement) => [
          element.selectionStart,
          element.selectionEnd,
        ]),
      )
      .toEqual([11, 20]);

    // Without Tab, the search field gets native focus on press, before click.
    const reference = page.getByRole("dialog", { name: "Model reference" });
    const pressPreviewControl = async (control: Locator) => {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();
    };
    await typeDraft("Search here");
    await page.keyboard.press("Shift+Digit3");
    await expect(preview).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Search here#");
    await pressPreviewControl(preview.getByLabel("Search presets and models"));
    await expect(shortcutSearch).toBeFocused();
    await page.mouse.up();
    await page.keyboard.type("Fixture preset");
    await expect(shortcutSearch).toHaveValue("Fixture preset");
    await expect(reference.getByRole("button", { name: /Fixture preset/ })).toBeVisible();
    await expect(reference.getByRole("button", { name: /^Fixture model/ })).toHaveCount(0);
    await expect(composer).toHaveValue("Search here");
    await page.screenshot({
      path: test.info().outputPath("model-shortcut-pointer-search.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(reference).toBeHidden();
    await expect(composer).toBeFocused();

    // An outside press still dismisses the passive preview without consuming a literal #.
    await page.keyboard.press("Shift+Digit3");
    await expect(preview).toBeVisible();
    await originalPrompt.click();
    await expect(preview).toBeHidden();
    await expect(composer).toHaveValue("Search here#");

    await typeDraft("");
    // Verify a real draft survives every keyboard/mouse model-picker interaction.
    await composer.pressSequentially("Pending first prompt");
    await expect(composer).toHaveValue("Pending first prompt");
    await expect(composer).toBeFocused();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    const configuration = page.getByRole("button", { name: "Model configuration" });
    await configuration.click();
    const dialog = page.getByRole("dialog", { name: "Model configuration" });
    await expect(dialog).toBeVisible();
    const search = page.getByLabel("Search presets and models");
    const fixtureSearchHit = "Fixture model picker-fixture-provider/fixture-model";
    const change = dialog.getByRole("button", { name: /Change model/ });
    await expect(search.or(change)).toBeVisible();
    if (await change.isVisible()) await change.click();
    await expect(search).toBeFocused();
    await search.pressSequentially("Fixture");
    await expect(search).toHaveValue("Fixture");
    await expect(search).toBeFocused();
    await expect(dialog.getByRole("button", { name: /^Fixture preset / })).toBeVisible();
    await expect(dialog.getByRole("button", { name: fixtureSearchHit, exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Locked fixture model/ })).toHaveCount(0);
    await search.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(configuration).toBeFocused();
    // Closing returns focus to the button, which Enter reopens from the keyboard.
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(configuration).toBeFocused();

    // A mouse reopen uses the current catalog; selecting and applying a
    // model does not cause another load or lose the deferred local choice.
    await configuration.click();
    if (await change.isVisible()) await change.click();
    await search.click();
    await search.pressSequentially("Fixture model");
    await dialog.getByRole("button", { name: fixtureSearchHit, exact: true }).click();
    await dialog.getByLabel("Effort", { exact: true }).selectOption("high");
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(configuration).toContainText("Fixture model");
    await expect(configuration).toContainText("High");

    // Applying moves focus on; reopen and close with the pointer so Space can reopen it.
    await configuration.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(configuration).toBeFocused();
    await page.keyboard.press("Space");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Effort", { exact: true })).toHaveValue("high");
    await change.click();
    await search.pressSequentially("Fixture preset");
    await expect(search).toHaveValue("Fixture preset");
    await expect(search).toBeFocused();
    await dialog.getByRole("button", { name: /^Fixture preset / }).click();
    await expect(dialog).toBeHidden();
    await expect(configuration).toContainText("Fixture preset");

    await composer.click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Pending first prompt");
    await composer.pressSequentially(" retained");
    await expect(composer).toHaveValue("Pending first prompt retained");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();

    // A real right-click opens Cake's native composer menu; the shared chooser picks an item
    // in place of the OS popup that hidden test windows cannot drive.
    // The pointer goes where the caret or selection is painted, as a user right-clicks the
    // place to insert; past the end of the text it lands in the composer's empty area.
    const chooseFromComposerMenu = async (label: string) => {
      await chooseNextNativeMenuItem(application, label);
      const painted = await page.evaluate(() => {
        const selection = getSelection();
        if (!selection?.rangeCount) return undefined;
        const range = selection.getRangeAt(0);
        const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
        if (!rect.height) return undefined;
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      if (painted) await page.mouse.click(painted.x, painted.y, { button: "right" });
      else await composer.click({ button: "right" });
    };
    const sessions = page.getByRole("dialog", { name: "Session reference" });
    let projectExpanded = false;
    // The first insertion swaps the textarea for the atomic-token editor. Type
    // immediately, before reopening/editing a chip can accidentally repair focus.
    for (const { draft, start, end } of [
      { draft: "", start: 0, end: 0 },
      { draft: "Before", start: 6, end: 6 },
      { draft: "Before after", start: 7, end: 7 },
      { draft: "Before replace after", start: 7, end: 14 },
    ]) {
      await typeDraft(draft);
      await selectInDraft(draft, start, end);
      await chooseFromComposerMenu("Insert session reference");
      await expect(sessions).toBeVisible();
      if (!projectExpanded) {
        // No highlighted destination: projects start collapsed; the hand expansion is kept on reopen.
        await sessions.getByRole("button", { name: "Expand project", exact: true }).click();
        projectExpanded = true;
      }
      await sessions.locator(`[data-session-id="${moveDestination}"]`).getByRole("button").click();
      await expect(sessions).toBeHidden();
      await expect(composer).toBeFocused();
      await page.keyboard.type("typed");
      const token = `[Session](cake://session/${moveDestination})`;
      await expect
        .poll(composerValue)
        .toBe(draft.slice(0, start) + token + " typed" + draft.slice(end).replace(/^ /, ""));
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    }
    await typeDraft("Pending first prompt retained");
    await chooseFromComposerMenu("Insert session reference");
    await expect(sessions).toBeVisible();
    const labels = await chosenNativeMenuLabels(application);
    const modelEntry = labels.indexOf("Insert model reference");
    expect(modelEntry).toBeGreaterThan(-1);
    expect(labels[modelEntry + 1]).toBe("Insert session reference");
    const selection = await composer.evaluate((element: HTMLTextAreaElement) => ({
      start: element.selectionStart,
      end: element.selectionEnd,
    }));
    await sessions.getByRole("button", { name: "Collapse project", exact: true }).click();
    await expect(sessions.locator(`[data-session-id="${sessionId}"]`)).toHaveCount(0);
    await sessions.getByRole("button", { name: "Expand project", exact: true }).click();
    await expect(sessions.locator(`[data-session-id="${sessionId}"]`)).toBeVisible();
    // Choose a different chat through the shared menu; this must insert, never navigate.
    await sessions.locator(`[data-session-id="${moveDestination}"]`).getByRole("button").click();
    await expect(sessions).toBeHidden();
    await expect(composer).toBeFocused();
    const linked = await composerValue();
    const sessionChip = composer.getByRole("button", {
      name: "Edit session reference: Draft destination",
      exact: true,
    });
    await expect(sessionChip).toHaveText("Draft destination");
    await expect(sessionChip).toHaveAttribute("aria-haspopup", "dialog");
    await expect(sessionChip.locator("svg")).toHaveCount(1);
    await sessionChip.click();
    await expect(sessions).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sessions).toBeHidden();
    await expect.poll(composerValue).toBe(linked);
    await expect(sessionChip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sessions).toBeVisible();
    await sessions.locator(`[data-session-id="${sessionId}"]`).getByRole("button").click();
    await expect(
      composer.getByRole("button", { name: "Edit session reference: Picker source", exact: true }),
    ).toBeVisible();
    await expect.poll(composerValue).toBe(linked.replace(moveDestination, sessionId));
    await expect(composer).toBeFocused();
    // Space follows the same native button activation convention as Enter.
    const changedChip = composer.getByRole("button", {
      name: "Edit session reference: Picker source",
      exact: true,
    });
    // Dismissing a chip's picker returns focus to that chip.
    await changedChip.click();
    await expect(sessions).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sessions).toBeHidden();
    await expect(changedChip).toBeFocused();
    await page.keyboard.press("Space");
    await expect(sessions).toBeVisible();
    await sessions.locator(`[data-session-id="${moveDestination}"]`).getByRole("button").click();
    await expect(composer).toBeFocused();
    const prefix = "Pending first prompt retained".slice(0, selection.start);
    const suffix = "Pending first prompt retained".slice(selection.end);
    const link = linked.slice(prefix.length, linked.length - suffix.length);
    expect(link).toMatch(/^\[Session\]\(cake:\/\/session\/[^\s)]+\) ?$/);
    expect(linked).toBe(prefix + link + suffix);
    await composer.pressSequentially(" session retained");
    await expect.poll(composerValue).toBe(prefix + link + " session retained" + suffix);
    await expect(originalPrompt).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    const draftWithLink = await composerValue();
    await chooseFromComposerMenu("Insert session reference");
    await expect(sessions).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sessions).toBeHidden();
    await expect(composer).toBeFocused();
    await expect.poll(composerValue).toBe(draftWithLink);
    await chooseFromComposerMenu("Insert session reference");
    await expect(sessions).toBeVisible();
    await configuration.click();
    await expect(sessions).toBeHidden();
    await expect(composer).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(composerValue).toBe(draftWithLink);
    await typeDraft("Pending first prompt retained");

    // The editor remains token-capable after clearing the earlier references.
    // Capture the intended selection before the picker moves DOM focus away.
    await selectInDraft("Pending first prompt retained", 8, 13);
    await chooseFromComposerMenu("Insert model reference");
    await expect(reference).toBeVisible();
    const insertionPoint = 8;
    const selectionEnd = 13;
    await reference.getByRole("button", { name: /Fixture preset/ }).click();
    const richInput = page.getByRole("combobox", { name: "Message", exact: true });
    const chip = richInput.getByRole("button", { name: /Edit model reference/ });
    await expect(chip).toContainText("Fixture preset");
    await expect(richInput).toBeFocused();
    await expect
      .poll(() => richInput.evaluate((element) => Reflect.get(element, "selectionStart")))
      .toBeGreaterThan(30);
    await richInput.pressSequentially(" inserted");
    await expect(richInput).toContainText(" inserted");
    await expect(configuration).toContainText("Fixture preset");
    await chip.click();
    await expect(reference).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reference).toBeHidden();
    await expect(chip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(reference).toBeVisible();
    await reference.getByLabel("Effort", { exact: true }).selectOption("high");
    await reference.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(chip).toContainText("high");
    // This edits only the reference, not the active configuration.
    await expect(configuration).not.toContainText("High");
    const canonical = await richInput.evaluate(
      (element) => Reflect.get(element, "value") as string,
    );
    expect(canonical).toContain('"thinkingLevel":"high"');
    expect(canonical).toContain('"fastMode":false');
    expect(canonical).toContain('"preset":{"id":"00000000-0000-4000-8000-000000000001"}');
    const token = canonical.match(/<cake-model>.*?<\/cake-model>/)![0];
    const original = "Pending first prompt retained";
    expect(canonical).toBe(
      `${original.slice(0, insertionPoint)}${token} inserted${original.slice(selectionEnd)}`,
    );

    await richInput.click();
    await richInput.press("End");
    await page.keyboard.press("Shift+Digit3");
    await expect(preview).toBeVisible();
    await expect(richInput).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(shortcutSearch).toBeFocused();
    await page.keyboard.type("fixture-model");
    await expect(shortcutSearch).toHaveValue("fixture-model");
    await expect.poll(composerValue).toBe(canonical);
    await page.keyboard.press("Tab");
    await expect(reference.getByRole("button", { name: /Fixture preset/ })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      reference.getByRole("button", { name: fixtureSearchHit, exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await reference.getByLabel("Effort", { exact: true }).selectOption("high");
    await reference.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(richInput.getByRole("button", { name: /Edit model reference/ })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const sentChips = page.locator('[data-slot="message-content"] [data-slot="model-reference"]');
    await expect(sentChips).toHaveCount(2);
    await expect(sentChips.first()).not.toHaveRole("button");
    await page.reload();
    await openSession("Picker source");
    await expect(sentChips).toHaveCount(2);
    const sentMessage = page
      .locator("article")
      .filter({ has: page.locator('[data-slot="model-reference"]') })
      .last();
    await sentMessage.hover();
    const markdownToggle = sentMessage.getByRole("button", {
      name: "Render as Markdown",
      exact: true,
    });
    await expect(markdownToggle).toBeVisible();
    await markdownToggle.click();
    await expect(sentChips).toHaveCount(2);
    await page.reload();
    await openSession("Picker source");
    await expect(sentChips).toHaveCount(2);

    // Pressing a visible preset neither dismisses the picker nor selects early.
    // The native click on release uses the same inline-insertion path as Tab.
    await typeDraft("Use old now");
    await selectInDraft("Use old now", 4, 7);
    await page.keyboard.press("Shift+Digit3");
    await expect(preview).toBeVisible();
    // A sent reference can leave the rich editor mounted after reload. Both
    // editors expose the canonical draft, but only a textarea supports toHaveValue.
    await expect.poll(composerValue).toBe("Use # now");
    await pressPreviewControl(preview.getByText("Fixture preset", { exact: true }));
    await expect(reference.getByRole("button", { name: /Fixture preset/ })).toBeFocused();
    await expect.poll(composerValue).toBe("Use old now");
    await page.mouse.up();
    await expect(reference).toBeHidden();
    await expect(chip).toContainText("Fixture preset");
    await expect(composer).toBeFocused();
    await page.keyboard.type(" and review ");
    const pickedDraft = await composerValue();
    expect(pickedDraft).toMatch(/^Use <cake-model>.*<\/cake-model> and review old now$/);
    expect(pickedDraft).toContain('"preset":{"id":"00000000-0000-4000-8000-000000000001"}');
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();

    // Move the whole composer (not just its selection) through native RPC and
    // the shared destination popover. This must navigate without submitting.
    const movingInput = page.getByRole("combobox", { name: "Message", exact: true });
    // Start this independent routing phase with an explicit draft, not a restored one.
    await typeDraft("A draft to move, not send");
    await chooseFromComposerMenu("Move draft to session…");
    const destinations = page.getByRole("dialog", { name: "Move draft to session" });
    await expect(destinations).toBeVisible();
    await destinations.getByRole("button", { name: "Expand project", exact: true }).click();
    await expect(destinations.locator(`[data-session-id="${sessionId}"]`)).toHaveCount(0);
    await destinations
      .locator(`[data-session-id="${moveDestination}"]`)
      .getByRole("button")
      .click();
    await expect(destinations).toBeHidden();
    await expect(page.getByText("Draft moved", { exact: true })).toBeVisible();
    await expect(movingInput).toHaveValue("A draft to move, not send");
    await expect(movingInput).toBeFocused();
    await movingInput.pressSequentially(" and review");
    await expect(movingInput).toHaveValue("A draft to move, not send and review");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect(
      page.getByRole("article").getByText("Draft destination fixture", { exact: true }),
    ).toBeVisible();
    // Later edits must not be erased by Undo.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(
      page.getByText("Cannot undo because a draft changed. Both drafts were left untouched."),
    ).toBeVisible();
    await page.reload();
    await openSession("Draft destination");
    await expect(movingInput).toHaveValue("A draft to move, not send and review");
    await expect(
      page
        .locator(".transcript")
        .getByText("A draft to move, not send and review", { exact: true }),
    ).toHaveCount(0);

    // A new destination is saved before it has a Pi transcript.
    const sessionFiles = await readdir(sessionDirectory);
    await chooseFromComposerMenu("Move draft to session…");
    const plus = destinations.getByRole("button", {
      name: "Move draft to a new session in project",
    });
    await expect(plus).toBeVisible();
    await test.info().attach("move-draft-picker", {
      body: await destinations.screenshot({
        path: test.info().outputPath("move-draft-picker.png"),
      }),
      contentType: "image/png",
    });
    await plus.click();
    await expect(
      page
        .getByRole("navigation", { name: "Conversation identity" })
        .getByRole("button", { name: "New chat", exact: true }),
    ).toBeVisible();
    await expect(movingInput).toHaveValue("A draft to move, not send and review");
    await expect(movingInput).toBeFocused();
    const windowStatePath = join(userData, "window-state.json");
    const newSessionId = async () => {
      const { data } = JSON.parse(await readFile(windowStatePath, "utf8"));
      const pending = data.children.sessionRegistry.children.pendingSessions;
      return Object.keys(pending?.state?.sessionsById ?? {}).at(-1);
    };
    await expect.poll(newSessionId).toBeTruthy();
    const created = (await newSessionId())!;
    const state = await readStateDocument(join(cakeHome, "state", "application.json"));
    const [owner] = (state.data ?? state).projects;
    expect(owner.path).toBe(project);
    expect(JSON.stringify(owner.todos ?? {})).not.toContain(created);
    const files = await readdir(join(cakeHome, "state"));
    if (files.includes("session-families.json")) {
      const family = await readStateDocument(join(cakeHome, "state", "session-families.json"));
      expect(JSON.stringify(family.data.passiveNotices ?? [])).not.toContain(created);
    }
    expect(await readdir(sessionDirectory)).toEqual(sessionFiles);
    await page.reload();
    await createSessionInProject(page, /^project(?: |$)/i);
    await expect(movingInput).toHaveValue("A draft to move, not send and review");
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
