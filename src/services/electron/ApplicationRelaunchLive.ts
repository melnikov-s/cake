import type { App } from "electron";
import { dialog } from "electron";
import { Effect, Layer } from "effect";
import { ApplicationRelaunch } from "../startup/ApplicationRelaunch";

/** Quits after the current reply is delivered; the normal shutdown path stops runtimes. */
export const makeApplicationRelaunchLive = (application: Pick<App, "relaunch" | "quit">) =>
  Layer.succeed(
    ApplicationRelaunch,
    ApplicationRelaunch.of({
      relaunch: Effect.fn("ApplicationRelaunch.relaunch")((confirmation) =>
        Effect.promise(async () => {
          if (confirmation) {
            const result = await dialog.showMessageBox({
              type: "warning",
              buttons: ["Later", "Restart Cake"],
              defaultId: 1,
              cancelId: 0,
              message: confirmation.message,
              detail: confirmation.detail,
            });
            if (result.response !== 1) return false;
          }
          setTimeout(() => {
            application.relaunch();
            application.quit();
          }, 250);
          return true;
        }),
      ),
    }),
  );
