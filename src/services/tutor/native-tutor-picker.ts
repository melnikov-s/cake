import { Effect, Option } from "effect";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import { Electron } from "../electron/Electron";

/** The selected path remains in main; a renderer cannot supply a path to Tutor. */
export const chooseTutorPdf = Effect.fn("Tutor.choosePdf")(function* (
  connectionId: number,
  document: AbortSignal,
) {
  const desktop = yield* Effect.serviceOption(Electron);
  if (Option.isNone(desktop))
    return yield* new CakeChatError({
      operation: "importTutorPdf",
      message: "Use the local Cake window to import a PDF",
    });
  return yield* Effect.tryPromise({
    async try(signal) {
      const { BrowserWindow, dialog } = await import("electron");
      const sender = desktop.value.requireRendererConnection(connectionId);
      const owner = BrowserWindow.fromWebContents(sender);
      if (!owner) throw new Error("This renderer does not own a desktop window");
      const result = await dialog.showOpenDialog(owner, {
        properties: ["openFile"],
        filters: [{ name: "PDF books", extensions: ["pdf"] }],
      });
      signal.throwIfAborted();
      document.throwIfAborted();
      desktop.value.requireRendererConnection(connectionId);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    catch: (cause) =>
      new CakeChatError({
        operation: "importTutorPdf",
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });
});
