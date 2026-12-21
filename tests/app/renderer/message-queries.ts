import { within } from "@testing-library/react";

const message = '[data-slot="message"]';

/**
 * Text query options for a message's own content. An untitled section heading repeats the first
 * line of the message it introduces (DESIGN.md, Scroll Navigator), so an unscoped text query
 * matches both.
 */
export const inMessage = { selector: `${message} *` };

/** Markdown headings written inside a message, never the section heading above it. */
export function messageHeadings(name: string, container: HTMLElement = document.body) {
  return within(container)
    .queryAllByRole("heading", { name })
    .filter((heading) => heading.closest(message));
}
