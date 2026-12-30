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
          getSelection()!.setBaseAndExtent(node, start, node, start + text.length);
          if (press) pointer("pointercancel");
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
          return;
        }
      }
      throw new Error(`No text: ${text}`);
    },
    { text, press },
  );
}
