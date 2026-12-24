import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { asked, seedPermanentChat, seedPermanentSideChat } from "../helpers/permanentChat";
import { store, windowStateDocument } from "./window-state";

export const sideChatTabTitles = [
  "Auto-merge Workflow Investigation",
  "User-authorized five-minute review",
  "Hide Show More When Messages Settle",
  "Project Chat Screenshot Layout Review",
  "Settled Overlay Follow-up Verification",
] as const;

export async function seedSideChatTabs(
  cakeHome: string,
  userData: string,
  project: string,
  theme: "dark" | "light",
  count: number = sideChatTabTitles.length,
) {
  const timestamp = new Date(0).toISOString();
  await Promise.all([
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(userData, { recursive: true }),
  ]);
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 7,
      data: {
        ...defaultApplicationState(),
        projects: [
          { path: project, name: "Tab fixture", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      },
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowStateDocument({ settingsStore: store({}, { appearance: store({ theme }) }) }),
  );
  const { ids } = await seedPermanentChat(cakeHome, [asked("A parent conversation", 1)], {
    project,
  });
  for (let index = 0; index < count; index++)
    await seedPermanentSideChat(cakeHome, {
      project,
      at: ids[0]!,
      recordId: `tab-side-chat-${index}`,
      title: sideChatTabTitles[index]!,
      entries: [asked("A side conversation", 2)],
    });
}
