import type { ClipboardEvent } from "react";

/** An icon before the label can bring text of its own. */
function labelNode(chip: HTMLElement): Text | undefined {
  const texts = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT);
  const last = texts.lastChild();
  return last instanceof Text ? last : undefined;
}

/**
 * The selected text, with each model or session reference as itself. A chip shows a short label,
 * which would no longer say what it means once it is pasted somewhere else.
 */
export function selectedText(): string {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return "";
  const range = selection.getRangeAt(0);
  const labels = [...document.querySelectorAll<HTMLElement>("[data-message-reference]")].flatMap(
    (chip) => {
      const node = range.intersectsNode(chip) && labelNode(chip);
      return node ? [{ chip, node, label: node.data }] : [];
    },
  );
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!labels.length || !anchorNode || !focusNode) return selection.toString();
  // Only the browser knows where a rendered selection breaks lines, so it reads the full text in
  // place. Nothing is painted before the labels are back.
  const whole = range.cloneRange();
  for (const { chip } of labels) {
    if (chip.contains(whole.startContainer)) whole.setStartBefore(chip);
    if (chip.contains(whole.endContainer)) whole.setEndAfter(chip);
  }
  // A flex box puts its label on a line of its own.
  const boxes = labels.flatMap(({ chip }) => [...chip.querySelectorAll("a")]);
  try {
    for (const box of boxes) box.style.display = "inline";
    for (const { chip, node } of labels) node.data = chip.dataset.messageReference ?? node.data;
    selection.removeAllRanges();
    selection.addRange(whole);
    return selection.toString();
  } finally {
    for (const { node, label } of labels) node.data = label;
    for (const box of boxes) box.style.display = "";
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
}

/** Leaves ordinary copying, with its formatting, to the browser. */
export function copyMessageReferences(event: ClipboardEvent) {
  if (event.defaultPrevented) return;
  const plain = window.getSelection()?.toString();
  const text = selectedText();
  if (text === plain) return;
  event.clipboardData.setData("text/plain", text);
  event.preventDefault();
}
