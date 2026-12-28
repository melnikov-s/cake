import type { ComposerInputElement } from "./composer-input-element";

/** The message text of the token editor's DOM. A chip stands for its whole reference. */
export function nodeText(node: Node): string {
  if (node instanceof HTMLElement && node.dataset.composerReference)
    return node.dataset.composerReference;
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node.nodeName === "BR") return "\n";
  return Array.from(node.childNodes, nodeText).join("");
}

export function offsetAt(root: Node, node: Node, offset: number): number {
  if (root === node)
    return node.nodeType === Node.TEXT_NODE
      ? offset
      : Array.from(node.childNodes)
          .slice(0, offset)
          .reduce((sum, child) => sum + nodeText(child).length, 0);
  let result = 0;
  for (const child of root.childNodes) {
    if (child === node || child.contains(node)) return result + offsetAt(child, node, offset);
    result += nodeText(child).length;
  }
  return result;
}

function caretAtPoint(x: number, y: number) {
  const position = document.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  // Older Safari has only this one, which finds no position inside a textarea.
  const range = document.caretRangeFromPoint?.(x, y);
  return range && { node: range.startContainer, offset: range.startOffset };
}

/** The message offset under the pointer, or undefined if this browser cannot tell. */
export function offsetAtPoint(
  input: ComposerInputElement,
  { target, clientX, clientY }: Pick<MouseEvent, "target" | "clientX" | "clientY">,
): number | undefined {
  const chip =
    target instanceof Element && target.closest<HTMLElement>("[data-composer-reference]");
  if (chip && input.contains(chip)) {
    // Beside the reference, never inside it.
    const { left, width } = chip.getBoundingClientRect();
    const index = Array.from(chip.parentNode!.childNodes).indexOf(chip);
    return offsetAt(input, chip.parentNode!, index + (clientX < left + width / 2 ? 0 : 1));
  }
  const caret = caretAtPoint(clientX, clientY);
  if (input instanceof HTMLTextAreaElement) return caret?.node === input ? caret.offset : undefined;
  return caret && input.contains(caret.node)
    ? offsetAt(input, caret.node, caret.offset)
    : input.value.length;
}
