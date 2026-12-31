import type { Page } from "@playwright/test";

/** Selects `text` in the page. With `press`, a finger starts it, as a long press does on iOS. */
export async function select(page: Page, text: string, press?: "touch") {
  await page.evaluate(
    async ({ text, press }) => {
      for (const content of document.querySelectorAll(
        '[data-slot="message-content"], [data-artifact-id]',
      )) {
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const start = node.textContent!.indexOf(text);
          if (start < 0) continue;
          const pointer = (type: string) =>
            node!.parentElement!.dispatchEvent(
              new PointerEvent(type, { pointerType: press, bubbles: true, cancelable: true }),
            );
          if (press) pointer("pointerdown");
          const selection = getSelection()!;
          const end = start + text.length;
          // Selecting the same range twice need not dispatch another selectionchange.
          const same =
            selection.anchorNode === node &&
            selection.anchorOffset === start &&
            selection.focusNode === node &&
            selection.focusOffset === end;
          const changed = same
            ? undefined
            : new Promise<void>((done) =>
                document.addEventListener("selectionchange", () => done(), { once: true }),
              );
          selection.setBaseAndExtent(node, start, node, end);
          if (press) pointer("pointercancel");
          await changed;
          await new Promise(requestAnimationFrame);
          return;
        }
      }
      throw new Error(`No text: ${text}`);
    },
    { text, press },
  );
}
