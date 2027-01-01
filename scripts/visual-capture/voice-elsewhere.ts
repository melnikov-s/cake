import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { VoiceDevice } from "../../src/contracts/speech/voice-mode-data.ts";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations.ts";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation.ts";

/** A Project Chat that is in voice mode on another device. A second connection to the real server holds it. */
export const browserVoiceElsewhereScenario = {
  name: "browser-voice-elsewhere",
  description:
    "A Project Chat with a long project name while another device has voice mode, and after it was ended from here",
  states: ["default", "draft", "ended"],
} as const;

const projectName =
  "Customer onboarding, identity verification and account recovery for the European launch";

let chatId = "";

export async function seedVoiceElsewhere(paths: { cakeHome: string; project: string }) {
  chatId = projectChatSessionId(paths.project);
  const file = join(paths.cakeHome, "state", "application.json");
  const application = JSON.parse(await readFile(file, "utf8"));
  application.projects[0].name = projectName;
  await writeFile(file, JSON.stringify(application));
}

/**
 * Turns voice mode on for this chat as another device does, over a connection of its own. What ends
 * it arrives in `voiceModeOver`.
 */
async function holdElsewhere(page: Page, sessionId: string, device: VoiceDevice) {
  await page.evaluate(
    ([sessionId, device]) => {
      const socket = new WebSocket(`${location.origin.replace("http", "ws")}/rpc`);
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            _tag: "Request",
            id: "1",
            tag: "voiceMode.hold",
            payload: { id: crypto.randomUUID(), device, sessionId },
            headers: [],
          }),
        );
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(String(data));
        if (message._tag === "Chunk") Object.assign(window, { voiceModeOver: message.values });
      };
    },
    [sessionId, device] as const,
  );
}

export async function prepareVoiceElsewhere(page: Page, state: string) {
  const rail = await browserRail(page);
  await rail
    .getByRole("button", { name: /^Open Project Chat for / })
    .first()
    .click();
  const input = page.getByRole("combobox", { name: "Message Project Chat" });
  await expect(input).toBeVisible({ timeout: 20_000 });
  const notice = page.getByRole("status", { name: "Voice mode on another device" });
  await expect(notice).toHaveCount(0);
  const device = process.env.CAKE_VISUAL_VOICE_DEVICE === "mac" ? "mac" : "ipad";
  await holdElsewhere(page, chatId, device);
  await expect(notice).toContainText(`Voice mode is on · ${device === "mac" ? "Mac" : "iPad"}`);
  if (state === "draft")
    await input.fill(
      "Before you start on the recovery flow, compare it with what we agreed for the identity check last week, and tell me where the two disagree.",
    );
  // Nothing in the row may be cut off or lie over something else.
  const box = (await notice.boundingBox())!;
  const end = (await notice.getByRole("button", { name: "End voice mode" }).boundingBox())!;
  const field = (await input.boundingBox())!;
  const label = (await notice.getByText(/^Voice mode is on/).boundingBox())!;
  expect(label.x + label.width).toBeLessThanOrEqual(end.x);
  expect(end.x + end.width).toBeLessThanOrEqual(box.x + box.width);
  expect(box.y + box.height).toBeLessThanOrEqual(field.y);
  if (state === "ended") {
    await notice.getByRole("button", { name: "End voice mode" }).click();
    await expect(notice).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(Reflect.get(window, "voiceModeOver"))))
      .toContain('"reason":"ended"');
  }
  // The rail covers the chat while it has the pointer or the focus.
  await rail.evaluate((element) => {
    const { activeElement } = document;
    if (activeElement instanceof HTMLElement && element.contains(activeElement))
      activeElement.blur();
  });
  await page.mouse.move(page.viewportSize()!.width / 2, 200);
  await expect
    .poll(() =>
      input.evaluate((element) => {
        const { left, top } = element.getBoundingClientRect();
        return document.elementFromPoint(left + 4, top + 8)?.contains(element);
      }),
    )
    .toBe(true);
  await page.waitForFunction(() => document.fonts.status === "loaded");
}
