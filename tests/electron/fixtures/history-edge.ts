import { expect, type ElectronApplication, type Locator } from "@playwright/test";
import { rpcRequestChannel } from "../../../src/ipc/transport/ElectronRpcChannels";

/** Count starts, not just painted pages: even a slow, unwanted read must fail the test. */
export async function historyReads(
  app: ElectronApplication,
  method: "sessionChats.history" | "sessionChats.subjectMessages" | "projectTodos.focus",
) {
  const tracker = await app.evaluateHandle(
    ({ ipcMain }, { channel, method }) => {
      let count = 0;
      ipcMain.on(channel, (_event, message) => {
        if (message?._tag === "Request" && message.tag === method) count++;
      });
      return () => count;
    },
    { channel: rpcRequestChannel, method },
  );
  const count = () => tracker.evaluate((read) => read());
  return {
    count,
    async afterLayout(scroller: Locator) {
      // HistoryEdge checks the intersection two animation frames after delivery.
      // Observe the same layout cycle, then inspect the result after that check paints.
      await scroller.evaluate(
        (node) =>
          new Promise<void>((resolve) => {
            const observer = new IntersectionObserver(() => {
              observer.disconnect();
              requestAnimationFrame(() =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              );
            });
            observer.observe(node);
          }),
      );
      await expect(scroller.locator('[data-slot="history-edge"] [role="status"]')).toHaveCount(0);
      return count();
    },
  };
}
