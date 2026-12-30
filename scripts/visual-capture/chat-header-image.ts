import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { expect } from "@playwright/test";
import { replied, seedPermanentChat } from "../../tests/helpers/permanentChat.ts";
import type { VisualCaptureScenario } from "./scenarios";

/** A near-black grayscale screenshot with a few bright panels, to contrast with a light theme. */
function darkPicture(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.from("00000000000000000800000000", "hex");
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  const rows = Buffer.alloc((width + 1) * height, 12);
  for (let y = 0; y < height; y++) {
    const start = y * (width + 1);
    rows[start] = 0;
    if (y % 80 > 50) rows.fill(230, start + width / 2, start + width / 2 + 160);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

const question = "Here is the full screen view.";
const answer = "The new button is only in the Artifacts tab.";

/**
 * A dark picture scrolled under the chat's header. In Project Chat the pinned heading supplies the
 * row's surface; in a session the header has its own. `project-chat-alone` closes the right pane.
 */
export function createChatHeaderImageScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "chat-header-image",
    description: "A dark inline picture behind the header of Project Chat or a session",
    states: ["project-chat", "project-chat-alone", "session"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      const image = { type: "image" as const, mimeType: "image/png", data: darkPicture(1200, 800) };
      const reply = replied(Array.from({ length: 30 }, () => answer).join("\n\n"), 1);
      await seedPermanentChat(
        paths.cakeHome,
        [
          {
            topic: "Open the current artifact full screen from the Artifacts tab",
            message: {
              role: "user",
              timestamp: 0,
              content: [{ type: "text", text: question }, image],
            },
          },
          reply,
        ],
        { project: paths.project },
      );
      const sessions = join(paths.cakeHome, "pi", "sessions");
      const name = (await readdir(sessions, { recursive: true })).find((file) =>
        file.endsWith("_visual-assistant-markdown-code.jsonl"),
      )!;
      const file = join(sessions, name);
      const entries = (await readFile(file, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      entries[1].message.content.push(image);
      entries[2].message = reply.message;
      await writeFile(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
      return close;
    },
    async prepare(page, state) {
      const project = state !== "session";
      if (project)
        await page
          .getByRole("button", { name: /^Open Project Chat for / })
          .first()
          .click();
      else {
        await page.getByRole("button", { name: "Search sessions", exact: true }).click();
        await page
          .getByRole("dialog", { name: "Search sessions", exact: true })
          .locator('[data-session-id="visual-assistant-markdown-code"]')
          .click();
      }
      if (state === "project-chat-alone")
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
      const composer = page.getByRole("combobox", {
        name: project ? "Message Project Chat" : "Message",
        exact: true,
      });
      const pane = page.locator('[data-slot="chat"]').filter({ has: composer });
      const transcript = pane.locator(".transcript");
      const header = pane.locator('[data-slot="chat-header"]');
      await expect(pane.getByText(answer, { exact: true }).last()).toBeVisible();
      await transcript.evaluate((element) => element.scrollTo({ top: 0 }));
      const picture = transcript.locator("figure img");
      await expect(picture).toBeVisible();
      // The picture's middle rests on the header's lower edge.
      await expect(async () => {
        const [image, row] = [await picture.boundingBox(), await header.boundingBox()];
        const distance = image!.y + image!.height / 2 - (row!.y + row!.height);
        await transcript.evaluate((element, top) => element.scrollBy({ top }), distance);
        expect(Math.abs(distance)).toBeLessThan(2);
      }).toPass();
      if (project) await expect(pane).toHaveAttribute("data-heading-pinned");
      else await expect(pane).not.toHaveAttribute("data-heading-pinned");
      // The buttons end at the pane's edge, and a pinned heading's disclosure stands beside them.
      const [edge, buttons] = [
        await pane.boundingBox(),
        await header.locator('[data-slot="chat-actions"]').boundingBox(),
      ];
      expect(edge!.x + edge!.width - buttons!.x - buttons!.width).toBeCloseTo(8, 0);
      if (project) {
        const disclosure = await transcript
          .locator('[data-slot="task-section-disclosure"]')
          .first()
          .boundingBox();
        expect(Math.abs(buttons!.x - disclosure!.x - disclosure!.width)).toBeLessThanOrEqual(1);
      }
      await page.mouse.move(700, 450);
      await page.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (page) => page.locator('[data-slot="chat"]').last(),
  };
}
