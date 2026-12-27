import { join } from "node:path";
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { seedSessionChanges } from "../fixtures/session-changes";
import { showSessions } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

it("reviews the branch of a closed session on the default model", async () => {
  const cake = await startCake({
    files: async ({ home, project }) => {
      await seedSessionChanges({
        project: project(),
        cakeHome: home,
        userData: join(home, "unused"),
      });
    },
  });
  const { user, model, system } = cake;
  const sessions = await showSessions(cake);
  system.menuChoices.push("Review branch");
  await user.pointer({
    keys: "[MouseRight]",
    target: await sessions.findByRole("button", { name: /^Review changes/ }),
  });
  const review = within(await screen.findByRole("dialog", { name: "Semantic review" }));

  const turn = await model.nextTurn();
  expect(JSON.stringify(turn.messages)).toContain("paneWidth = 334");
  turn.say("The pane is wider.").end();
  await review.findByText("The pane is wider.");
});
